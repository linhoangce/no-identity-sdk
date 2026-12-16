import { webcrypto } from "node:crypto";
import { Encoder, Decoder, Tag } from "cbor-x";
import { MAX_ELEMENT_COMBINATIONS, OfferDocument, OfferRejected, requestedFields, type FieldRegistry } from "@no-identity/protocol";
import { buildDcApiEncryptionInfo, dcApiSessionTranscript } from "@no-identity/mdoc-verifier";
import { calculateJwkThumbprint } from "jose";
import type { OpenId4VpState } from "@no-identity/mdoc-verifier";

export type MdocRequestErrorCode = "offer_invalid" | "offer_expired" | "doc_type_not_accepted" | "unmapped_field" | "invalid_origin" | "invalid_key" | "invalid_nonce" | "signer_invalid" | "too_many_alternatives";
export class MdocRequestError extends Error {
  constructor(public readonly code: MdocRequestErrorCode) { super(code); this.name = "MdocRequestError"; }
}
const fail = (code: MdocRequestErrorCode): never => { throw new MdocRequestError(code); };
const crypto = webcrypto as unknown as Crypto;
const encoder = new Encoder({ useRecords: false, mapsAsObjects: false, tagUint8Array: false });
const decoder = new Decoder({ mapsAsObjects: false });
const encode = (value: unknown): Uint8Array => encoder.encode(value);

export interface ReaderAuthSigner {
  /** DER certificates, leaf first. */
  x5chain: Uint8Array[];
  /** ES256 over Sig_structure; returns 64-byte raw r||s, not ASN.1 DER. */
  sign(toBeSigned: Uint8Array): Promise<Uint8Array>;
}
export type RequestSigner = ReaderAuthSigner;
function certificateChain(chain: Uint8Array[]): Uint8Array[] {
  if (!Array.isArray(chain) || !chain.length || chain.some(cert => !(cert instanceof Uint8Array) || !cert.length)) return fail("signer_invalid");
  return chain.map(cert => Uint8Array.from(cert));
}
function signatureBytes(value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== 64 || !value.some(byte => byte !== 0)) return fail("signer_invalid");
  return Uint8Array.from(value);
}
export function webCryptoReaderAuthSigner(privateKey: CryptoKey, x5chain: Uint8Array[]): ReaderAuthSigner {
  const chain = certificateChain(x5chain);
  if (privateKey?.type !== "private" || privateKey.algorithm.name !== "ECDSA" || (privateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || !privateKey.usages.includes("sign")) fail("signer_invalid");
  return {
    x5chain: chain,
    async sign(toBeSigned) {
      try {
        return signatureBytes(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, Uint8Array.from(toBeSigned).buffer)));
      } catch { return fail("signer_invalid"); }
    },
  };
}
export interface AppleWalletRequestOptions {
  offer: OfferDocument;
  registry: FieldRegistry;
  origin: string;
  recipientPublicKey: Uint8Array;
  signer: ReaderAuthSigner;
  now: Date;
  nonce?: Uint8Array;
  docTypes?: string[];
  version?: string;
}
export interface AppleWalletRequest {
  digital: { protocol: "org-iso-mdoc"; data: { deviceRequest: string; encryptionInfo: string } };
  sessionTranscript: Uint8Array;
  nonce: Uint8Array;
  requestedElements: Record<string, Record<string, string[]>>;
}
function validateOrigin(origin: string): void {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))) fail("invalid_origin");
  } catch { fail("invalid_origin"); }
}
export async function buildAppleWalletRequest(options: AppleWalletRequestOptions): Promise<AppleWalletRequest> {
  const parsed = OfferDocument.safeParse(options.offer);
  if (!parsed.success || !(options.now instanceof Date) || !Number.isFinite(options.now.getTime())) return fail("offer_invalid");
  const offer = parsed.data;
  if (offer.expires_at <= options.now.getTime() / 1000) fail("offer_expired");
  validateOrigin(options.origin);
  const publicKey = options.recipientPublicKey;
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 65 || publicKey[0] !== 4) fail("invalid_key");
  try { await crypto.subtle.importKey("raw", Uint8Array.from(publicKey).buffer, { name: "ECDH", namedCurve: "P-256" }, false, []); }
  catch { fail("invalid_key"); }
  const nonce = options.nonce === undefined ? crypto.getRandomValues(new Uint8Array(32)) : options.nonce;
  if (!(nonce instanceof Uint8Array) || nonce.length < 16) fail("invalid_nonce");
  const savedNonce = Uint8Array.from(nonce);
  const docTypes = options.docTypes ?? offer.accepted_doc_types;
  if (!Array.isArray(docTypes) || !docTypes.length || new Set(docTypes).size !== docTypes.length || docTypes.some(docType => !offer.accepted_doc_types.includes(docType))) fail("doc_type_not_accepted");
  const version = options.version ?? "1.0";
  if (typeof version !== "string" || !version.length) fail("offer_invalid");
  const chain = certificateChain(options.signer?.x5chain);
  if (typeof options.signer.sign !== "function") fail("signer_invalid");
  const encryptionInfo = buildDcApiEncryptionInfo({ nonce: savedNonce, recipientPublicKey: publicKey });
  const sessionTranscript = await dcApiSessionTranscript({ encryptionInfo, origin: options.origin });
  const transcript = decoder.decode(sessionTranscript);
  const requested: AppleWalletRequest["requestedElements"] = Object.create(null);
  const requests = [];
  const protectedBytes = encode(new Map([[1, -7]]));
  for (const docType of docTypes) {
    let fields: ReturnType<typeof requestedFields>;
    try { fields = requestedFields(offer, options.registry, docType, "org-iso-mdoc"); }
    catch (error) {
      if (error instanceof OfferRejected) return fail("unmapped_field");
      throw error;
    }
    const namespaces = new Map<string, Map<string, boolean>>();
    requested[docType] = Object.create(null);
    // A version 1.0 ItemsRequest has no "or", so every alternative element is requested.
    for (const { namespace, element } of fields.flatMap(f => f.elements)) {
      if (!namespaces.has(namespace)) namespaces.set(namespace, new Map());
      namespaces.get(namespace)!.set(element, offer.retention_days > 0);
      requested[docType][namespace] ??= [];
      if (!requested[docType][namespace].includes(element)) requested[docType][namespace].push(element);
    }
    const itemsRequest = new Tag(encode(new Map<string, unknown>([["docType", docType], ["nameSpaces", namespaces]])), 24);
    const authentication = encode(new Tag(encode(["ReaderAuthentication", transcript, itemsRequest]), 24));
    const toBeSigned = encode(["Signature1", protectedBytes, new Uint8Array(), authentication]);
    let signature: Uint8Array;
    try { signature = signatureBytes(await options.signer.sign(toBeSigned)); }
    catch { return fail("signer_invalid"); }
    const readerAuth = [protectedBytes, new Map([[33, chain.length === 1 ? chain[0] : chain]]), null, signature];
    requests.push(new Map<string, unknown>([["itemsRequest", itemsRequest], ["readerAuth", readerAuth]]));
  }
  const deviceRequest = Buffer.from(encode(new Map<string, unknown>([["version", version], ["docRequests", requests]]))).toString("base64url");
  return { digital: { protocol: "org-iso-mdoc", data: { deviceRequest, encryptionInfo } }, sessionTranscript, nonce: savedNonce, requestedElements: requested };
}

