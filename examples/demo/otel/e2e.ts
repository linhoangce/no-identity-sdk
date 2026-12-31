import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { check, hits, type Batch } from "./check.ts";

if (!existsSync(new URL("node_modules/@opentelemetry/sdk-trace", import.meta.url))) {
  throw new Error("Run pnpm --dir examples/demo/otel install --ignore-workspace --frozen-lockfile first.");
}
const name = () => "Test" + Array.from(randomBytes(12), n => String.fromCharCode(97 + n % 26)).join("");
const fixture = {
  given_name: name(), family_name: name(),
  birth_date: new Date(Date.UTC(randomInt(1940, 2004), randomInt(12), randomInt(1, 29))).toISOString().slice(0, 10),
  document_number: `SYN${randomBytes(8).toString("hex").toUpperCase()}`,
};
const canaries = Object.values(fixture);
const digest = createHash("sha256").update(JSON.stringify([...canaries].sort())).digest("hex");
const state = mkdtempSync(join(tmpdir(), "no-identity-otel-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(OTEL_|NODE_OPTIONS$|NODE_USE_ENV_PROXY$|(?:HTTPS?|ALL)_PROXY$|WALLET_FIXTURE$|CONTROL_VALUE$)/i.test(key)));
type Run = { child: ChildProcessWithoutNullStreams; output: string; exit: Promise<number | null> };
const children: Run[] = [];
const expected: string[] = [], locators: string[] = [];

function start(command: string, args: string[], extra: NodeJS.ProcessEnv, cwd = process.cwd()) {
  const child = spawn(command, args, { cwd, env: { ...env, NO_IDENTITY_DEMO_DIR: state, ...extra }, timeout: 120_000 });
  const run = { child, output: "", exit: new Promise<number | null>(resolve => child.once("close", resolve)) };
  child.on("error", error => { run.output += error.message; });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { run.output += chunk; });
  children.push(run);
  return run;
}
async function seen(run: Run, pattern: RegExp) {
  for (let i = 0; i < 600 && run.child.exitCode === null && run.child.pid; i++) {
    const match = run.output.match(pattern);
    if (match) return match;
    await sleep(100);
  }
  throw new Error(`Did not see ${pattern}. ${hits(run.output, canaries).length ? "Output suppressed: identity detected" : run.output.slice(-600)}`);
}
async function finished(run: Run, traced = false) {
  const code = await run.exit;
  assert.equal(hits(run.output, canaries).length, 0, "Identity in process output");
  assert.equal(code, 0, `Demo subprocess failed: ${run.output.slice(-600)}`);
  if (traced) {
    const match = run.output.match(/^Ended spans: (.+)$/m);
    assert.ok(match, "Trace process did not flush");
    expected.push(...JSON.parse(match[1]));
  }
  return run.output;
}
async function freePort(host: string) {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return String(port);
}

try {
  const port = await freePort("127.0.0.1");
  writeFileSync(join(state, "collector.yaml"), `
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:${port}
exporters:
  file:
    path: spans.jsonl
    flush_interval: 50ms
service:
  telemetry:
    metrics:
      level: none
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [file]
`);
  const collector = start(process.env.OTELCOL_BIN || "otelcol", ["--config=collector.yaml"], {}, state);
  await seen(collector, /Everything is ready/);
  const demo = (script: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) =>
    start(process.execPath, ["--import", "tsx", `${script}.ts`, ...args], { COLLECTOR_PORT: port, ...extra });
  await finished(demo("src/init"));
  const origin = `http://localhost:${await freePort("localhost")}`;
  const provider = demo("otel/provider", ["--origin", origin], { TRACE_SERVICE: "provider", EXPECTED_DIGEST: digest });
  await seen(provider, /Provider ready/);
  for (const retry of [false, true]) {
    const agent = demo("otel/agent", ["--origin", origin, "--yes", "--verbose", "--interval", "0.3", "--timeout", "60"], { TRACE_SERVICE: "agent" });
    const [, url] = await seen(agent, /^Share URL: (\S+)$/m);
    assert.equal(new URL(url).origin, origin);
    const wallet = (mode: string) => demo("otel/wallet", [url, mode], { WALLET_FIXTURE: JSON.stringify(fixture) });
    if (retry) await finished(wallet("invalid"));
    await finished(wallet("valid"));
    const output = await finished(agent, true);
    const locator = output.match(/^Booking completed\. Locator: ([A-Z0-9]{4,12})$/m);
    assert.ok(locator, "Missing booking confirmation");
    locators.push(locator[1]);
  }
  provider.child.stdin.end("stop");
  const log = await finished(provider, true);
  assert.equal(log.match(/^Reservation recorded /gm)?.length, 2);
  await finished(demo("otel/control", [], { TRACE_SERVICE: "control", CONTROL_VALUE: fixture.document_number }), true);

  // The file exporter can buffer writes after the HTTP acknowledgement.
  const file = join(state, "spans.jsonl");
  let batches: Batch[] = [];
  for (let i = 0; i < 100; i++) {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (text.endsWith("\n")) {
      batches = text.trim().split("\n").map(line => JSON.parse(line));
      const count = batches.flatMap(b => b.resourceSpans).flatMap(r => r.scopeSpans).flatMap(s => s.spans).length;
      if (count >= expected.length) break;
    }
    await sleep(50);
  }
  assert.ok(batches.length, "Collector exported no telemetry");
  check(batches, canaries, expected, locators);
} finally {
  for (const { child } of children) if (child.exitCode === null && !child.signalCode) child.kill();
  await Promise.all(children.map(run => run.exit));
  rmSync(state, { recursive: true, maxRetries: 5, retryDelay: 200 });
}
