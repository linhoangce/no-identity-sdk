// Writes the synthetic keys and certificates the demo commands share.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { exportPrivateJwk, generateSigningKey } from "@no-identity/protocol";
import { MULTIPAZ_TESTAPP_IACA, SERVICE_NAME, derBlocks, fail, pem, stateDir, statePath, writeState } from "./shared.ts";
import { crypto, readerCertificate, saveCa, testCa } from "./synthetic-wallet.ts";

const { values } = parseArgs({ options: { force: { type: "boolean", default: false }, help: { type: "boolean", default: false } } });
if (values.help) {
  console.log(`Usage: pnpm demo:init [--force]

Writes synthetic test material to ${stateDir}:
  provider-key.json, provider-key.public.json   offer-signing key of the demo provider
  agent-key.json, agent-key.public.json         signing key of the demo agent
  reader-key.pem, reader-chain.pem              synthetic reader certificate that signs wallet requests
  reader-ca.pem, reader-ca-key.pem              synthetic authority that issued the reader certificate
  issuer-ca.pem, issuer-ca-key.pem              synthetic credential issuer the provider trusts
  ${MULTIPAZ_TESTAPP_IACA.file}                     public test issuer certificate of the Multipaz Test App,
                                                written on every run

--force replaces existing material. Set NO_IDENTITY_DEMO_DIR to use another directory.`);
  process.exit(0);
}
if (createHash("sha256").update(derBlocks(Buffer.from(MULTIPAZ_TESTAPP_IACA.pem), "CERTIFICATE")[0]!).digest("hex") !== MULTIPAZ_TESTAPP_IACA.sha256) fail(`The embedded Multipaz certificate does not match its fingerprint. Restore it from ${MULTIPAZ_TESTAPP_IACA.source}`);
writeState(MULTIPAZ_TESTAPP_IACA.file, MULTIPAZ_TESTAPP_IACA.pem);
console.log(`Multipaz Test App issuer certificate written to ${statePath(MULTIPAZ_TESTAPP_IACA.file)} (SHA-256 ${MULTIPAZ_TESTAPP_IACA.sha256}).`);
if (existsSync(statePath("provider-key.json")) && !values.force) {
  console.log(`Demo material already exists in ${stateDir}. Use --force to replace it.`);
  process.exit(0);
}

for (const name of ["provider-key", "agent-key"]) {
  const key = await generateSigningKey();
  writeState(`${name}.json`, `${JSON.stringify(await exportPrivateJwk(key), null, 2)}\n`);
  writeState(`${name}.public.json`, `${JSON.stringify(key.publicJwk, null, 2)}\n`);
}
const readerCa = await testCa(), issuerCa = await testCa();
const reader = await readerCertificate(readerCa, SERVICE_NAME);
await saveCa("reader-ca", readerCa);
await saveCa("issuer-ca", issuerCa);
writeState("reader-key.pem", pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", reader.keys.privateKey)));
writeState("reader-chain.pem", pem("CERTIFICATE", reader.cert.rawData));
console.log(`Synthetic demo material written to ${stateDir}. It is for local testing only.`);
