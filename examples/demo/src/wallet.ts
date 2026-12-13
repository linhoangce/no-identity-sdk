// The synthetic wallet over real HTTP: reads the provider's share page, answers its Annex C
// request with a synthetic credential and posts the response to the provider, as a browser would.

import { parseArgs } from "node:util";
import { fail } from "./shared.ts";
import { presentSyntheticCredential } from "./synthetic-wallet.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { help: { type: "boolean", default: false } } });
if (values.help || positionals.length !== 1) {
  console.log(`Usage: pnpm demo:wallet <share-url>

Answers the wallet request on a share page with a synthetic credential. It only works against
"pnpm demo:provider --profile synthetic", which trusts the synthetic issuer from "pnpm demo:init".`);
  process.exit(values.help ? 0 : 1);
}

await presentSyntheticCredential(positionals[0]!).catch(error => fail(error.message));
console.log("Synthetic wallet: the provider accepted the identity. The agent can now complete the booking.");
