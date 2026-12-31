import assert from "node:assert/strict";
import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";

const port = process.env.COLLECTOR_PORT;
assert.match(port ?? "", /^\d+$/);
const exporter = new OTLPTraceExporter({ url: `http://127.0.0.1:${port}/v1/traces` });
const ended: string[] = [];
const provider = new TracerProvider({
  resource: resourceFromAttributes({
    "service.name": process.env.TRACE_SERVICE!,
    ...(process.env.TRACE_SERVICE === "control" ? { "test.leak": process.env.CONTROL_VALUE! } : {}),
  }),
  spanProcessors: [
    new BatchSpanProcessor({ exporter }),
    // Compare with the file, not just export acknowledgements: even one lost batch matters.
    {
      onStart() {}, onEnd(span) { ended.push(span.spanContext().spanId); },
      async forceFlush() {}, async shutdown() {},
    },
  ],
});
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
propagation.setGlobalPropagator(new W3CTraceContextPropagator());
trace.setGlobalTracerProvider(provider);
export const tracer = trace.getTracer("no-identity-demo");

export async function flush() {
  await provider.forceFlush();
  await provider.shutdown();
  console.log(`Ended spans: ${JSON.stringify(ended)}`);
}

// Capture selected JSON results, never bearer URLs, proofs, continuations or wallet payloads.
async function http(request: Request, kind: SpanKind, send: () => Promise<Response>) {
  const route = new URL(request.url).pathname.replace(/\/(share|transactions)\/[^/]+/, "/$1/:id");
  return tracer.startActiveSpan(`${request.method} ${route}`, { kind }, async span => {
    try {
      span.setAttributes({ "http.request.method": request.method, "http.route": route });
      if (kind === SpanKind.CLIENT) {
        const headers: Record<string, string> = {};
        propagation.inject(context.active(), headers);
        for (const [key, value] of Object.entries(headers)) request.headers.set(key, value);
      }
      const response = await send();
      span.setAttribute("http.response.status_code", response.status);
      if (response.headers.get("content-type")?.includes("application/json")) {
        const { state, error, identity_check, locator } = await response.clone().json();
        span.setAttribute("booking.response", JSON.stringify({ state, error, identity_check, locator }));
      }
      if (!response.ok) span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${response.status}` });
      return response;
    } finally { span.end(); }
  });
}

const send = globalThis.fetch;
export const tracedFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  return http(request, SpanKind.CLIENT, () => send(request));
};

export function tracedHandler(handle: (request: Request) => Response | Promise<Response>) {
  return (request: Request) => {
    const parent = propagation.extract(context.active(), Object.fromEntries(request.headers));
    return context.with(parent, () => http(request, SpanKind.SERVER, async () => handle(request)));
  };
}
