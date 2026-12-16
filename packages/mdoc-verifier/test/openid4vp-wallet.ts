// [SYN] Offline wallet, with transcript and JAR verification independent of the production helpers.
import { CompactEncrypt, compactVerify, calculateJwkThumbprint, importJWK, type JWK } from "jose";
import { X509Certificate } from "@peculiar/x509";
import { Tag } from "cbor-x";
import { crypto, dec, enc, hash, ecKey, sign, synthetic } from "./synthetic.ts";

export interface WalletMutation {
  origin?: string;
  nonce?: string;
  jwkThumbprint?: Uint8Array;
  credentialId?: string;
  docType?: string;
  selectDocType?: string;
  /** Element names the wallet holds (default: all). It answers the first claim set it can satisfy, or declines. */
  holds?: string[];
  /** Drop claims whose element name is listed, from whatever claims were selected. */
  omitElements?: string[];
  values?: Record<string, unknown>;
  extra?: boolean;
  missing?: boolean;
  twoDocuments?: boolean;
  validUntil?: Date;
}
export async function independentTranscript(origin: string, nonce: string, jwkThumbprint: Uint8Array) {
  return enc([null, null, ["OpenID4VPDCAPIHandover", await hash(enc([origin, nonce, jwkThumbprint]))]]);
}
export async function encryptJson(payload: unknown, jwk: JWK, options: { kid?: string; enc?: string; alg?: string } = {}) {
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: options.alg ?? "ECDH-ES", enc: options.enc ?? "A128GCM", kid: options.kid ?? jwk.kid })
    .encrypt(await importJWK(jwk, "ECDH-ES"));
}
export async function makeMdoc(source: Awaited<ReturnType<typeof synthetic>>, docType: string, paths: string[][], transcript: Uint8Array, mutation: WalletMutation = {}) {
  const device = await ecKey(), publicJwk = await crypto.subtle.exportKey("jwk", device.publicKey);
  const deviceKey = new Map<number, unknown>([[1, 2], [-1, 1], [-2, Buffer.from(publicJwk.x!, "base64url")], [-3, Buffer.from(publicJwk.y!, "base64url")]]);
  const namespaces = new Map<string, Tag[]>(), digests = new Map<string, Map<number, Uint8Array>>();
  const requested = paths.map(path => [...path]);
  if (mutation.missing) requested.shift();
  if (mutation.extra) requested.push([paths[0][0], "unrequested_canary"]);
  for (const [ns, name] of requested) {
    const items = namespaces.get(ns) ?? [], hashes = digests.get(ns) ?? new Map();
    const id = items.length;
    const value = mutation.values?.[name] ?? `SYNTHETIC ${name}`;
    const item = new Tag(enc(new Map<string, unknown>([["digestID", id], ["random", crypto.getRandomValues(new Uint8Array(32))], ["elementIdentifier", name], ["elementValue", value]])), 24);
    items.push(item); hashes.set(id, await hash(enc(item)));
    namespaces.set(ns, items); digests.set(ns, hashes);
  }
  const mso = new Map(source.mso);
  mso.set("docType", docType); mso.set("deviceKeyInfo", new Map([["deviceKey", deviceKey]])); mso.set("valueDigests", digests);
  if (mutation.validUntil) {
    const validity = new Map(mso.get("validityInfo") as Map<string, unknown>);
    validity.set("validUntil", mutation.validUntil); mso.set("validityInfo", validity);
  }
  const issuerSigned = source.document.get("issuerSigned") as Map<string, any>;
  const issuerAuth = await sign(enc(new Tag(enc(mso), 24)), source.signer.privateKey, issuerSigned.get("issuerAuth")[1]);
  const deviceNamespaces = new Tag(enc(new Map()), 24);
  const deviceSignature = await sign(enc(new Tag(enc(["DeviceAuthentication", dec(transcript), docType, deviceNamespaces]), 24)), device.privateKey);
  deviceSignature[2] = null;
  const document = new Map<string, unknown>([
    ["docType", docType], ["issuerSigned", new Map<string, unknown>([["issuerAuth", issuerAuth], ["nameSpaces", namespaces]])],
    ["deviceSigned", new Map<string, unknown>([["nameSpaces", deviceNamespaces], ["deviceAuth", new Map([["deviceSignature", deviceSignature]])]])],
  ]);
  return enc(new Map<string, unknown>([["version", "1.0"], ["status", 0], ["documents", mutation.twoDocuments ? [document, document] : [document]]]));
}
export async function fixtureWallet(source: Awaited<ReturnType<typeof synthetic>>, request: string, origin: string, mutation: WalletMutation = {}) {
  const encodedHeader = JSON.parse(Buffer.from(request.split(".")[0], "base64url").toString());
  if (encodedHeader.alg !== "ES256" || encodedHeader.typ !== "oauth-authz-req+jwt") throw new Error("invalid JAR header");
  const leafBytes = Buffer.from(encodedHeader.x5c[0], "base64");
  const leaf = new X509Certificate(Uint8Array.from(leafBytes).buffer);
  const key = await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"], crypto);
  const { payload } = await compactVerify(request, key, { algorithms: ["ES256"] });
  const jar = JSON.parse(new TextDecoder().decode(payload));
  if (jar.client_id !== `x509_hash:${Buffer.from(await hash(leafBytes)).toString("base64url")}`) throw new Error("incorrect client_id");
  if (JSON.stringify(jar.expected_origins) !== JSON.stringify([origin])) throw new Error("unexpected origin");
  if (jar.response_type !== "vp_token" || jar.response_mode !== "dc_api.jwt") throw new Error("invalid response mode");
  const jwk = jar.client_metadata.jwks.keys[0];
  const thumbprint = new Uint8Array(Buffer.from(await calculateJwkThumbprint(jwk), "base64url"));
  const selected = jar.dcql_query.credentials.find((c: any) =>
    (!mutation.credentialId || c.id === mutation.credentialId) &&
    (!mutation.selectDocType || c.meta.doctype_value === mutation.selectDocType));
  if (!selected) throw new Error("unknown credential");
  const claims = selected.claims as { id?: string; path: string[] }[];
  const held = (claim: { path: string[] } | undefined) => claim !== undefined && (!mutation.holds || mutation.holds.includes(claim.path[1]));
  let paths = claims.map(c => [...c.path]);
  if (selected.claim_sets) {
    const set = selected.claim_sets.find((set: string[]) => set.every(claimId => held(claims.find(c => c.id === claimId))));
    if (!set) throw new Error("no satisfiable claim set");
    paths = claims.filter(c => c.id !== undefined && set.includes(c.id)).map(c => [...c.path]);
  } else if (!claims.every(held)) throw new Error("credential query not satisfiable");
  if (mutation.omitElements) paths = paths.filter(([, element]) => !mutation.omitElements!.includes(element));
  const transcript = await independentTranscript(mutation.origin ?? origin, mutation.nonce ?? jar.nonce, mutation.jwkThumbprint ?? thumbprint);
  const response = await makeMdoc(source, mutation.docType ?? selected.meta.doctype_value, paths, transcript, mutation);
  const json: { vp_token: Record<string, string[]> } = { vp_token: { [selected.id]: [Buffer.from(response).toString("base64url")] } };
  return { data: { response: await encryptJson(json, jwk) }, json, jwk, jar, response };
}
