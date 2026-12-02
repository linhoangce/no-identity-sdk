// The synthetic wallet over real HTTP: reads the provider's share page, answers its Annex C
// request with a synthetic credential and posts the response to the provider, as a browser would.

import { parseArgs } from "node:util";
import { WALLET_VALUES, fail } from "./shared.ts";
import { fixtureWallet, loadCa } from "./synthetic-wallet.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { help: { type: "boolean", default: false } } });
if (values.help || positionals.length !== 1) {
  console.log(`Usage: pnpm demo:wallet <share-url>

Answers the wallet request on a share page with a synthetic credential. It only works against
"pnpm demo:provider --profile synthetic", which trusts the synthetic issuer from "pnpm demo:init".`);
  process.exit(values.help ? 0 : 1);
}

const shareUrl = positionals[0]!;
const origin = new URL(shareUrl).origin;
const page = await fetch(shareUrl).catch(() => fail(`Cannot reach ${origin}. Is "pnpm demo:provider" running?`));
if (page.status !== 200) fail(`The share page answered HTTP ${page.status}. The link may have expired or already been used.`);
const marker = (await page.text()).match(/<script id="wallet-request"[^>]*>([\s\S]*?)<\/script>/);
if (!marker) fail("The share page has no wallet request.");
const requests = JSON.parse(marker[1]!) as { protocol: string; data: { deviceRequest: string; encryptionInfo: string } }[];
const request = requests.find(entry => entry.protocol === "org-iso-mdoc");
if (!request) fail(`The synthetic wallet answers org-iso-mdoc requests only; this page offers ${requests.map(entry => entry.protocol).join(", ")}.`);

const wallet = await fixtureWallet(await loadCa("reader-ca"), await loadCa("issuer-ca"));
const submission = await wallet({ protocol: "org-iso-mdoc", data: request.data }, origin, {
  values: WALLET_VALUES, validUntil: new Date(Date.now() + 365 * 24 * 3600 * 1000),
});
const response = await fetch(`${shareUrl}/response`, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(submission),
});
if (response.status !== 200) fail(`The provider rejected the synthetic credential (HTTP ${response.status}). Start it with --profile synthetic.`);
console.log("Synthetic wallet: the provider accepted the identity. The agent can now complete the booking.");
