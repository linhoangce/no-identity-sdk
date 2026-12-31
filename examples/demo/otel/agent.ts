import assert from "node:assert/strict";
import { flush, tracedFetch, tracer } from "./trace.ts";

// Only this process runs the CLI with a traced fetch. Probe an actual provider rejection too.
const origin = process.argv[process.argv.indexOf("--origin") + 1];
const response = await tracedFetch(`${origin}/no-identity/v1/offers?unexpected=1`);
assert.equal(response.status, 400);
await response.text();
globalThis.fetch = tracedFetch;
await tracer.startActiveSpan("agent.booking", async span => {
  try { await import("../src/agent.ts"); }
  finally { span.end(); }
});
await flush();
