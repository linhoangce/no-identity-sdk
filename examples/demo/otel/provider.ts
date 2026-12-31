import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { createDemoProvider, providerOptions } from "../src/provider-setup.ts";
import { flush, tracedHandler, tracer } from "./trace.ts";

const { values } = parseArgs({ options: providerOptions });
let writes = 0, lookups = 0;
const { app, port } = await createDemoProvider(values, {
  log: console.log,
  onEvent({ event, code, reason }) {
    trace.getActiveSpan()?.addEvent(event, { code, reason });
  },
  wrapSink: sink => ({
    async reserve(reservation) {
      return tracer.startActiveSpan("reservation.write", async span => {
        try {
          const fields = Object.values(reservation.passenger).sort();
          const digest = createHash("sha256").update(JSON.stringify(fields)).digest("hex");
          assert.ok(digest === process.env.EXPECTED_DIGEST, "Unexpected synthetic disclosure");
          await sink.reserve(reservation);
          // Lose the second acknowledgement AFTER the write. The raw backend exception
          // contains passenger data and must not be copied to the exception event.
          if (++writes === 2) throw new Error(`Lost acknowledgement for ${fields.join(" ")}`);
        } catch (error) {
          span.recordException(new Error("Reservation outcome unknown"));
          span.setStatus({ code: SpanStatusCode.ERROR, message: "Unknown outcome" });
          throw error;
        } finally { span.end(); }
      });
    },
    async lookup(key) {
      return tracer.startActiveSpan("reservation.lookup", async span => {
        try {
          lookups++;
          const found = await sink.lookup(key);
          span.setAttribute("reservation.found", found);
          return found;
        } finally { span.end(); }
      });
    },
  }),
});
const server = serve({ fetch: tracedHandler(app.fetch), hostname: "localhost", port });
await once(server, "listening");
console.log("Provider ready");
await once(process.stdin, "data");
server.close();
await once(server, "close");
await flush();
assert.equal(writes, 2);
assert.equal(lookups, 1);
