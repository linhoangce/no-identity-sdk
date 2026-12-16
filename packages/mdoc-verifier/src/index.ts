import "reflect-metadata";
import { webcrypto, timingSafeEqual } from "node:crypto";
import { Decoder, Encoder, Tag } from "cbor-x";
import { CipherSuite, DhkemP256HkdfSha256, HkdfSha256, Aes128Gcm } from "@hpke/core";
import { X509Certificate, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags } from "@peculiar/x509";
import { compactDecrypt, decodeProtectedHeader } from "jose";

export type ErrorCode = "decrypt_failed" | "issuer_signature_invalid" | "untrusted_issuer" | "digest_mismatch" | "expired" | "not_yet_valid" | "doctype_mismatch" | "device_signature_invalid" | "unsupported_alg" | "unrequested_element" | "malformed";
export class MdocVerificationError extends Error {
  constructor(public readonly code: ErrorCode) { super(code); this.name = "MdocVerificationError"; }
}
const fail = (code: ErrorCode): never => { throw new MdocVerificationError(code); };
const crypto = webcrypto as unknown as Crypto;
const decoder = new Decoder({ mapsAsObjects: false, copyBuffers: false });
const encoder = new Encoder({ useRecords: false, mapsAsObjects: false, tagUint8Array: false });
const encode = (v: unknown): Uint8Array => encoder.encode(v);
const decode = (v: Uint8Array): any => decoder.decode(v);
const bytes = (v: unknown): Uint8Array => v instanceof Uint8Array ? v : fail("malformed");
const map = (v: unknown): Map<any, any> => v instanceof Map ? v : fail("malformed");
const array = (v: unknown): any[] => Array.isArray(v) ? v : fail("malformed");
const string = (v: unknown): string => typeof v === "string" ? v : fail("malformed");
const buffer = (v: Uint8Array): ArrayBuffer => Uint8Array.from(v).buffer;
const sha256 = async (v: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(v)));
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && timingSafeEqual(a, b);
const suite = () => new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
async function guarded<T>(fn: () => Promise<T>, code: ErrorCode = "malformed"): Promise<T> {
  try { return await fn(); } catch (e) { if (e instanceof MdocVerificationError) throw e; return fail(code); }
}
function base64url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) fail("malformed");
  const result = Buffer.from(s, "base64url");
  if (result.toString("base64url") !== s) fail("malformed");
  return result;
}
function tagged(v: unknown): Uint8Array {
  if (!(v instanceof Tag) || v.tag !== 24) return fail("malformed");
  return bytes(v.value);
}
// cbor-x retains byte-string views. Recover the original tag and byte-string
// headers with the decoder, including legal non-minimal encodings.
function originalTagged(v: unknown, source: Uint8Array): Uint8Array {
  const value = tagged(v);
  if (value.buffer !== source.buffer) fail("malformed");
  const offset = value.byteOffset - source.byteOffset;
  for (let size = 2; size <= 18 && size <= offset; size++) {
    const candidate = source.subarray(offset - size, offset + value.length);
    if (candidate[0] >> 5 !== 6) continue;
    try {
      const parsed = decode(candidate);
      if (parsed instanceof Tag && parsed.tag === 24 && equal(bytes(parsed.value), value)) return candidate;
    } catch { /* Not the start of this tagged byte string. */ }
  }
  return fail("malformed");
}
export async function dcApiSessionTranscript(p: { encryptionInfo: string; origin: string }): Promise<Uint8Array> {
  return encode([null, null, ["dcapi", await sha256(encode([p.encryptionInfo, p.origin]))]]);
}
export function buildDcApiEncryptionInfo(p: { nonce: Uint8Array; recipientPublicKey: Uint8Array }): string {
  const key = p.recipientPublicKey;
  if (key.length !== 65 || key[0] !== 4) fail("malformed");
  return Buffer.from(encode(["dcapi", new Map<string, unknown>([["nonce", p.nonce], ["recipientPublicKey", new Map<number, unknown>([[1, 2], [-1, 1], [-2, key.slice(1, 33)], [-3, key.slice(33)]])]])])).toString("base64url");
}
export interface DecryptOptions { recipientPrivateKey: CryptoKey | CryptoKeyPair; sessionTranscript: Uint8Array }
export async function decryptDcApiResponse(response: string, options: DecryptOptions): Promise<Uint8Array> {
  return guarded(async () => {
    const envelope = array(decode(base64url(response)));
    if (envelope.length !== 2 || envelope[0] !== "dcapi") fail("malformed");
    const data = map(envelope[1]);
    const context = await suite().createRecipientContext({ recipientKey: options.recipientPrivateKey, enc: bytes(data.get("enc")), info: options.sessionTranscript });
    return new Uint8Array(await context.open(bytes(data.get("cipherText"))));
  }, "decrypt_failed");
}
function cose(v: unknown) {
  if (v instanceof Tag && v.tag === 18) v = v.value;
  const a = array(v);
  if (a.length !== 4) fail("malformed");
  const protectedBytes = bytes(a[0]);
  const protectedHeaders = map(decode(protectedBytes));
  const unprotected = map(a[1]);
  if (protectedHeaders.get(1) !== -7 || unprotected.has(1)) fail("unsupported_alg");
  if (protectedHeaders.has(2) || unprotected.has(2)) fail("unsupported_alg");
  for (const key of protectedHeaders.keys()) if (unprotected.has(key)) fail("malformed");
  return { protectedBytes, protectedHeaders, unprotected, payload: a[2], signature: bytes(a[3]) };
}
async function verifySignature(c: ReturnType<typeof cose>, payload: Uint8Array, key: CryptoKey, code: ErrorCode) {
  if (c.signature.length !== 64 || !c.signature.some(b => b !== 0)) fail(code);
  const data = encode(["Signature1", c.protectedBytes, new Uint8Array(), payload]);
  if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, buffer(c.signature), buffer(data))) fail(code);
}
async function deviceKey(v: unknown): Promise<CryptoKey> {
  const k = map(v);
  if (k.get(1) !== 2 || k.get(-1) !== 1 || (k.has(3) && k.get(3) !== -7)) fail("unsupported_alg");
  const x = bytes(k.get(-2)), y = bytes(k.get(-3));
  if (x.length !== 32 || y.length !== 32) fail("malformed");
  return crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: Buffer.from(x).toString("base64url"), y: Buffer.from(y).toString("base64url") }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}
