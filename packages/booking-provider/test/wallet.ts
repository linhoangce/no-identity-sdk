// Offline synthetic fixture wallet, not Apple Wallet output.
import "reflect-metadata";
import { Tag } from "cbor-x";
import { X509Certificate, X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags } from "@peculiar/x509";
import { buildDcApiEncryptionInfo, dcApiSessionTranscript } from "@no-identity/mdoc-verifier";
import type { AppleWalletRequest } from "@no-identity/mdoc-request";
import { crypto, enc, dec, hash, ecKey, hpke, sign, testCa } from "../../mdoc-verifier/test/synthetic.ts";

export { testCa, crypto };
export async function utopiaShapedCa() {
  const keys = await ecKey();
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: "C=UT,CN=Utopia IACA", keys, serialNumber: "01",
    notBefore: new Date("2020-01-01"), notAfter: new Date("2100-01-01"),
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [new BasicConstraintsExtension(true, 1, true), new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)],
  }, crypto);
  return { keys, certificate };
}
export async function certificate(ca: Awaited<ReturnType<typeof testCa>>, name: string) {
  const keys = await ecKey();
  const cert = await X509CertificateGenerator.create({
    subject: `CN=Synthetic ${name}`, issuer: ca.certificate.subject, publicKey: keys.publicKey, signingKey: ca.keys.privateKey,
    serialNumber: name === "Reader" ? "02" : "03", notBefore: new Date("2020-01-01"), notAfter: new Date("2100-01-01"),
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [new BasicConstraintsExtension(false), new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)],
  }, crypto);
  return { keys, cert };
}
export interface WalletOptions {
  /** The elements the wallet holds, by name. It discloses the requested ones it holds. */
  values: Record<string, unknown>;
  extras?: { namespace: string; element: string; value: unknown }[];
  omit?: string[];
  origin?: string;
  docType?: string;
  corruptSignature?: boolean;
  validUntil?: Date;
  twoDocuments?: boolean;
  responseDocType?: string;
  transcriptNonce?: Uint8Array;
  transcriptRecipientPublicKey?: Uint8Array;
  encryptionRecipientPublicKey?: Uint8Array;
}
export async function fixtureWallet(readerCa: Awaited<ReturnType<typeof testCa>>, issuerCa: Awaited<ReturnType<typeof testCa>>) {
  const issuer = await certificate(issuerCa, "Issuer");
  const device = await ecKey();
  const jwk = await crypto.subtle.exportKey("jwk", device.publicKey);
  const deviceKey = new Map<number, unknown>([[1, 2], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
  return async (digital: AppleWalletRequest["digital"], pageOrigin: string, options: WalletOptions) => {
    if (digital.protocol !== "org-iso-mdoc") throw new Error("wrong request protocol");
    const transcript = await dcApiSessionTranscript({ encryptionInfo: digital.data.encryptionInfo, origin: pageOrigin });
    const request = dec(Buffer.from(digital.data.deviceRequest, "base64url"));
    const requested: { docType: string; namespaces: Map<string, Map<string, boolean>> }[] = [];
    for (const doc of request.get("docRequests")) {
      const items = doc.get("itemsRequest"), readerAuth = doc.get("readerAuth");
      if (!(items instanceof Tag) || items.tag !== 24 || readerAuth[2] !== null || dec(readerAuth[0]).get(1) !== -7) throw new Error("bad ReaderAuth structure");
      const chain = readerAuth[1].get(33);
      const leaf = new X509Certificate(Uint8Array.from(Array.isArray(chain) ? chain[0] : chain).buffer);
      if (!await leaf.verify({ publicKey: readerCa.certificate.publicKey, date: new Date("2026-06-01") }, crypto)) throw new Error("untrusted reader");
      const key = await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"], crypto);
      const payload = enc(new Tag(enc(["ReaderAuthentication", dec(transcript), items]), 24));
      const signed = enc(["Signature1", readerAuth[0], new Uint8Array(), payload]);
      if (!await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Uint8Array.from(readerAuth[3]).buffer, Uint8Array.from(signed).buffer)) throw new Error("invalid ReaderAuth signature");
      const decoded = dec(items.value);
      requested.push({ docType: decoded.get("docType"), namespaces: decoded.get("nameSpaces") });
    }
    const selected = options.docType ? requested.find(r => r.docType === options.docType)! : requested[0];
    if (!selected) throw new Error("document not requested");
    if (options.responseDocType) selected.docType = options.responseDocType;
    const namespaces = new Map<string, Tag[]>(), digests = new Map<string, Map<number, Uint8Array>>();
    async function add(ns: string, element: string, value: unknown) {
      const items = namespaces.get(ns) ?? [], hashes = digests.get(ns) ?? new Map();
      const id = items.length;
      const item = new Tag(enc(new Map<string, unknown>([["digestID", id], ["random", crypto.getRandomValues(new Uint8Array(32))], ["elementIdentifier", element], ["elementValue", value]])), 24);
      items.push(item); hashes.set(id, await hash(enc(item)));
      namespaces.set(ns, items); digests.set(ns, hashes);
    }
    for (const [ns, elements] of selected.namespaces) for (const element of elements.keys()) {
      if (Object.hasOwn(options.values, element) && !options.omit?.includes(element)) await add(ns, element, options.values[element]);
    }
    for (const extra of options.extras ?? []) await add(extra.namespace, extra.element, extra.value);
    const mso = new Map<string, unknown>([
      ["version", "1.0"], ["digestAlgorithm", "SHA-256"], ["docType", selected.docType],
      ["deviceKeyInfo", new Map([["deviceKey", deviceKey]])], ["valueDigests", digests],
      ["validityInfo", new Map([["signed", new Date("2022-01-01")], ["validFrom", new Date("2022-01-01")], ["validUntil", options.validUntil ?? new Date("2030-01-01")]])],
    ]);
    const issuerAuth = await sign(enc(new Tag(enc(mso), 24)), issuer.keys.privateKey, new Map([[33, new Uint8Array(issuer.cert.rawData)]]));
    const deviceNamespaces = new Tag(enc(new Map()), 24);
    let deviceEncryptionInfo = digital.data.encryptionInfo;
    if (options.transcriptNonce || options.transcriptRecipientPublicKey) {
      const original = dec(Buffer.from(deviceEncryptionInfo, "base64url"))[1];
      const key = original.get("recipientPublicKey");
      deviceEncryptionInfo = buildDcApiEncryptionInfo({
        nonce: options.transcriptNonce ?? original.get("nonce"),
        recipientPublicKey: options.transcriptRecipientPublicKey ?? Uint8Array.from([4, ...key.get(-2), ...key.get(-3)]),
      });
    }
    const deviceTranscript = await dcApiSessionTranscript({ encryptionInfo: deviceEncryptionInfo, origin: options.origin ?? pageOrigin });
    const deviceSignature = await sign(enc(new Tag(enc(["DeviceAuthentication", dec(deviceTranscript), selected.docType, deviceNamespaces]), 24)), device.privateKey);
    deviceSignature[2] = null;
    if (options.corruptSignature) deviceSignature[3][0] ^= 1;
    const document = new Map<string, unknown>([
      ["docType", selected.docType], ["issuerSigned", new Map<string, unknown>([["issuerAuth", issuerAuth], ["nameSpaces", namespaces]])],
      ["deviceSigned", new Map<string, unknown>([["nameSpaces", deviceNamespaces], ["deviceAuth", new Map([["deviceSignature", deviceSignature]])]])],
    ]);
    const response = enc(new Map<string, unknown>([["version", "1.0"], ["status", 0], ["documents", options.twoDocuments ? [document, document] : [document]]]));
    const encryption = dec(Buffer.from(digital.data.encryptionInfo, "base64url"));
    const recipient = encryption[1].get("recipientPublicKey");
    const recipientPublicKey = options.encryptionRecipientPublicKey
      ? await crypto.subtle.importKey("raw", Uint8Array.from(options.encryptionRecipientPublicKey).buffer, { name: "ECDH", namedCurve: "P-256" }, true, [])
      : await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: Buffer.from(recipient.get(-2)).toString("base64url"), y: Buffer.from(recipient.get(-3)).toString("base64url") }, { name: "ECDH", namedCurve: "P-256" }, true, []);
    const sender = await hpke().createSenderContext({ recipientPublicKey, info: transcript });
    const cipherText = new Uint8Array(await sender.seal(response));
    return { protocol: "org-iso-mdoc", data: { response: Buffer.from(enc(["dcapi", new Map([["enc", new Uint8Array(sender.enc)], ["cipherText", cipherText]])])).toString("base64url") } };
  };
}
