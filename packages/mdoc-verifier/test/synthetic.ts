// Synthetic credentials only; this fixture is not Apple Wallet output.
import "reflect-metadata";
import { webcrypto } from "node:crypto";
import { Encoder, Decoder, Tag } from "cbor-x";
import { CipherSuite, DhkemP256HkdfSha256, HkdfSha256, Aes128Gcm } from "@hpke/core";
import { X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags } from "@peculiar/x509";
import { buildDcApiEncryptionInfo, dcApiSessionTranscript } from "../src/index.ts";

export const crypto = webcrypto as unknown as Crypto;
const encoder = new Encoder({ useRecords: false, mapsAsObjects: false, tagUint8Array: false });
export const enc = (v: unknown): Uint8Array => encoder.encode(v);
export const dec = (v: Uint8Array): any => new Decoder({ mapsAsObjects: false, copyBuffers: true }).decode(v);
export const hash = async (v: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(v).buffer));
export const hpke = () => new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
type Curve = "P-256" | "P-384";
type Digest = "SHA-256" | "SHA-384";
export const ecKey = (curve: Curve = "P-256") => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: curve }, true, ["sign", "verify"]);
export async function testCa(curve: Curve = "P-256", digest: Digest = "SHA-256") {
  const keys = await ecKey(curve);
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: "CN=Synthetic Test IACA", keys, serialNumber: "01",
    notBefore: new Date("2020-01-01"), notAfter: new Date("2100-01-01"),
    signingAlgorithm: { name: "ECDSA", hash: digest },
    extensions: [new BasicConstraintsExtension(true, 1, true), new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)],
  }, crypto);
  return { keys, certificate };
}
export async function sign(payload: Uint8Array, key: CryptoKey, headers = new Map()): Promise<any[]> {
  const protectedBytes = enc(new Map([[1, -7]]));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(enc(["Signature1", protectedBytes, new Uint8Array(), payload])).buffer));
  return [protectedBytes, headers, payload, signature];
}
// The curve and digest are the issuing CA's. The document signer and device keys are always P-256.
export async function synthetic(curve: Curve = "P-256", digest: Digest = "SHA-256") {
  const ca = await testCa(curve, digest), signer = await ecKey(), device = await ecKey();
  const certificate = await X509CertificateGenerator.create({
    subject: "CN=Synthetic Document Signer", issuer: ca.certificate.subject,
    publicKey: signer.publicKey, signingKey: ca.keys.privateKey, serialNumber: "02",
    notBefore: new Date("2020-01-01"), notAfter: new Date("2100-01-01"),
    signingAlgorithm: { name: "ECDSA", hash: digest },
    extensions: [new BasicConstraintsExtension(false), new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)],
  }, crypto);
  const recipient = await hpke().kem.generateKeyPair();
  const recipientPublicKey = new Uint8Array(await hpke().kem.serializePublicKey(recipient.publicKey));
  const nonce = new Uint8Array(32).fill(7), origin = "https://synthetic.example";
  const encryptionInfo = buildDcApiEncryptionInfo({ nonce, recipientPublicKey });
  const transcript = await dcApiSessionTranscript({ encryptionInfo, origin });
  const docType = "org.iso.18013.5.1.mDL", ns = "org.iso.18013.5.1";
  const jwk = await crypto.subtle.exportKey("jwk", device.publicKey);
  const key = new Map<number, unknown>([[1, 2], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
  const item = new Tag(enc(new Map<string, unknown>([["digestID", 0], ["random", new Uint8Array(32).fill(9)], ["elementIdentifier", "given_name"], ["elementValue", "SYNTHETIC PERSON"]])), 24);
  const mso = new Map<string, unknown>([
    ["version", "1.0"], ["digestAlgorithm", "SHA-256"], ["docType", docType],
    ["deviceKeyInfo", new Map([["deviceKey", key]])],
    ["valueDigests", new Map([[ns, new Map([[0, await hash(enc(item))]])]])],
    ["validityInfo", new Map([["signed", new Date("2022-01-01")], ["validFrom", new Date("2022-01-01")], ["validUntil", new Date("2030-01-01")]])],
  ]);
  const issuerAuth = await sign(enc(new Tag(enc(mso), 24)), signer.privateKey, new Map([[33, new Uint8Array(certificate.rawData)]]));
  const deviceNamespaces = new Tag(enc(new Map()), 24);
  const deviceSignature = await sign(enc(new Tag(enc(["DeviceAuthentication", dec(transcript), docType, deviceNamespaces]), 24)), device.privateKey);
  deviceSignature[2] = null;
  const document = new Map<string, unknown>([
    ["docType", docType], ["issuerSigned", new Map<string, unknown>([["issuerAuth", issuerAuth], ["nameSpaces", new Map([[ns, [item]]])]])],
    ["deviceSigned", new Map<string, unknown>([["nameSpaces", deviceNamespaces], ["deviceAuth", new Map([["deviceSignature", deviceSignature]])]])],
  ]);
  const response = enc(new Map<string, unknown>([["version", "1.0"], ["status", 0], ["documents", [document]]]));
  const sender = await hpke().createSenderContext({ recipientPublicKey: recipient.publicKey, info: transcript });
  const cipherText = new Uint8Array(await sender.seal(response));
  const encrypted = Buffer.from(enc(["dcapi", new Map([["enc", new Uint8Array(sender.enc)], ["cipherText", cipherText]])])).toString("base64url");
  return { response, encrypted, recipient, recipientPublicKey, nonce, origin, encryptionInfo, transcript, docType, ns, ca, signer, mso, document };
}