async function trustedLeaf(c: ReturnType<typeof cose>, anchors: (string | Uint8Array)[], now: Date): Promise<X509Certificate> {
  const chain = c.protectedHeaders.get(33) ?? c.unprotected.get(33);
  const certs = (chain instanceof Uint8Array ? [chain] : array(chain)).map(v => new X509Certificate(buffer(bytes(v))));
  if (!certs.length || !anchors.length) fail("untrusted_issuer");
  if (now < certs[0].notBefore) fail("not_yet_valid");
  if (now > certs[0].notAfter) fail("expired");
  const roots = anchors.map(v => new X509Certificate(typeof v === "string" ? v : buffer(v)));
  const valid = (cert: X509Certificate) => now >= cert.notBefore && now <= cert.notAfter;
  async function walk(cert: X509Certificate, seen: X509Certificate[]): Promise<boolean> {
    if (!valid(cert)) return false;
    if (roots.some(root => equal(new Uint8Array(root.rawData), new Uint8Array(cert.rawData)))) return true;
    for (const parent of [...certs.slice(1), ...roots]) {
      if (seen.includes(parent) || cert.issuer !== parent.subject || !valid(parent)) continue;
      const constraints = parent.getExtension(BasicConstraintsExtension);
      const usage = parent.getExtension(KeyUsagesExtension);
      if (!constraints?.ca || (constraints.pathLength !== undefined && seen.length - 1 > constraints.pathLength) || (usage && !(usage.usages & KeyUsageFlags.keyCertSign))) continue;
      if (await cert.verify({ publicKey: parent.publicKey, date: now }, crypto) && await walk(parent, [...seen, parent])) return true;
    }
    return false;
  }
  if (!await walk(certs[0], [certs[0]])) fail("untrusted_issuer");
  const usage = certs[0].getExtension(KeyUsagesExtension);
  if (usage && !(usage.usages & KeyUsageFlags.digitalSignature)) fail("untrusted_issuer");
  return certs[0];
}
export interface VerifyOptions {
  sessionTranscript: Uint8Array;
  trustAnchors: (string | Uint8Array)[];
  now?: Date;
  expectedDocType?: string;
  requestedElements?: Record<string, string[]>;
}
export interface VerificationResult {
  docType: string;
  namespaces: Record<string, Record<string, unknown>>;
  validity: { signed: Date; validFrom: Date; validUntil: Date };
  issuerCertificate: { subject: string };
}
export async function verifyDeviceResponse(input: Uint8Array, options: VerifyOptions): Promise<VerificationResult> {
  return guarded(async () => {
    const response = map(decode(input));
    if (response.get("status") !== 0) fail("malformed");
    const documents = array(response.get("documents"));
    if (documents.length !== 1) fail("malformed");
    const document = map(documents[0]);
    const docType = string(document.get("docType"));
    const issuerSigned = map(document.get("issuerSigned"));
    const issuerAuth = cose(issuerSigned.get("issuerAuth"));
    const now = options.now ?? new Date();
    if (!Number.isFinite(now.getTime())) fail("malformed");
    const leaf = await trustedLeaf(issuerAuth, options.trustAnchors, now);
    const issuerKey = await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"], crypto);
    await verifySignature(issuerAuth, bytes(issuerAuth.payload), issuerKey, "issuer_signature_invalid");
    const mso = map(decode(tagged(decode(bytes(issuerAuth.payload)))));
    if (mso.get("docType") !== docType || (options.expectedDocType !== undefined && options.expectedDocType !== docType)) fail("doctype_mismatch");
    if (mso.get("digestAlgorithm") !== "SHA-256") fail("unsupported_alg");
    const validityInfo = map(mso.get("validityInfo"));
    const date = (key: string): Date => {
      const v = validityInfo.get(key);
      if (!(v instanceof Date) || !Number.isFinite(v.getTime())) fail("malformed");
      return v;
    };
    const validity = { signed: date("signed"), validFrom: date("validFrom"), validUntil: date("validUntil") };
    if (validity.validFrom > validity.validUntil || validity.signed > validity.validUntil) fail("malformed");
    if (now > validity.validUntil) fail("expired");
    if (now < validity.validFrom || now < validity.signed) fail("not_yet_valid");
    const namespaces: VerificationResult["namespaces"] = Object.create(null);
    const valueDigests = map(mso.get("valueDigests"));
    const issuerNamespaces = issuerSigned.has("nameSpaces") ? map(issuerSigned.get("nameSpaces")) : new Map();
    for (const [ns, items] of issuerNamespaces) {
      string(ns);
      namespaces[ns] = Object.create(null);
      const seen = new Set<number>();
      for (const itemBytes of array(items)) {
        const item = map(decode(tagged(itemBytes)));
        const id = item.get("digestID"), name = string(item.get("elementIdentifier"));
        if (!Number.isSafeInteger(id) || id < 0 || seen.has(id) || Object.hasOwn(namespaces[ns], name)) fail("malformed");
        seen.add(id);
        const expected = map(valueDigests.get(ns)).get(id);
        if (!equal(await sha256(originalTagged(itemBytes, input)), bytes(expected))) fail("digest_mismatch");
        if (options.requestedElements && !options.requestedElements[ns]?.includes(name)) fail("unrequested_element");
        namespaces[ns][name] = item.get("elementValue");
      }
    }
    const deviceSigned = map(document.get("deviceSigned"));
    const deviceAuth = map(deviceSigned.get("deviceAuth"));
    if (deviceAuth.has("deviceMac") || !deviceAuth.has("deviceSignature")) fail("device_signature_invalid");
    const signature = cose(deviceAuth.get("deviceSignature"));
    if (signature.payload !== null) fail("device_signature_invalid");
    const deviceNamespaces = deviceSigned.get("nameSpaces");
    tagged(deviceNamespaces);
    // Preserve the encoded DeviceNameSpacesBytes inside DeviceAuthentication.
    const transcript = array(decode(options.sessionTranscript));
    if (transcript.length !== 3) fail("malformed");
    const authentication = Buffer.concat([new Uint8Array([0x84]), encode("DeviceAuthentication"), options.sessionTranscript, encode(docType), originalTagged(deviceNamespaces, input)]);
    const payload = encode(new Tag(authentication, 24));
    await verifySignature(signature, payload, await deviceKey(map(mso.get("deviceKeyInfo")).get("deviceKey")), "device_signature_invalid");
    return { docType, namespaces, validity, issuerCertificate: { subject: leaf.subject } };
  });
}

