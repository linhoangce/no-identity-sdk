import "reflect-metadata";
import { webcrypto } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { Encoder, Decoder, Tag } from "cbor-x";
import { X509Certificate, X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags } from "@peculiar/x509";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, PHOTO_ID, OfferDocument } from "@no-identity/protocol";
import { dcApiSessionTranscript, buildDcApiEncryptionInfo, decryptDcApiResponse, verifyDeviceResponse } from "@no-identity/mdoc-verifier";
import { synthetic } from "../../mdoc-verifier/test/synthetic.ts";
import { buildAppleWalletRequest, webCryptoReaderAuthSigner, MdocRequestError, type AppleWalletRequestOptions, type AppleWalletRequest, type ReaderAuthSigner } from "../src/index.ts";

const crypto = webcrypto as unknown as Crypto;
const encoder = new Encoder({ useRecords: false, tagUint8Array: false });
const decoder = new Decoder({ mapsAsObjects: false });
const encode = (value: unknown) => encoder.encode(value);
const decode = (value: Uint8Array): any => decoder.decode(value);
const foreignType = "test.synthetic.membership.7";
const registry = FieldRegistry.load({
  ...DEFAULT_FIELD_REGISTRY,
  fields: [
    ...DEFAULT_FIELD_REGISTRY.fields,
    { id: "club.member_code", label: "synthetic membership code", format: "[A-Z]{3}", elements: {
      [MDL]: [{ namespace: "test.synthetic", element: "club_code" }],
      [foreignType]: [{ namespace: "test.synthetic", element: "membership_code" }, { namespace: "test.synthetic", element: "member_class" }],
    } },
  ],
});
const offer = OfferDocument.parse({
  spec: "no-identity/0.2", offer_id: "SYNTHETIC_FOREIGN_705", version: 3,
  service: { id: "https://synthetic.example", name: "Synthetic Club" },
  title: "Synthetic observatory reservation", terms: { summary: "Synthetic terms only", date: "2026-07-01", price: { amount: "17.00", currency: "USD" } },
  required_fields: ["club.member_code"], accepted_doc_types: [MDL, foreignType], retention_days: 0,
  expires_at: Date.parse("2026-07-01T00:00:00Z") / 1000,
});
const now = new Date("2026-06-01T00:00:00Z");

// Independent verifier: reconstruct the ISO ReaderAuthentication and verify with
// the leaf certificate carried by the request, not the builder's signing key.
async function verifies(docRequest: Map<string, any>, transcript: Uint8Array): Promise<boolean> {
  const auth = docRequest.get("readerAuth");
  const chain = auth[1].get(33);
  const leaf = new X509Certificate(Uint8Array.from(Array.isArray(chain) ? chain[0] : chain).buffer);
  const key = await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"], crypto);
  const readerAuthenticationBytes = encode(new Tag(encode(["ReaderAuthentication", decode(transcript), docRequest.get("itemsRequest")]), 24));
  const data = encode(["Signature1", auth[0], new Uint8Array(), readerAuthenticationBytes]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(auth[3]).buffer, Uint8Array.from(data).buffer);
}
const documents = (result: AppleWalletRequest): Map<string, any>[] => decode(Buffer.from(result.digital.data.deviceRequest, "base64url")).get("docRequests");
const rejection = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ name: "MdocRequestError", code });

