// Records the web demo for the documentation site: runs it with the synthetic wallet, does what
// the page does, and keeps every state change and request after each step so the page can replay
// them without a server. --check compares a fresh run with the committed recording instead.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { check: { type: "boolean", default: false }, help: { type: "boolean", default: false } } });
if (values.help) {
  console.log(`Usage: pnpm demo:record [--check]

Runs the web demo once per branch (booking, declined offer, cancelled wallet) and writes
examples/demo/web/recording.json, which the documentation site replays.
--check fails if a fresh run no longer matches the committed recording.`);
  process.exit(0);
}

// A reserved example domain: the provider signs for it, the web demo serves it on a local port.
const ORIGIN = "https://pacific-air.example";
const CHAT = "Book me a flight to San Francisco";
const output = fileURLToPath(new URL("../web/recording.json", import.meta.url));
const demoDir = fileURLToPath(new URL("..", import.meta.url));
const state = mkdtempSync(join(tmpdir(), "no-identity-record-"));
const children: ChildProcess[] = [];
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function start(script: string, args: string[] = []) {
  const child = spawn(process.execPath, ["--import", "tsx", join(demoDir, "src", `${script}.ts`), ...args], {
    cwd: demoDir, env: { ...process.env, NO_IDENTITY_DEMO_DIR: state }, stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const started = { child, output: "", exit: new Promise<number | null>(resolve => child.on("close", resolve)) };
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", chunk => { started.output += chunk; });
  return started;
}
const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "localhost", () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

interface Event { from: string; to: string; carries: string; label: string; collapse?: string; detail?: unknown }
interface Frame { t: number; agent?: any; check?: unknown; reservations?: unknown; events?: Event[] }
type Segment = Frame[];
const latest = (frames: Segment) => [...frames].reverse().find(frame => frame.agent)!.agent;

async function record() {
  const init = start("init");
  assert.equal(await init.exit, 0, init.output);
  const port = await freePort(), base = `http://localhost:${port}`;
  const web = start("web", ["--origin", ORIGIN, "--port", String(port), "--interval", "1"]);
  let token = "";
  for (const deadline = Date.now() + 60_000; !token; await sleep(100)) {
    token = /^Playground: \S+#token=(\S+)$/m.exec(web.output)?.[1] ?? "";
    if (Date.now() > deadline || web.child.exitCode !== null) throw new Error(`the web demo did not start:\n${web.output}`);
  }
  const local = (url: string) => url.replace(ORIGIN, base);
  async function api(path: string, body?: unknown): Promise<any> {
    const response = await fetch(`${base}/playground/api/${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200, `${path} answered HTTP ${response.status}`);
    return response.json();
  }

  let after = 0, ids = new Map<number, number>(), last = { agent: "", check: "", reservations: "" };
  // Message numbers and the session restart in every branch, so the branches fit the same page.
  const normalize = (agent: any) => ({
    ...agent, session: 1,
    messages: agent.messages.map((message: any) => {
      if (!ids.has(message.id)) ids.set(message.id, ids.size + 1);
      return { ...message, id: ids.get(message.id) };
    }),
  });
  async function session() {
    await api("reset", {});
    ids = new Map();
    last = { agent: "", check: "", reservations: "" };
    const view = await api(`state?after=${after}`);
    after = view.trace.at(-1)?.seq ?? after;
    last.agent = JSON.stringify(normalize(view.agent));
    return { config: view.config, initial: JSON.parse(last.agent) };
  }
  async function segment<T>(action: () => Promise<T>, done: (view: any, events: Event[]) => unknown, settle: number): Promise<{ frames: Segment; result: T }> {
    const startedAt = Date.now(), frames: Segment = [], events: Event[] = [];
    const result = await action();
    let doneAt = 0;
    for (;; await sleep(100)) {
      if (Date.now() - startedAt > 30_000) throw new Error(`a recording step did not finish:\n${web.output}`);
      const view = await api(`state?after=${after}`);
      const frame: Frame = { t: Date.now() - startedAt };
      const changes = { agent: JSON.stringify(normalize(view.agent)), check: JSON.stringify(view.check), reservations: JSON.stringify(view.provider.reservations) };
      for (const key of ["agent", "check", "reservations"] as const) {
        if (changes[key] !== last[key]) frame[key] = JSON.parse(changes[key]);
      }
      last = changes;
      if (view.trace.length) {
        frame.events = view.trace.map(({ seq, at, ...event }: Event & { seq: number; at: number }) => event);
        events.push(...frame.events!);
        after = view.trace.at(-1).seq;
      }
      if (Object.keys(frame).length > 1) frames.push(frame);
      if (!doneAt && done(view, events)) doneAt = Date.now();
      if (doneAt && Date.now() - doneAt >= settle) return { frames, result };
    }
  }
  const message = (view: any, kind: string) => view.agent.messages.find((entry: any) => entry.kind === kind);
  const pending = (view: any) => view.agent.messages.some((entry: any) => entry.decision === "pending");
  const saw = (from: string, to: string) => (_: unknown, events: Event[]) => events.some(event => event.from === from && event.to === to);
  const chat = () => segment(() => api("chat", { text: CHAT }), pending, 400);
  const approve = () => segment(() => api("decision", { decision: "approve" }), view => message(view, "share"), 1200);
  const open = (url: string) => segment(async () => (await fetch(local(url))).text(), saw("you", "provider"), 300);
  const walletRequest = (html: string) => {
    const requests = JSON.parse(/<script id="wallet-request"[^>]*>([^<]*)<\/script>/.exec(html)![1]!);
    return segment(() => api("wallet/request", { requests }), saw("provider", "wallet"), 200);
  };

  // The booking.
  const { config, initial } = await session();
  const booking = { chat: await chat(), approve: await approve() };
  const shareUrl: string = latest(booking.approve.frames).messages.find((entry: any) => entry.kind === "share").share.url;
  const opened = await open(shareUrl);
  const requested = await walletRequest(opened.result);
  const consented = await segment(() => api("wallet/consent", { requestId: requested.result.requestId, decision: "approve" }), saw("you", "wallet"), 200);
  const responded = await segment(async () => {
    const response = await fetch(`${local(shareUrl)}/response`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify(consented.result) });
    assert.equal(response.status, 200);
    return response.text();
  }, view => message(view, "booked"), 800);

  // The traveler declines the offer.
  await session();
  await chat();
  const declined = await segment(() => api("decision", { decision: "decline" }), view => view.agent.messages.at(-1)?.kind === "text" && view.agent.messages.some((entry: any) => entry.decision === "declined"), 300);

  // The traveler cancels in the wallet. Only the requests are kept: the agent's state does not change.
  await session();
  await chat();
  const cancelUrl: string = latest((await approve()).frames).messages.find((entry: any) => entry.kind === "share").share.url;
  const cancelRequest = await walletRequest((await open(cancelUrl)).result);
  const cancelled = await segment(() => api("wallet/consent", { requestId: cancelRequest.result.requestId, decision: "decline" }), saw("you", "wallet"), 200);

  const { requestId, ...review } = requested.result;
  return {
    note: "Recorded from pnpm demo:web with the synthetic wallet by pnpm demo:record. Synthetic data only.",
    recorded: new Date().toISOString().slice(0, 10),
    chat: CHAT, config, initial,
    share: { url: shareUrl, page: opened.result, response: responded.result },
    review, credential: consented.result,
    segments: {
      chat: booking.chat.frames, approve: booking.approve.frames, open: opened.frames,
      walletRequest: requested.frames, walletApprove: consented.frames, respond: responded.frames,
      decline: declined.frames,
      walletCancel: cancelled.frames.filter(frame => frame.events).map(({ t, events }) => ({ t, events })),
    } satisfies Record<string, Segment>,
  };
}

// What has to stay the same between runs: the agent's messages and the request labels, without
// dates, codes, sizes or the number of status checks, which differ from run to run.
function shape(recording: Awaited<ReturnType<typeof record>>) {
  const mask = (text: string) => text.replace(/\b[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}\b/g, "<date>").replace(/\b[A-F0-9]{6,}\b/g, "<code>").replace(/\d+/g, "#");
  return Object.fromEntries(Object.entries(recording.segments).map(([name, frames]) => {
    const agent = [...(frames as Frame[])].reverse().find(frame => frame.agent)?.agent;
    return [name, {
      messages: agent?.messages.map((entry: any) => `${entry.from} ${entry.kind}: ${mask(entry.text)}`),
      requests: [...new Set((frames as Frame[]).flatMap(frame => frame.events ?? []).filter(event => !event.collapse).map(event => `${event.from}>${event.to} ${mask(event.label)}`))],
    }];
  }));
}

try {
  const recording = await record();
  if (values.check) {
    assert.deepEqual(shape(recording), shape(JSON.parse(readFileSync(output, "utf8"))), "The committed recording no longer matches the web demo. Run pnpm demo:record and commit examples/demo/web/recording.json.");
    console.log("The committed recording matches a fresh run of the web demo.");
  } else {
    writeFileSync(output, `${JSON.stringify(recording)}\n`);
    console.log(`Recording written to ${output}.`);
  }
} finally {
  for (const child of children) child.kill();
  rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
