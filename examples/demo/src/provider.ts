// A booking provider on a real HTTP listener, for trying the flow with a browser and a wallet.
// It runs in the SDK's test environment: synthetic offer, in-memory state, no real bookings.

import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { PROVIDER_HELP, createDemoProvider, providerOptions } from "./provider-setup.ts";

const { values } = parseArgs({ options: providerOptions });
if (values.help) {
  console.log(`Usage: pnpm demo:provider [options]\n\n${PROVIDER_HELP}`);
  process.exit(0);
}

const { app, origin, port, profile, protocol, fields, docTypes, offer, showValues } = await createDemoProvider(values, { log: line => console.log(line) });

if (showValues) console.warn("--show-values prints disclosed identity values. Use test identities only.");
serve({ fetch: app.fetch, port, hostname: "localhost" }, () => {
  console.log(`Provider listening on ${origin} (local port ${port}, profile ${profile}, protocol ${protocol}).`);
  console.log(`Offer "${offer.offer.title}" requires ${fields.join(", ")} from ${docTypes.join(" or ")}.`);
});