describe("offline synthetic Apple Wallet web request builder", () => {
  let signer: ReaderAuthSigner, leafDer: Uint8Array, caDer: Uint8Array, key: CryptoKey, recipientPublicKey: Uint8Array;
  beforeAll(async () => {
    const caKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const leafKeys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const ca = await X509CertificateGenerator.createSelfSigned({ name: "CN=Synthetic Reader CA", keys: caKeys, serialNumber: "31", notBefore: new Date("2026-01-01"), notAfter: new Date("2027-01-01"), signingAlgorithm: { name: "ECDSA", hash: "SHA-256" }, extensions: [new BasicConstraintsExtension(true, 0, true)] }, crypto);
    const leaf = await X509CertificateGenerator.create({ subject: "CN=Synthetic Reader", issuer: ca.subject, publicKey: leafKeys.publicKey, signingKey: caKeys.privateKey, serialNumber: "32", notBefore: new Date("2026-01-01"), notAfter: new Date("2027-01-01"), signingAlgorithm: { name: "ECDSA", hash: "SHA-256" }, extensions: [new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)] }, crypto);
    leafDer = new Uint8Array(leaf.rawData); caDer = new Uint8Array(ca.rawData); key = leafKeys.privateKey;
    signer = webCryptoReaderAuthSigner(key, [leafDer]);
    const recipient = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    recipientPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
  });
  const options = (overrides: Partial<AppleWalletRequestOptions> = {}): AppleWalletRequestOptions => ({ offer, registry, now, origin: "https://synthetic.example", recipientPublicKey, nonce: new Uint8Array(32).fill(5), signer, ...overrides });

  it.each([0, 17])("builds one signed DocRequest per accepted docType with offer-mapped foreign fields and retention_days=%i", async retention_days => {
    const result = await buildAppleWalletRequest(options({ offer: { ...offer, retention_days } }));
    expect(result.digital.protocol).toBe("org-iso-mdoc");
    const request = decode(Buffer.from(result.digital.data.deviceRequest, "base64url"));
    expect([...request.keys()]).toEqual(["version", "docRequests"]);
    expect(request.get("version")).toBe("1.0");
    const docs = documents(result);
    expect(docs).toHaveLength(2);
    expect(result.requestedElements).toEqual({
      [MDL]: { "test.synthetic": ["club_code"] },
      [foreignType]: { "test.synthetic": ["membership_code", "member_class"] },
    });
    for (const [i, doc] of docs.entries()) {
      expect([...doc.keys()]).toEqual(["itemsRequest", "readerAuth"]);
      const itemBytes = doc.get("itemsRequest");
      expect(itemBytes).toBeInstanceOf(Tag); expect(itemBytes.tag).toBe(24);
      const item = decode(itemBytes.value);
      expect([...item.keys()]).toEqual(["docType", "nameSpaces"]);
      const docType = offer.accepted_doc_types[i];
      expect(item.get("docType")).toBe(docType);
      for (const [ns, elements] of item.get("nameSpaces")) {
        expect([...elements.keys()]).toEqual(result.requestedElements[docType][ns]);
        expect([...elements.values()]).toEqual(result.requestedElements[docType][ns].map(() => retention_days > 0));
      }
      const auth = doc.get("readerAuth");
      expect(auth).toHaveLength(4); expect(decode(auth[0])).toEqual(new Map([[1, -7]]));
      expect([...auth[1].keys()]).toEqual([33]);
      expect(Buffer.from(auth[1].get(33))).toEqual(Buffer.from(leafDer));
      expect(auth[2]).toBeNull(); expect(auth[3]).toHaveLength(64);
      expect(await verifies(doc, result.sessionTranscript)).toBe(true);
    }
    expect(Buffer.from(result.sessionTranscript)).toEqual(Buffer.from(await dcApiSessionTranscript({ encryptionInfo: result.digital.data.encryptionInfo, origin: "https://synthetic.example" })));
    expect(result.digital.data.encryptionInfo).toBe(buildDcApiEncryptionInfo({ nonce: result.nonce, recipientPublicKey }));
  });
  it("requests every alternative element of a photo ID field once, and an mDL as before", async () => {
    const photoOffer = { ...offer, required_fields: ["person.given_name", "person.family_name", "person.birth_date"], accepted_doc_types: [PHOTO_ID] };
    const result = await buildAppleWalletRequest(options({ offer: photoOffer }));
    const elements = ["given_name_unicode", "given_name", "family_name_unicode", "family_name", "birth_date"];
    expect(result.requestedElements).toEqual({ [PHOTO_ID]: { "org.iso.23220.1": elements } });
    const item = decode(documents(result)[0].get("itemsRequest").value);
    expect([...item.get("nameSpaces").keys()]).toEqual(["org.iso.23220.1"]);
    expect([...item.get("nameSpaces").get("org.iso.23220.1").keys()]).toEqual(elements);
    const mdl = await buildAppleWalletRequest(options({ offer: { ...photoOffer, accepted_doc_types: [MDL] } }));
    expect(mdl.requestedElements).toEqual({ [MDL]: { "org.iso.18013.5.1": ["given_name", "family_name", "birth_date"] } });
  });
  it("supports a selected docType subset and explicit version without altering registry sources", async () => {
    const result = await buildAppleWalletRequest(options({ docTypes: [foreignType], version: "synthetic-next" }));
    expect(documents(result)).toHaveLength(1);
    expect(Object.keys(result.requestedElements)).toEqual([foreignType]);
    expect(decode(Buffer.from(result.digital.data.deviceRequest, "base64url")).get("version")).toBe("synthetic-next");
  });
  it("rejects ReaderAuth verification under different origin, different nonce, or tampered ItemsRequestBytes", async () => {
    const result = await buildAppleWalletRequest(options());
    const doc = documents(result)[0];
    const wrongOrigin = await dcApiSessionTranscript({ encryptionInfo: result.digital.data.encryptionInfo, origin: "https://other.example" });
    const wrongNonce = await dcApiSessionTranscript({ encryptionInfo: buildDcApiEncryptionInfo({ nonce: new Uint8Array(32).fill(9), recipientPublicKey }), origin: "https://synthetic.example" });
    expect(await verifies(doc, wrongOrigin)).toBe(false);
    expect(await verifies(doc, wrongNonce)).toBe(false);
    const items = decode(doc.get("itemsRequest").value); items.set("docType", "tampered");
    doc.set("itemsRequest", new Tag(encode(items), 24));
    expect(await verifies(doc, result.sessionTranscript)).toBe(false);
  });
  it("supports a custom KMS-style signer and encodes multiple certificates leaf-first", async () => {
    let calls = 0;
    const kms: ReaderAuthSigner = { x5chain: [leafDer, caDer], async sign(data) {
      calls++;
      expect(decode(data)[0]).toBe("Signature1");
      return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(data).buffer));
    } };
    const result = await buildAppleWalletRequest(options({ signer: kms }));
    expect(calls).toBe(2);
    for (const doc of documents(result)) {
      expect(doc.get("readerAuth")[1].get(33).map((cert: Uint8Array) => Buffer.from(cert))).toEqual([Buffer.from(leafDer), Buffer.from(caDer)]);
      expect(await verifies(doc, result.sessionTranscript)).toBe(true);
    }
  });
  it("generates distinct default 32-byte nonces and accepts the minimum 16-byte nonce", async () => {
    const a = await buildAppleWalletRequest(options({ nonce: undefined }));
    const b = await buildAppleWalletRequest(options({ nonce: undefined }));
    expect(a.nonce).toHaveLength(32); expect(b.nonce).toHaveLength(32);
    expect(a.nonce).not.toEqual(b.nonce);
    expect((await buildAppleWalletRequest(options({ nonce: new Uint8Array(16) }))).nonce).toHaveLength(16);
  });
  it("accepts http://localhost for local synthetic integration", async () => {
    expect((await buildAppleWalletRequest(options({ origin: "http://localhost:8787" }))).digital.protocol).toBe("org-iso-mdoc");
  });
  it.each([new Uint8Array(63), new Uint8Array(65), new Uint8Array(64)])("rejects short, long or all-zero signer signatures", async signature => {
    await rejection(buildAppleWalletRequest(options({ signer: { x5chain: [leafDer], sign: async () => signature } })), "signer_invalid");
  });
  it("maps signer exceptions to signer_invalid without leaking their message", async () => {
    const promise = buildAppleWalletRequest(options({ signer: { x5chain: [leafDer], sign: async () => { throw new Error("private KMS error"); } } }));
    await rejection(promise, "signer_invalid");
    await expect(promise).rejects.toThrow(/^signer_invalid$/);
  });
  it("rejects empty or empty-certificate x5chains in both builder and adapter", async () => {
    for (const chain of [[], [new Uint8Array()]]) {
      expect(() => webCryptoReaderAuthSigner(key, chain)).toThrow(MdocRequestError);
      await rejection(buildAppleWalletRequest(options({ signer: { ...signer, x5chain: chain } })), "signer_invalid");
    }
  });
  it("rejects non-signing keys in the WebCrypto adapter", async () => {
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    expect(() => webCryptoReaderAuthSigner(keys.privateKey, [leafDer])).toThrowError(new MdocRequestError("signer_invalid"));
  });
  it("maps malformed offers and invalid now to offer_invalid", async () => {
    await rejection(buildAppleWalletRequest(options({ offer: { ...offer, spec: "invalid" } as unknown as OfferDocument })), "offer_invalid");
    await rejection(buildAppleWalletRequest(options({ now: new Date("invalid") })), "offer_invalid");
  });
  it("rejects offer expiry at the exact epoch-second boundary and after it", async () => {
    for (const time of [offer.expires_at * 1000, offer.expires_at * 1000 + 1]) await rejection(buildAppleWalletRequest(options({ now: new Date(time) })), "offer_expired");
  });
  it.each([["unaccepted"], [], [MDL, MDL]])("rejects unaccepted, empty or repeated docType selections: %j", async (...docTypes) => {
    await rejection(buildAppleWalletRequest(options({ docTypes: docTypes as string[] })), "doc_type_not_accepted");
  });
  it("maps OfferRejected for an unmapped required field to unmapped_field", async () => {
    await rejection(buildAppleWalletRequest(options({ offer: { ...offer, required_fields: ["missing.synthetic_field"] } })), "unmapped_field");
    await rejection(buildAppleWalletRequest(options({ offer: { ...offer, required_fields: ["person.given_name"] }, docTypes: [foreignType] })), "unmapped_field");
  });
  it.each(["not a URL", "http://synthetic.example", "https://synthetic.example/path", "https://synthetic.example/", "https://user:pass@synthetic.example", "https://synthetic.example?query=yes", "https://synthetic.example#fragment"])("rejects invalid or non-origin URL %s", async origin => {
    await rejection(buildAppleWalletRequest(options({ origin })), "invalid_origin");
  });
  it.each([new Uint8Array(), new Uint8Array(64), new Uint8Array(65), Uint8Array.from([4, ...new Uint8Array(64)])])("rejects invalid length, prefix or off-curve P-256 recipient key", async recipientPublicKey => {
    await rejection(buildAppleWalletRequest(options({ recipientPublicKey })), "invalid_key");
  });
  it.each([0, 15])("rejects a %i-byte nonce", async length => {
    await rejection(buildAppleWalletRequest(options({ nonce: new Uint8Array(length) })), "invalid_nonce");
  });
  it("round-trips a builder request through the reused synthetic dcapi response fixture and issuer/device verifier", async () => {
    const fixture = await synthetic();
    const result = await buildAppleWalletRequest(options({ offer: { ...offer, required_fields: ["person.given_name"], accepted_doc_types: [MDL] }, origin: fixture.origin, nonce: fixture.nonce, recipientPublicKey: fixture.recipientPublicKey }));
    expect(Buffer.from(result.sessionTranscript)).toEqual(Buffer.from(fixture.transcript));
    const plaintext = await decryptDcApiResponse(fixture.encrypted, { recipientPrivateKey: fixture.recipient, sessionTranscript: result.sessionTranscript });
    const verified = await verifyDeviceResponse(plaintext, { sessionTranscript: result.sessionTranscript, now, trustAnchors: [fixture.ca.certificate.toString("pem")], expectedDocType: MDL, requestedElements: result.requestedElements[MDL] });
    expect(verified.namespaces[fixture.ns].given_name).toBe("SYNTHETIC PERSON");
  });
});