export interface OpenId4VpState {
  nonce: string;
  encryptionKeyPair: CryptoKeyPair;
  kid: string;
  jwkThumbprint: Uint8Array;
  credentialIds: Record<string, string>;
  /** Every element name the request asked for, per docType and namespace. The response may not contain others. */
  requestedElements: Record<string, Record<string, string[]>>;
  /** Per docType, one entry per required field listing the elements that can supply it. The response must carry at least one of each entry. */
  requiredElements: Record<string, { namespace: string; element: string }[][]>;
}
export async function openId4VpSessionTranscript(options: { origin: string; nonce: string; jwkThumbprint: Uint8Array }): Promise<Uint8Array> {
  // Raw RFC 7638 SHA-256 digest as a CBOR bstr, per OpenID4VP 1.0 §B.2.6.2.
  // Google's Python sample reportedly passes a string instead. This encoding is
  // UNVERIFIED against Google's reference verifier and against Google Wallet.
  return guarded(async () => {
    if (typeof options.origin !== "string" || typeof options.nonce !== "string" || bytes(options.jwkThumbprint).length !== 32) fail("malformed");
    return encode([null, null, ["OpenID4VPDCAPIHandover", await sha256(encode([options.origin, options.nonce, options.jwkThumbprint]))]]);
  });
}
export async function decryptOpenId4VpResponse(jwe: string, options: { recipientKey: CryptoKey | CryptoKeyPair; kid?: string }): Promise<unknown> {
  return guarded(async () => {
    const header = decodeProtectedHeader(jwe);
    if (header.alg !== "ECDH-ES" || header.enc !== "A128GCM") fail("unsupported_alg");
    if (options.kid !== undefined && header.kid !== options.kid) fail("decrypt_failed");
    const key = "privateKey" in options.recipientKey ? options.recipientKey.privateKey : options.recipientKey;
    const { plaintext } = await compactDecrypt(jwe, key, { keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A128GCM"] });
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)); }
    catch { return fail("malformed"); }
  }, "decrypt_failed");
}
export interface OpenId4VpVerifyOptions extends OpenId4VpState {
  origin: string;
  trustAnchors: Record<string, (string | Uint8Array)[]>;
  now?: Date;
}
export async function verifyOpenId4VpResponse(data: unknown, options: OpenId4VpVerifyOptions): Promise<VerificationResult> {
  return guarded(async () => {
    const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : fail("malformed");
    const submission = object(data);
    if (Object.keys(submission).length !== 1 || typeof submission.response !== "string") fail("malformed");
    const payload = object(await decryptOpenId4VpResponse(submission.response as string, { recipientKey: options.encryptionKeyPair, kid: options.kid }));
    const tokens = object(payload.vp_token);
    const ids = Object.keys(tokens);
    if (ids.length !== 1 || !Object.hasOwn(options.credentialIds, ids[0])) fail("malformed");
    const presentations = array(tokens[ids[0]]);
    if (presentations.length !== 1 || typeof presentations[0] !== "string") fail("malformed");
    const docType = options.credentialIds[ids[0]];
    if (!Object.hasOwn(options.requestedElements, docType)) fail("malformed");
    const requested = options.requestedElements[docType];
    const result = await verifyDeviceResponse(base64url(presentations[0]), {
      sessionTranscript: await openId4VpSessionTranscript(options),
      expectedDocType: docType, requestedElements: requested,
      trustAnchors: options.trustAnchors[docType] ?? [], now: options.now,
    });
    if (!Object.hasOwn(options.requiredElements, docType)) fail("malformed");
    for (const alternatives of options.requiredElements[docType]) {
      if (!alternatives.some(({ namespace, element }) => Object.hasOwn(result.namespaces[namespace] ?? {}, element))) fail("malformed");
    }
    return result;
  });
}
