// The synthetic wallet is the fixture the booking-provider tests use. It is not Apple Wallet
// or Google Wallet output; it answers Annex C requests with credentials from a synthetic issuer.

import "reflect-metadata";
import { X509Certificate } from "@peculiar/x509";
import { crypto, testCa } from "../../../packages/booking-provider/test/wallet.ts";
import { derBlocks, pem, readState, writeState } from "./shared.ts";

export { certificate, crypto, fixtureWallet, testCa } from "../../../packages/booking-provider/test/wallet.ts";

type SyntheticCa = Awaited<ReturnType<typeof testCa>>;
const EC_P256 = { name: "ECDSA", namedCurve: "P-256" };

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
