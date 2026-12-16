import { beforeAll, describe, expect, it } from "vitest";
import { CompactEncrypt, type JWK } from "jose";
import { decryptOpenId4VpResponse, openId4VpSessionTranscript, verifyOpenId4VpResponse } from "../src/index.ts";
import { crypto, dec, enc, hash } from "./synthetic.ts";
import { encryptJson } from "./openid4vp-wallet.ts";

describe("[SYN] OpenID4VP transcript and JWE primitives", () => {
  let recipient: CryptoKeyPair, jwk: JWK;
  beforeAll(async () => {
    recipient = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    jwk = { ...await crypto.subtle.exportKey("jwk", recipient.publicKey), kid: "synthetic-encryption-key", use: "enc", alg: "ECDH-ES" };
  });
  it("pins our raw-byte bstr interpretation, not Google interoperability", async () => {
    const thumbprint = new Uint8Array(32).fill(251);
    const input = enc(["https://example.com", "nonce", thumbprint]);
    expect(Buffer.from(input).toString("hex")).toBe("837368747470733a2f2f6578616d706c652e636f6d656e6f6e63655820" + "fb".repeat(32));
    expect(dec(input)[2]).toBeInstanceOf(Uint8Array);
    expect(dec(input)[2]).toHaveLength(32);
    const pinned = await openId4VpSessionTranscript({ origin: "https://example.com", nonce: "nonce", jwkThumbprint: thumbprint });
    expect(Buffer.from(pinned).toString("hex")).toBe("83f6f682764f70656e4944345650444341504948616e646f7665725820df3ac6c765dbafbeb809a1dd7fddf45ff9b0ab300566f22df58a73ed9a991837");
    const options = { origin: "https://synthetic.example", nonce: "test-nonce", jwkThumbprint: new Uint8Array(32).fill(251) };
    const transcript = await openId4VpSessionTranscript(options);
    const decoded = dec(transcript);
    expect(decoded.slice(0, 2)).toEqual([null, null]);
    expect(decoded[2][0]).toBe("OpenID4VPDCAPIHandover");
    expect(decoded[2][1]).toBeInstanceOf(Uint8Array);
    expect(new Uint8Array(decoded[2][1])).toEqual(await hash(enc([options.origin, options.nonce, options.jwkThumbprint])));
    expect(new Uint8Array(decoded[2][1])).not.toEqual(await hash(enc([options.origin, options.nonce, Buffer.from(options.jwkThumbprint).toString("base64url")])));
  });
  it("decrypts JSON with both a non-extractable private key and its key pair", async () => {
    const payload = { vp_token: { credential_0: ["synthetic"] } };
    const jwe = await encryptJson(payload, jwk);
    expect(recipient.privateKey.extractable).toBe(false);
    expect(await decryptOpenId4VpResponse(jwe, { recipientKey: recipient, kid: jwk.kid })).toEqual(payload);
    expect(await decryptOpenId4VpResponse(jwe, { recipientKey: recipient.privateKey })).toEqual(payload);
  });
  it.each(["ECDH-ES+A128KW", "A256GCM"])("rejects unsupported algorithm/encoding %s", async algorithm => {
    const jwe = await encryptJson({}, jwk, algorithm === "A256GCM" ? { enc: algorithm } : { alg: algorithm });
    await expect(decryptOpenId4VpResponse(jwe, { recipientKey: recipient })).rejects.toMatchObject({ code: "unsupported_alg" });
  });
  it("rejects a wrong or missing kid when one is required", async () => {
    for (const kid of ["different", undefined]) {
      const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const jwe = await new CompactEncrypt(new TextEncoder().encode("{}")).setProtectedHeader({ alg: "ECDH-ES", enc: "A128GCM", ...(kid ? { kid } : {}) }).encrypt(publicKey);
      await expect(decryptOpenId4VpResponse(jwe, { recipientKey: recipient, kid: jwk.kid })).rejects.toMatchObject({ code: "decrypt_failed" });
    }
  });
  it("rejects malformed/tampered JWE and a different recipient", async () => {
    const jwe = await encryptJson({}, jwk), parts = jwe.split(".");
    parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
    const other = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    for (const [value, key] of [["not-jwe", recipient], [parts.join("."), recipient], [jwe, other]] as const) {
      await expect(decryptOpenId4VpResponse(value, { recipientKey: key })).rejects.toMatchObject({ code: "decrypt_failed" });
    }
  });
  it("rejects authenticated plaintext that is not JSON", async () => {
    const jwe = await new CompactEncrypt(new TextEncoder().encode("invalid json")).setProtectedHeader({ alg: "ECDH-ES", enc: "A128GCM" }).encrypt(recipient.publicKey);
    await expect(decryptOpenId4VpResponse(jwe, { recipientKey: recipient })).rejects.toMatchObject({ code: "malformed" });
  });
  it.each([null, [], {}, { response: 3 }, { response: "jwe", extra: true }])("rejects malformed DC API submission %j", async data => {
    await expect(verifyOpenId4VpResponse(data, { nonce: "nonce", encryptionKeyPair: recipient, kid: "key", jwkThumbprint: new Uint8Array(32), credentialIds: {}, requestedElements: {}, requiredElements: {}, origin: "https://synthetic.example", trustAnchors: {} })).rejects.toMatchObject({ code: "malformed" });
  });
});
