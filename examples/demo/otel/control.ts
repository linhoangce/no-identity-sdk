import { SpanStatusCode } from "@opentelemetry/api";
import { flush, tracer } from "./trace.ts";

// Export via the same SDK and collector, but never contaminate either application's spans.
const value = process.env.CONTROL_VALUE!;
const span = tracer.startSpan("deliberate leak");
span.setAttribute("test.payload", JSON.stringify({ passenger: value }));
span.addEvent("test.event", { value });
span.addLink({ context: span.spanContext(), attributes: { value } });
span.setStatus({ code: SpanStatusCode.ERROR, message: value });
span.recordException(new Error(`Test exception: ${value}`));
span.end();
await flush();
