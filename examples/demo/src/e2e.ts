// Runs the demo end to end as separate processes over real HTTP: init, provider, agent and
// synthetic wallet, then the web demo with this test in the place of the browser. Fails unless
// each flow completes one booking with one reservation and nothing the agent received or showed,
// including every response body, contains an identity value.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WALLET_VALUES } from "./shared.ts";

const demoDir = fileURLToPath(new URL("..", import.meta.url));
const state = mkdtempSync(join(tmpdir(), "no-identity-demo-"));
const children: ChildProcess[] = [];

function start(script: string, args: string[] = []) {
  const child = spawn(process.execPath, ["--import", "tsx", join(demoDir, "src", `${script}.ts`), ...args], {
    cwd: demoDir, env: { ...process.env, NO_IDENTITY_DEMO_DIR: state }, stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const process_ = { child, output: "", exit: new Promise<number | null>(resolve => child.on("close", resolve)) };
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", chunk => { process_.output += chunk; });
  return process_;
}
type Started = ReturnType<typeof start>;

async function finished(name: string, started: Started): Promise<string> {
  const code = await started.exit;
  assert.equal(code, 0, `${name} exited with ${code}:\n${started.output}`);
  return started.output;
}

async function seen(name: string, started: Started, pattern: RegExp, seconds = 60): Promise<RegExpMatchArray> {
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 100))) {
    const match = started.output.match(pattern);
    if (match) return match;
    if (started.child.exitCode !== null) break;
  }
  throw new Error(`${name} did not print ${pattern} within ${seconds} seconds:\n${started.output}`);
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "localhost", () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

try {
  await finished("init", start("init"));
  const origin = `http://localhost:${await freePort()}`;
  const provider = start("provider", ["--origin", origin]);
  await seen("provider", provider, /Provider listening on /);

  const agent = start("agent", ["--origin", origin, "--yes", "--verbose", "--interval", "0.5", "--timeout", "60"]);
  const [, shareUrl] = await seen("agent", agent, /^Share URL: (\S+)$/m);
  await finished("wallet", start("wallet", [shareUrl!]));
  const agentOutput = await finished("agent", agent);

  assert.match(agentOutput, /^Booking completed\. Locator: [A-Z0-9]{4,12}$/m);
  await seen("provider", provider, /^Reservation recorded /m, 10);
  assert.equal(provider.output.match(/^Reservation recorded /gm)?.length, 1, provider.output);
  assert.ok(provider.output.includes(`person.given_name (${WALLET_VALUES.given_name!.length} characters)`), provider.output);
  assert.ok(provider.output.includes(`document.driving_licence_number (${WALLET_VALUES.document_number!.length} characters)`), provider.output);
  const disclosed = ["given_name", "family_name", "birth_date", "document_number"];
  for (const field of disclosed) {
    const value = WALLET_VALUES[field]!;
    assert.ok(!agentOutput.includes(value), `the agent's output contains the identity value "${value}"`);
    assert.ok(!provider.output.includes(value), `the provider printed the identity value "${value}" without --show-values`);
  }

  // The web demo: the test does what the page does, in the same order.
  const webOrigin = `http://localhost:${await freePort()}`;
  const web = start("web", ["--origin", webOrigin, "--interval", "0.3"]);
  const [, link] = await seen("web", web, /^Playground: (\S+)$/m);
  const busyPort = new URL(webOrigin).port;
  const duplicate = start("web", ["--port", busyPort]);
  await seen("second web demo", duplicate, /is already in use/);
  assert.equal(await duplicate.exit, 1);
  assert.ok(duplicate.output.includes(`Port ${busyPort} is already in use`));
  assert.match(duplicate.output, /pnpm demo:web --port (\d+) --origin http:\/\/localhost:\1"/);
  assert.doesNotMatch(duplicate.output, /EADDRINUSE|\n\s+at /);
  const token = new URL(link!).hash.slice("#token=".length);
  const agentFacing: string[] = [], trace: { seq: number; from: string; to: string; carries: string }[] = [];
  async function api(path: string, body?: unknown): Promise<any> {
    const response = await fetch(`${webOrigin}/playground/api/${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `${path} answered HTTP ${response.status}: ${text}`);
    // The wallet routes are the wallet's own screen and its encrypted response; everything else is what the agent side shows.
    if (!path.startsWith("wallet/")) agentFacing.push(text);
    return JSON.parse(text);
  }
  async function reached<T>(what: string, find: (view: any) => T | undefined, seconds = 30): Promise<{ view: any; found: T }> {
    for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 100))) {
      const view = await api(`state?after=${trace.at(-1)?.seq ?? 0}`);
      trace.push(...view.trace);
      const found = find(view);
      if (found) return { view, found };
    }
    throw new Error(`the web demo did not reach ${what} within ${seconds} seconds:
${web.output}`);
  }
  const message = (kind: string) => (view: any) => view.agent.messages.find((entry: any) => entry.kind === kind);

  assert.equal((await fetch(`${webOrigin}/`)).status, 200);
  assert.equal((await fetch(`${webOrigin}/playground/api/state`)).status, 401);
  await api("chat", { text: "Book me a flight to San Francisco" });
  await reached("a pending offer", view => message("offer")(view)?.decision === "pending" || undefined);
  await api("decision", { decision: "approve" });
  const { share } = (await reached("a share link", message("share"))).found;

  const sharePage = await fetch(share.url);
  assert.equal(sharePage.status, 200);
  const requests = JSON.parse((await sharePage.text()).match(/<script id="wallet-request"[^>]*>([\s\S]*?)<\/script>/)![1]!);
  const review = await api("wallet/request", { requests });
  assert.deepEqual(review.elements.map((entry: { element: string }) => entry.element), disclosed);
  const submission = await api("wallet/consent", { requestId: review.requestId, decision: "approve" });
  const accepted = await fetch(`${share.url}/response`, { method: "POST", headers: { "Content-Type": "application/json", Origin: webOrigin }, body: JSON.stringify(submission) });
  assert.equal(accepted.status, 200, await accepted.text());

  const booked = await reached("a booked message", message("booked"));
  assert.match(booked.found.locator, /^[A-Z0-9]{4,12}$/);
  assert.equal(booked.view.provider.reservations.length, 1);
  assert.equal(booked.view.provider.reservations[0].fields.find((field: { id: string }) => field.id === "person.given_name")?.length, [...WALLET_VALUES.given_name!].length);
  assert.equal(booked.view.provider.reservations[0].fields.find((field: { id: string }) => field.id === "document.driving_licence_number")?.length, WALLET_VALUES.document_number!.length);
  assert.equal(booked.view.check.identityValuesFound, 0);
  assert.ok(booked.view.check.agentResponses > 0);
  assert.ok(trace.some(event => event.from === "wallet" && event.to === "provider" && event.carries === "identity"), "the trace has no identity event from the wallet to the provider");
  assert.ok(!trace.some(event => event.carries === "identity" && (event.from === "agent" || event.to === "agent")), "the trace has an identity event on the agent lane");
  for (const field of disclosed) {
    const value = WALLET_VALUES[field]!;
    assert.ok(!agentFacing.some(body => body.includes(value)), `a web demo response contains the identity value "${value}"`);
    assert.ok(!web.output.includes(value), `the web demo printed the identity value "${value}" without --show-values`);
  }
  console.log("Demo end-to-end run: one booking completed over HTTP with the commands and one in the web demo, one reservation each, no identity values in the agent's output or in the web demo's agent responses.");
} finally {
  for (const child of children) child.kill();
  rmSync(state, { recursive: true, force: true });
}
