// A personal agent on the command line: shows the provider's offer, asks for approval,
// creates the transaction, prints the share link and waits for the booking to complete.

import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { AdjustableClock, AgentClient, AgentClientError, DEFAULT_FIELD_REGISTRY, describeOffer, shareButton } from "@no-identity/agent";
import { DEFAULT_ORIGIN, fail, loadSigningKey, parseOrigin, readJson } from "./shared.ts";

const { values } = parseArgs({
  options: {
    origin: { type: "string", default: DEFAULT_ORIGIN },
    yes: { type: "boolean", default: false },
    "passenger-ref": { type: "string", default: "demo-passenger" },
    timeout: { type: "string", default: "300" },
    interval: { type: "string", default: "2" },
    verbose: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  console.log(`Usage: pnpm demo:agent [options]

  --origin <url>          Origin of the provider. Default ${DEFAULT_ORIGIN}.
  --yes                   Approve the offer without asking. For automation only.
  --passenger-ref <text>  Opaque passenger reference sent with the booking. Default demo-passenger.
  --timeout <seconds>     How long to wait for the wallet step. Default 300, the lifetime of the approval.
  --interval <seconds>    Time between status checks. Default 2.
  --verbose               Print every response body the agent receives.`);
  process.exit(0);
}

const origin = parseOrigin(values.origin).origin;
const timeout = Number(values.timeout), interval = Number(values.interval);
if (!(timeout > 0) || !(interval > 0)) fail("--timeout and --interval must be positive numbers of seconds.");

const agent = new AgentClient({
  serviceId: origin, serviceKeys: [readJson("provider-key.public.json")], registry: DEFAULT_FIELD_REGISTRY,
  agentKey: await loadSigningKey("agent-key.json"), clock: new AdjustableClock(),
  fetchImpl: async (input, init) => {
    const response = await fetch(input, init);
    if (values.verbose) console.log(`[response ${response.status}] ${await response.clone().text()}`);
    return response;
  },
});

try {
  const { offers, rejected } = await agent.listOffers();
  for (const { offer_id, code } of rejected) console.log(`Ignored offer ${offer_id}: ${code}`);
  const offer = offers[0] ?? fail("The provider has no offer this agent can verify.");
  console.log(describeOffer(offer.view));

  if (!values.yes) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question("Approve this booking? [y/N] ");
    prompt.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log("Not approved. Nothing was booked.");
      process.exit(0);
    }
  }

  const created = await agent.authorizeAndCreate(offer, { passengerRef: values["passenger-ref"] });
  const share = shareButton(created) ?? fail("The provider returned no share link.");
  console.log(`Transaction: ${created.txn_id}`);
  console.log(`Share URL: ${share.url}`);
  console.log('Open the share URL in a browser with a wallet, or run "pnpm demo:wallet <share-url>" for the synthetic wallet.');

  let state = created.state as string;
  for (const deadline = Date.now() + timeout * 1000; Date.now() < deadline; await sleep(interval * 1000)) {
    const step = await agent.advance(created.txn_id);
    if (step.state !== state) console.log(`State: ${state = step.state}`);
    if (step.state === "completed") {
      console.log(`Booking completed. Locator: ${step.locator}`);
      process.exit(0);
    }
    if (["authorization_required", "expired", "declined", "cancelled", "failed"].includes(step.state)) fail(`Stopped in state ${step.state}. Nothing was booked; fetch the current offer and ask for approval again.`);
  }
  fail(`No completion within ${timeout} seconds. Nothing was booked.`);
} catch (error) {
  if (!(error instanceof AgentClientError)) throw error;
  fail(error.code === "network_error" ? `Cannot reach the provider at ${origin}. Is "pnpm demo:provider" running?` : `The provider answered with ${error.code}${error.status ? ` (HTTP ${error.status})` : ""}.`);
}
