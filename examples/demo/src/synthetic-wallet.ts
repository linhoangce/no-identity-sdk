// The synthetic wallet is the fixture the booking-provider tests use. It is not Apple Wallet
// or Google Wallet output; it answers Annex C requests with credentials from a synthetic issuer.

import "reflect-metadata";
import { BasicConstraintsExtension, KeyUsageFlags, KeyUsagesExtension, X509Certificate, X509CertificateGenerator } from "@peculiar/x509";
import { crypto, fixtureWallet, testCa } from "../../../packages/booking-provider/test/wallet.ts";
import { dec } from "../../../packages/mdoc-verifier/test/synthetic.ts";
import { WALLET_VALUES, derBlocks, pem, readState, writeState } from "./shared.ts";

export { certificate, crypto, fixtureWallet, testCa } from "../../../packages/booking-provider/test/wallet.ts";

type SyntheticCa = Awaited<ReturnType<typeof testCa>>;
export interface WalletRequest { protocol: string; data: { deviceRequest: string; encryptionInfo: string } }
const EC_P256 = { name: "ECDSA", namedCurve: "P-256" };

/** A reader certificate issued by the synthetic reader authority, named after the requester the wallet shows. */
export async function readerCertificate(ca: SyntheticCa, name: string) {
  const keys = await crypto.subtle.generateKey(EC_P256, true, ["sign", "verify"]);
  const cert = await X509CertificateGenerator.create({
    subject: `CN=${name.replace(/[,=+<>#;\\"]/g, "")}`, issuer: ca.certificate.subject, publicKey: keys.publicKey, signingKey: ca.keys.privateKey,
    serialNumber: "02", notBefore: new Date("2020-01-01"), notAfter: new Date("2100-01-01"),
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
    extensions: [new BasicConstraintsExtension(false), new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)],
  }, crypto);
  return { keys, cert };
}

export async function saveCa(name: string, ca: SyntheticCa): Promise<void> {
  writeState(`${name}.pem`, pem("CERTIFICATE", ca.certificate.rawData));
  writeState(`${name}-key.pem`, pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", ca.keys.privateKey)));
}

export async function loadCa(name: string): Promise<SyntheticCa> {
  const certificate = new X509Certificate(Uint8Array.from(derBlocks(readState(`${name}.pem`), "CERTIFICATE")[0]!).buffer);
  const privateKey = await crypto.subtle.importKey("pkcs8", Uint8Array.from(derBlocks(readState(`${name}-key.pem`), "PRIVATE KEY")[0]!).buffer, EC_P256, false, ["sign"]);
  const publicKey = await certificate.publicKey.export(EC_P256, ["verify"], crypto);
  return { keys: { privateKey, publicKey }, certificate };
}

/** What a wallet shows before consent: the document, the elements asked for and who signed the request. */
export function describeWalletRequest(request: WalletRequest) {
  const doc = dec(Buffer.from(request.data.deviceRequest, "base64url")).get("docRequests")[0];
  const items = doc.get("itemsRequest");
  if (items?.tag !== 24 || !(items.value instanceof Uint8Array)) throw new Error("The wallet request has no items request.");
  const decoded = dec(items.value), chain = doc.get("readerAuth")[1].get(33);
  const leaf = new X509Certificate(Uint8Array.from(Array.isArray(chain) ? chain[0] : chain).buffer);
  const elements: { namespace: string; element: string; retain: boolean }[] = [];
  for (const [namespace, names] of decoded.get("nameSpaces") as Map<string, Map<string, boolean>>) {
    for (const [element, retain] of names) elements.push({ namespace, element, retain });
  }
  return { docType: decoded.get("docType") as string, elements, reader: leaf.subject };
}

export async function answerWalletRequest(request: WalletRequest, origin: string) {
  const wallet = await fixtureWallet(await loadCa("reader-ca"), await loadCa("issuer-ca"));
  return wallet({ protocol: "org-iso-mdoc", data: request.data }, origin, {
    values: { ...WALLET_VALUES, age_over_18: true, age_over_21: true },
    validUntil: new Date(Date.now() + 365 * 24 * 3600 * 1000),
  });
}

/** Reads a share page, answers its Annex C request and posts the response to the provider, as a browser would. */
export async function presentSyntheticCredential(shareUrl: string): Promise<void> {
  const origin = new URL(shareUrl).origin;
  const page = await fetch(shareUrl).catch(() => { throw new Error(`Cannot reach ${origin}. Is "pnpm demo:provider" running?`); });
  if (page.status !== 200) throw new Error(`The share page answered HTTP ${page.status}. The link may have expired or already been used.`);
  const marker = (await page.text()).match(/<script id="wallet-request"[^>]*>([\s\S]*?)<\/script>/);
  if (!marker) throw new Error("The share page has no wallet request.");
  const requests = JSON.parse(marker[1]!) as WalletRequest[];
  const request = requests.find(entry => entry.protocol === "org-iso-mdoc");
  if (!request) throw new Error(`The synthetic wallet answers org-iso-mdoc requests only; this page offers ${requests.map(entry => entry.protocol).join(", ")}.`);
  const response = await fetch(`${shareUrl}/response`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(await answerWalletRequest(request, origin)),
  });
  if (response.status !== 200) throw new Error(`The provider rejected the synthetic credential (HTTP ${response.status}). Start it with --profile synthetic.`);
}
