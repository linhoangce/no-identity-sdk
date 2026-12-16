import { beforeAll, describe, expect, it } from "vitest";
import { Tag } from "cbor-x";
import { verifyDeviceResponse, dcApiSessionTranscript, buildDcApiEncryptionInfo, decryptDcApiResponse, MdocVerificationError } from "../src/index.ts";
import { crypto, enc, dec, hash, testCa, synthetic, sign } from "./synthetic.ts";

const now = new Date("2022-06-01T00:00:00Z");
function mutate(input: Uint8Array, change: (doc: Map<string, any>, response: Map<string, any>) => void) {
  const response = dec(input);
  change(response.get("documents")[0], response);
  return enc(response);
}
const issuer = (doc: Map<string, any>) => doc.get("issuerSigned");
const deviceSignature = (doc: Map<string, any>) => doc.get("deviceSigned").get("deviceAuth").get("deviceSignature");
const error = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ name: "MdocVerificationError", code });

describe("synthetic Annex C dcapi web path (not Apple/Safari output)", () => {
  let f: Awaited<ReturnType<typeof synthetic>>;
  beforeAll(async () => { f = await synthetic(); });
  const options = () => ({ sessionTranscript: f.transcript, trustAnchors: [f.ca.certificate.toString("pem")], now });
  it("builds COSE_Key encryptionInfo and the Annex C hash over the exact base64url string and origin", async () => {
    const decoded = dec(Buffer.from(f.encryptionInfo, "base64url"));
    expect(decoded[0]).toBe("dcapi");
    expect(Buffer.from(decoded[1].get("nonce"))).toEqual(Buffer.from(f.nonce));
    expect(decoded[1].get("recipientPublicKey").get(-1)).toBe(1);
    expect(Buffer.from(f.transcript)).toEqual(Buffer.from(enc([null, null, ["dcapi", await hash(enc([f.encryptionInfo, f.origin]))]])));
  });
  it("decrypts HPKE base-mode web response and verifies synthetic issuer and device signatures", async () => {
    const decrypted = await decryptDcApiResponse(f.encrypted, { recipientPrivateKey: f.recipient.privateKey, sessionTranscript: f.transcript });
    expect(Buffer.from(decrypted)).toEqual(Buffer.from(f.response));
    const result = await verifyDeviceResponse(decrypted, { ...options(), expectedDocType: f.docType, requestedElements: { [f.ns]: ["given_name"] } });
    expect(result.namespaces[f.ns].given_name).toBe("SYNTHETIC PERSON");
  });
  it("decrypts dcapi with a non-extractable recipient private key and supplied public key", async () => {
    const privateKey = await crypto.subtle.importKey("jwk", await crypto.subtle.exportKey("jwk", f.recipient.privateKey), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    expect(privateKey.extractable).toBe(false);
    const decrypted = await decryptDcApiResponse(f.encrypted, { recipientPrivateKey: { privateKey, publicKey: f.recipient.publicKey }, sessionTranscript: f.transcript });
    expect(Buffer.from(decrypted)).toEqual(Buffer.from(f.response));
  });
  it.each(["origin", "nonce"])("rejects wrong %s both at web decryption and detached device verification", async field => {
    const encryptionInfo = field === "nonce" ? buildDcApiEncryptionInfo({ nonce: new Uint8Array(32), recipientPublicKey: f.recipientPublicKey }) : f.encryptionInfo;
    const wrong = await dcApiSessionTranscript({ encryptionInfo, origin: field === "origin" ? "https://wrong.example" : f.origin });
    await error(decryptDcApiResponse(f.encrypted, { recipientPrivateKey: f.recipient.privateKey, sessionTranscript: wrong }), "decrypt_failed");
    await error(verifyDeviceResponse(f.response, { ...options(), sessionTranscript: wrong }), "device_signature_invalid");
  });
  it("rejects altered HPKE ciphertext without releasing plaintext", async () => {
    const envelope = dec(Buffer.from(f.encrypted, "base64url")); envelope[1].get("cipherText")[0] ^= 1;
    await error(decryptDcApiResponse(Buffer.from(enc(envelope)).toString("base64url"), { recipientPrivateKey: f.recipient.privateKey, sessionTranscript: f.transcript }), "decrypt_failed");
  });
  it("rejects expired synthetic MSO", async () => {
    await error(verifyDeviceResponse(f.response, { ...options(), now: new Date("2031-01-01") }), "expired");
  });
  it("rejects not-yet-valid synthetic MSO", async () => {
    await error(verifyDeviceResponse(f.response, { ...options(), now: new Date("2021-01-01") }), "not_yet_valid");
  });
  it("rejects synthetic issuer under unrelated generated CA", async () => {
    await error(verifyDeviceResponse(f.response, { ...options(), trustAnchors: [(await testCa()).certificate.toString("pem")] }), "untrusted_issuer");
  });
  it("accepts a P-256 document signer under a P-384 IACA", async () => {
    const g = await synthetic("P-384", "SHA-384");
    expect(g.ca.certificate.publicKey.algorithm).toMatchObject({ name: "ECDSA", namedCurve: "P-384" });
    expect(g.ca.certificate.signatureAlgorithm).toMatchObject({ name: "ECDSA", hash: { name: "SHA-384" } });
    expect(g.signer.publicKey.algorithm).toMatchObject({ name: "ECDSA", namedCurve: "P-256" });
    const result = await verifyDeviceResponse(g.response, { sessionTranscript: g.transcript, trustAnchors: [new Uint8Array(g.ca.certificate.rawData)], now, expectedDocType: g.docType });
    expect(result.namespaces[g.ns].given_name).toBe("SYNTHETIC PERSON");
    await error(verifyDeviceResponse(g.response, { sessionTranscript: g.transcript, trustAnchors: [new Uint8Array((await testCa("P-384", "SHA-384")).certificate.rawData)], now }), "untrusted_issuer");
  });
  it("rejects a disclosed element outside the requested namespace/element allowlist", async () => {
    await error(verifyDeviceResponse(f.response, { ...options(), requestedElements: {} }), "unrequested_element");
  });
  it("accepts absent issuerSigned.nameSpaces as no disclosed elements while verifying both signatures", async () => {
    const response = mutate(f.response, doc => { issuer(doc).delete("nameSpaces"); });
    const result = await verifyDeviceResponse(response, { ...options(), requestedElements: {} });
    expect(result.namespaces).toEqual({});
    await error(verifyDeviceResponse(mutate(response, doc => { deviceSignature(doc)[3][0] ^= 1; }), options()), "device_signature_invalid");
    await error(verifyDeviceResponse(mutate(response, doc => { issuer(doc).get("issuerAuth")[3][0] ^= 1; }), options()), "issuer_signature_invalid");
  });
  it("rejects null issuerSigned.nameSpaces rather than treating it as absent", async () => {
    await error(verifyDeviceResponse(mutate(f.response, doc => { issuer(doc).set("nameSpaces", null); }), options()), "malformed");
  });
  it("rejects wrong expected docType", async () => {
    await error(verifyDeviceResponse(f.response, { ...options(), expectedDocType: "wrong" }), "doctype_mismatch");
  });
  it.each(["missing", "zeroed", "deviceMac"])("rejects %s device authentication without simulator bypass", async mode => {
    const altered = mutate(f.response, doc => {
      const auth = doc.get("deviceSigned").get("deviceAuth");
      if (mode === "zeroed") auth.get("deviceSignature")[3].fill(0);
      else { auth.delete("deviceSignature"); if (mode === "deviceMac") auth.set("deviceMac", []); }
    });
    await error(verifyDeviceResponse(altered, options()), "device_signature_invalid");
  });
  it("rejects zeroed issuer signatures", async () => {
    await error(verifyDeviceResponse(mutate(f.response, doc => { issuer(doc).get("issuerAuth")[3].fill(0); }), options()), "issuer_signature_invalid");
  });
  it("rejects unsupported COSE algorithm", async () => {
    await error(verifyDeviceResponse(mutate(f.response, doc => { issuer(doc).get("issuerAuth")[0] = enc(new Map([[1, -35]])); }), options()), "unsupported_alg");
  });
  it.each(["zero documents", "multiple documents", "nonzero status"])("rejects %s", async mode => {
    await error(verifyDeviceResponse(mutate(f.response, (doc, response) => {
      if (mode === "nonzero status") response.set("status", 10);
      else response.set("documents", mode === "zero documents" ? [] : [doc, doc]);
    }), options()), "malformed");
  });
  it("rejects empty or malformed inputs with typed errors", async () => {
    await error(verifyDeviceResponse(new Uint8Array(), options()), "malformed");
    await error(decryptDcApiResponse("%%%", { recipientPrivateKey: f.recipient.privateKey, sessionTranscript: f.transcript }), "malformed");
    expect(new MdocVerificationError("malformed").code).toBe("malformed");
  });
  it("digests exact non-minimal tag-24 bytes rather than re-encoding them", async () => {
    const response = dec(f.response), doc = response.get("documents")[0];
    const item = issuer(doc).get("nameSpaces").get(f.ns)[0];
    const canonical = enc(item);
    const nonminimal = Buffer.concat([Buffer.from([0xd9, 0x00, 0x18]), canonical.subarray(2)]);
    const mso = dec(dec(issuer(doc).get("issuerAuth")[2]).value);
    mso.get("valueDigests").get(f.ns).set(0, await hash(nonminimal));
    issuer(doc).set("issuerAuth", await sign(enc(new Tag(enc(mso), 24)), f.signer.privateKey, issuer(doc).get("issuerAuth")[1]));
    const encoded = Buffer.from(enc(response));
    const position = encoded.indexOf(Buffer.from(canonical));
    expect(position).toBeGreaterThan(0);
    const originalBytes = Buffer.concat([encoded.subarray(0, position), nonminimal, encoded.subarray(position + canonical.length)]);
    expect((await verifyDeviceResponse(originalBytes, options())).docType).toBe(f.docType);
    await error(verifyDeviceResponse(enc(dec(originalBytes)), options()), "digest_mismatch");
  });
});
