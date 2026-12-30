import assert from "node:assert/strict";

// Scan all of the decoded OTLP tree, including keys, not just known attribute types.
// Report structural locations only; a key may itself contain a passenger value.
export function hits(node: unknown, canaries: string[], path = ""): string[] {
  if (typeof node === "string") return canaries.some(value => node.includes(value)) ? [path] : [];
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => [
    ...hits(key, canaries, `${path}.key`),
    ...hits(value, canaries, `${path}.${key}`),
  ]);
}

type Attribute = { key: string; value: { stringValue?: string; intValue?: string; boolValue?: boolean } };
type Span = {
  name: string; spanId: string; traceId: string; parentSpanId?: string;
  attributes?: Attribute[]; events?: { name: string; attributes?: Attribute[] }[];
};
type Resource = { resource: { attributes: Attribute[] }; scopeSpans: { spans: Span[] }[] };
export type Batch = { resourceSpans: Resource[] };
const attribute = (item: { attributes?: Attribute[] }, key: string) => item.attributes?.find(a => a.key === key)?.value;
const status = (span: Span) => Number(attribute(span, "http.response.status_code")?.intValue);
const result = (span: Span) => JSON.parse(attribute(span, "booking.response")?.stringValue ?? "{}");

export function check(batches: Batch[], canaries: string[], expected: string[], locators: string[]) {
  const agent: Span[] = [], provider: Span[] = [], control: Span[] = [];
  const planted: string[] = [];
  for (const { resourceSpans, ...envelope } of batches) {
    assert.equal(hits(envelope, canaries).length, 0, "Identity in trace envelope");
    for (const resource of resourceSpans) {
      const service = attribute(resource.resource, "service.name")?.stringValue;
      const spans = resource.scopeSpans.flatMap(s => s.spans);
      const paths = hits(resource, canaries);
      if (service === "control") {
        planted.push(...paths);
        control.push(...spans);
      } else {
        assert.ok(service === "agent" || service === "provider", "Unexpected trace source");
        assert.equal(paths.length, 0, `Identity found in ${service} telemetry`);
        (service === "agent" ? agent : provider).push(...spans);
      }
    }
  }
  assert.equal(control.length, 1, "Missing or duplicate control span");
  for (const path of [".resource.attributes", ".spans.0.attributes", ".events.0.", ".links.", ".status.message", ".events.1."]) {
    assert.ok(planted.some(p => p.includes(path)), `Detector missed control at ${path}`);
  }
  assert.equal(planted.filter(p => p.includes(".events.1.")).length, 2, "Expected exception message and stack");
  assert.deepEqual([...agent, ...provider, ...control].map(s => s.spanId).sort(), expected.sort(), "Incomplete trace export");

  for (const side of [agent, provider]) {
    assert.equal(side.filter(s => status(s) === 400 && result(s).error === "invalid_request").length, 2);
    assert.equal(side.filter(s => status(s) === 202 && result(s).state === "outcome_unknown").length, 1);
    const confirmations = side.filter(s => s.name.endsWith("/complete") && status(s) === 200 && result(s).state === "completed");
    assert.deepEqual(confirmations.map(s => result(s).locator).sort(), locators.slice().sort());
  }
  for (const client of agent.filter(s => status(s))) {
    assert.ok(provider.some(s => s.traceId === client.traceId && s.parentSpanId === client.spanId && status(s) === status(client)),
      "Missing linked provider HTTP span");
  }
  const events = provider.flatMap(s => s.events ?? []);
  assert.ok(events.some(e => e.name === "request_rejected" && attribute(e, "reason")?.stringValue === "value_format:person.given_name"));
  assert.ok(provider.some(s => status(s) === 400 && result(s).error === "invalid_response"));
  assert.equal(events.filter(e => e.name === "booking_completed").length, 2);
  const writes = provider.filter(s => s.name === "reservation.write");
  assert.equal(writes.length, 2);
  assert.ok(writes.some(s => s.events?.some(e => e.name === "exception" && attribute(e, "exception.stacktrace")?.stringValue)));
  assert.ok(provider.some(s => s.name === "reservation.lookup" && attribute(s, "reservation.found")?.boolValue));
  console.log(`Checked ${agent.length} agent and ${provider.length} provider spans: no identity values. Detected all ${planted.length} control leaks.`);
}