export interface OpenId4VpRequestOptions {
  offer: OfferDocument;
  registry: FieldRegistry;
  origin: string;
  signer: RequestSigner;
  now: Date;
  nonce?: string;
  docTypes?: string[];
  rpMetadata?: Uint8Array;
  encryptionKeyPair?: CryptoKeyPair;
}
export interface OpenId4VpRequest extends OpenId4VpState {
  digital: { protocol: "openid4vp-v1-signed"; data: { request: string } };
}
export async function buildOpenId4VpRequest(options: OpenId4VpRequestOptions): Promise<OpenId4VpRequest> {
  const parsed = OfferDocument.safeParse(options.offer);
  if (!parsed.success || !(options.now instanceof Date) || !Number.isFinite(options.now.getTime())) return fail("offer_invalid");
  const offer = parsed.data;
  if (offer.expires_at <= options.now.getTime() / 1000) fail("offer_expired");
  validateOrigin(options.origin);
  const nonce = options.nonce ?? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]+$/.test(nonce) || Buffer.from(nonce, "base64url").length < 16 || Buffer.from(nonce, "base64url").toString("base64url") !== nonce) fail("invalid_nonce");
  const docTypes = options.docTypes ?? offer.accepted_doc_types.filter(docType => {
    try { requestedFields(offer, options.registry, docType, "openid4vp-v1-signed"); return true; }
    catch (e) { if (e instanceof OfferRejected) return false; throw e; }
  });
  if (!Array.isArray(docTypes) || new Set(docTypes).size !== docTypes.length || docTypes.some(docType => !offer.accepted_doc_types.includes(docType))) fail("doc_type_not_accepted");
  if (!docTypes.length) fail(options.docTypes === undefined ? "unmapped_field" : "doc_type_not_accepted");
  const requested: OpenId4VpState["requestedElements"] = Object.create(null);
  const required: OpenId4VpState["requiredElements"] = Object.create(null);
  const credentialIds: Record<string, string> = Object.create(null);
  const credentials = docTypes.map((docType, index) => {
    let fields: ReturnType<typeof requestedFields>;
    try { fields = requestedFields(offer, options.registry, docType, "openid4vp-v1-signed"); }
    catch (e) { if (e instanceof OfferRejected) return fail("unmapped_field"); throw e; }
    const id = `credential_${index}`;
    credentialIds[id] = docType;
    requested[docType] = Object.create(null);
    required[docType] = fields.map(f => f.elements.map(e => ({ ...e })));
    const claims: { id?: string; path: string[]; intent_to_retain: boolean }[] = [];
    const claimId = ({ namespace, element }: { namespace: string; element: string }) => `claim_${claims.findIndex(c => c.path[0] === namespace && c.path[1] === element)}`;
    for (const { namespace, element } of fields.flatMap(f => f.elements)) {
      requested[docType][namespace] ??= [];
      if (requested[docType][namespace].includes(element)) continue;
      requested[docType][namespace].push(element);
      claims.push({ path: [namespace, element], intent_to_retain: offer.retention_days > 0 });
    }
    if (fields.every(f => f.elements.length === 1)) return { id, format: "mso_mdoc", meta: { doctype_value: docType }, claims };
    // OpenID4VP 1.0 §6.4.1: claim_sets lists sufficient combinations, most preferred first.
    if (fields.reduce((n, f) => n * f.elements.length, 1) > MAX_ELEMENT_COMBINATIONS) return fail("too_many_alternatives");
    let sets: string[][] = [[]];
    for (const { elements } of fields) sets = sets.flatMap(set => elements.map(e => [...new Set([...set, claimId(e)])]));
    const claim_sets = [...new Map(sets.map(set => [JSON.stringify(set), set])).values()];
    return { id, format: "mso_mdoc", meta: { doctype_value: docType }, claims: claims.map((c, i) => ({ id: `claim_${i}`, ...c })), claim_sets };
  });
  let encryptionKeyPair: CryptoKeyPair, publicJwk: JsonWebKey, kid: string;
  try {
    encryptionKeyPair = options.encryptionKeyPair ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const { privateKey, publicKey } = encryptionKeyPair;
    if (privateKey.type !== "private" || publicKey.type !== "public" || privateKey.algorithm.name !== "ECDH" || publicKey.algorithm.name !== "ECDH" || (privateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || (publicKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" || !privateKey.usages.includes("deriveBits")) return fail("invalid_key");
    publicJwk = await crypto.subtle.exportKey("jwk", publicKey);
    // Confirm the pair matches without exporting its private key.
    const probe = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const left = await crypto.subtle.deriveBits({ name: "ECDH", public: probe.publicKey }, privateKey, 256);
    const right = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, probe.privateKey, 256);
    if (!Buffer.from(left).equals(Buffer.from(right))) return fail("invalid_key");
    kid = await calculateJwkThumbprint({ kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y }, "sha256");
  } catch { return fail("invalid_key"); }
  if (options.rpMetadata !== undefined && !(options.rpMetadata instanceof Uint8Array)) fail("offer_invalid");
  const chain = certificateChain(options.signer?.x5chain);
  if (typeof options.signer.sign !== "function") fail("signer_invalid");
  const header = { alg: "ES256", typ: "oauth-authz-req+jwt", x5c: chain.map(cert => Buffer.from(cert).toString("base64")) };
  const clientId = `x509_hash:${Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(chain[0]).buffer)).toString("base64url")}`;
  const payload = {
    client_id: clientId, response_type: "vp_token", response_mode: "dc_api.jwt", nonce, iat: Math.floor(options.now.getTime() / 1000), expected_origins: [options.origin],
    dcql_query: { credentials, ...(credentials.length > 1 ? { credential_sets: [{ options: credentials.map(c => [c.id]) }] } : {}) },
    client_metadata: {
      jwks: { keys: [{ kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y, use: "enc", alg: "ECDH-ES", kid }] },
      vp_formats_supported: { mso_mdoc: { issuerauth_alg_values: [-7], deviceauth_alg_values: [-7] } },
      encrypted_response_enc_values_supported: ["A128GCM"],
      ...(options.rpMetadata === undefined ? {} : { gw_rp_metadata_bytes: Buffer.from(options.rpMetadata).toString("base64url") }),
    },
  };
  const signingInput = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  let signature: Uint8Array;
  try { signature = signatureBytes(await options.signer.sign(new TextEncoder().encode(signingInput))); }
  catch { return fail("signer_invalid"); }
  return { digital: { protocol: "openid4vp-v1-signed", data: { request: `${signingInput}.${Buffer.from(signature).toString("base64url")}` } }, nonce, encryptionKeyPair, kid,
    jwkThumbprint: new Uint8Array(Buffer.from(kid, "base64url")), credentialIds, requestedElements: requested, requiredElements: required };
}
