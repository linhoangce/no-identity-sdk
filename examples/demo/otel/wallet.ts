import assert from "node:assert/strict";
import { WALLET_VALUES } from "../src/shared.ts";
import { presentSyntheticCredential } from "../src/synthetic-wallet.ts";

// The wallet is a separate process. Neither these inputs nor the negative fixture
// are passed to the CLI or the tracing SDK.
const url = process.argv[2];
Object.assign(WALLET_VALUES, JSON.parse(process.env.WALLET_FIXTURE!));
if (process.argv[3] === "invalid") {
  WALLET_VALUES.given_name += "!";
  await assert.rejects(presentSyntheticCredential(url), /rejected the synthetic credential \(HTTP 400\)/);
} else {
  await presentSyntheticCredential(url);
}
