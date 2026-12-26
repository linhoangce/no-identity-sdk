// The web demo: the provider, a scripted agent and the synthetic wallet behind one local page
// that shows a phone screen next to every request between traveler, agent, provider and wallet.

import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { randomToken } from "@no-identity/protocol";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { PROVIDER_HELP, createDemoProvider, providerOptions } from "./provider-setup.ts";
import { WALLET_VALUES, fail } from "./shared.ts";
import { answerWalletRequest, describeWalletRequest, type WalletRequest } from "./synthetic-wallet.ts";
import { createTrace } from "./trace.ts";
import { createWebAgent } from "./web-agent.ts";

const { values } = parseArgs({
  options: {
    ...providerOptions,
    "passenger-ref": { type: "string", default: "demo-passenger" },
    interval: { type: "string", default: "1" },
    timeout: { type: "string", default: "300" },
  },
});
if (values.help) {
  console.log(`Usage: pnpm demo:web [options]

Serves the phone demo and the provider on one origin. Open the "Playground:" link it prints.

${PROVIDER_HELP}
  --passenger-ref <text>  Opaque passenger reference sent with the booking. Default demo-passenger.
  --interval <seconds>  Time between the agent's status checks. Default 1.
  --timeout <seconds>   How long the agent waits for the wallet step. Default 300, the lifetime of the approval.`);
  process.exit(0);
}
const interval = Number(values.interval), timeout = Number(values.timeout);
if (!(timeout > 0) || !(interval > 0)) fail("--timeout and --interval must be positive numbers of seconds.");

const trace = createTrace();
const reservations: { offer_id: string; fields: { id: string; length: number; value?: string }[] }[] = [];
const provider = await createDemoProvider(values, {
  log: line => console.log(line),
  onEvent: event => trace.record({
    from: "provider", to: "provider", carries: "public", label: [event.event, event.code, event.reason].filter(Boolean).join(" · "),
    detail: { body: event.event === "identity_accepted" ? `The provider verified the wallet response and holds the required fields for transaction ${event.txn_id}.` : JSON.stringify(event, null, 2) },
  }),
  onReservation: entry => {
    reservations.push(entry);
    trace.record({
      from: "provider", to: "provider", carries: "identity",
      label: `Reservation recorded: ${entry.fields.map(field => `${field.id} (${field.length} characters)`).join(", ")}`,
      detail: { body: JSON.stringify(entry, null, 2) },
    });
  },
});
const serviceName = provider.offer.offer.service.name;
const config = { origin: provider.origin, profile: provider.profile, protocol: provider.protocol, serviceName, offerDate: provider.offer.offer.terms.date, simulatedWallet: provider.profile === "synthetic", showValues: provider.showValues };
const agent = await createWebAgent({ origin: provider.origin, port: provider.port, serviceName, passengerRef: values["passenger-ref"], interval, timeout, trace });

const webDir = fileURLToPath(new URL("../web", import.meta.url));
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".json": "application/json; charset=utf-8",
};
async function page(ctx: Context, name: string) {
  const type = CONTENT_TYPES[extname(name)];
  // Plain path segments only, so a request cannot leave the web directory.
  const data = type && /^[\w-]+(\/[\w-]+)*\.\w+$/.test(name) ? await readFile(join(webDir, name)).catch(() => undefined) : undefined;
  return data ? ctx.body(Uint8Array.from(data), 200, { "Content-Type": type! }) : ctx.json({ error: "not_found" }, 404);
}
const input = async (ctx: Context): Promise<Record<string, unknown>> => {
  const value = await ctx.req.json().catch(() => undefined);
  return value && typeof value === "object" ? value : {};
};
const invalid = (ctx: Context) => ctx.json({ error: "invalid_request" }, 400);

// A tunnel origin makes this page public, and any website can otherwise call localhost.
const token = randomToken();
const digest = (value: string) => createHash("sha256").update(value).digest();
const walletRequests = new Map<string, WalletRequest>();
const isMdocRequest = (entry: any): entry is WalletRequest =>
  entry?.protocol === "org-iso-mdoc" && typeof entry.data?.deviceRequest === "string" && typeof entry.data.encryptionInfo === "string";

const app = new Hono();

// The provider's share routes are recorded on the way through; the wallet response is ciphertext and is not decoded here.
app.all("/no-identity/*", async ctx => {
  const request = ctx.req.raw, path = ctx.req.path;
  const share = /^\/no-identity\/v1\/share\/[^/]+(\/response)?$/.exec(path);
  if (!share || (request.method !== "GET" && request.method !== "POST")) return provider.app.fetch(request);
  if (request.method === "GET") {
    trace.record({ from: "you", to: "provider", carries: "public", label: "Open the share page", detail: { method: "GET", path } });
    const response = await provider.app.fetch(request);
    if (!response.ok) trace.record({ from: "provider", to: "you", carries: "public", label: `Share page unavailable (HTTP ${response.status})`, detail: { method: "GET", path, status: response.status } });
    return response;
  }
  const measurable = Number(request.headers.get("content-length")) <= 1024 * 1024;
  const sent = measurable ? Buffer.from(await request.clone().arrayBuffer()) : undefined;
  let protocol: unknown;
  try { protocol = JSON.parse(sent?.toString("utf8") ?? "").protocol; } catch { /* The provider rejects it. */ }
  trace.record({
    from: "wallet", to: "provider", carries: "identity",
    label: `Encrypted identity${sent ? `, ${sent.byteLength} bytes,` : ""} through the provider's own page`,
    detail: { method: "POST", path, ...(typeof protocol === "string" ? { protocol } : {}), ...(sent ? { bytes: sent.byteLength } : {}) },
  });
  const response = await provider.app.fetch(request);
  trace.record({
    from: "provider", to: "you", carries: "public", label: response.ok ? "Identity accepted" : `Identity not accepted (HTTP ${response.status})`,
    detail: { method: "POST", path, status: response.status, body: await response.clone().text() },
  });
  return response;
});

app.use("*", async (ctx, next) => {
  ctx.header("Cache-Control", "no-store");
  ctx.header("Referrer-Policy", "no-referrer");
  ctx.header("X-Content-Type-Options", "nosniff");
  ctx.header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  await next();
});
app.use("/playground/api/*", async (ctx, next) => {
  if (!timingSafeEqual(digest(ctx.req.header("Authorization") ?? ""), digest(`Bearer ${token}`))) return ctx.json({ error: "unauthorized" }, 401);
  await next();
}, bodyLimit({ maxSize: 256 * 1024, onError: invalid }));

app.get("/playground/api/state", ctx => {
  const after = Number(ctx.req.query("after") ?? 0);
  return ctx.json({ config, agent: agent.state(), trace: trace.since(after > 0 ? after : 0), check: agent.check, provider: { reservations } });
});
app.post("/playground/api/chat", async ctx => {
  const { text } = await input(ctx);
  if (typeof text !== "string" || !text.trim()) return invalid(ctx);
  agent.say(text.trim().slice(0, 200));
  return ctx.json({ ok: true });
});
app.post("/playground/api/decision", async ctx => {
  const { decision } = await input(ctx);
  if (decision !== "approve" && decision !== "decline") return invalid(ctx);
  return agent.decide(decision) ? ctx.json({ ok: true }) : ctx.json({ error: "no_pending_offer" }, 409);
});
app.post("/playground/api/wallet/request", async ctx => {
  const { requests } = await input(ctx);
  const request = config.simulatedWallet && Array.isArray(requests) ? requests.find(isMdocRequest) : undefined;
  if (!request) return invalid(ctx);
  let review: ReturnType<typeof describeWalletRequest>;
  try { review = describeWalletRequest(request); } catch { return invalid(ctx); }
  const requestId = randomToken(18);
  if (walletRequests.size >= 16) walletRequests.delete(walletRequests.keys().next().value!);
  walletRequests.set(requestId, request);
  trace.record({
    from: "provider", to: "wallet", carries: "public", label: `Signed request for ${review.elements.map(entry => entry.element).join(", ")}`,
    detail: { protocol: request.protocol, body: JSON.stringify(review, null, 2) },
  });
  // The holder name is for the wallet's own screen. No other route returns an identity value.
  return ctx.json({ requestId, origin: provider.origin, ...review, card: { holder: `${WALLET_VALUES.given_name} ${WALLET_VALUES.family_name}` } });
});
app.post("/playground/api/wallet/consent", async ctx => {
  const { requestId, decision } = await input(ctx);
  const request = typeof requestId === "string" ? walletRequests.get(requestId) : undefined;
  if (!request || (decision !== "approve" && decision !== "decline")) return invalid(ctx);
  walletRequests.delete(requestId as string);
  trace.record({ from: "you", to: "wallet", carries: "public", label: decision === "approve" ? "Consent to share" : "Cancel, share nothing" });
  if (decision === "decline") return ctx.json({ declined: true });
  try { return ctx.json(await answerWalletRequest(request, provider.origin)); } catch { return invalid(ctx); }
});
app.post("/playground/api/reset", ctx => {
  agent.reset();
  walletRequests.clear();
  return ctx.json({ ok: true });
});
app.get("/", ctx => page(ctx, "index.html"));
app.get("/playground/*", ctx => page(ctx, ctx.req.path.slice("/playground/".length)));

if (provider.showValues) console.warn("--show-values prints disclosed identity values. Use test identities only.");
serve({ fetch: app.fetch, port: provider.port, hostname: "localhost" }, () => {
  console.log(`Provider listening on ${provider.origin} (local port ${provider.port}, profile ${provider.profile}, protocol ${provider.protocol}).`);
  console.log(`Offer "${provider.offer.offer.title}" requires ${provider.fields.join(", ")} from ${provider.docTypes.join(" or ")}.`);
  console.log(`Playground: ${provider.origin}/#token=${token}`);
}).once("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  const port = provider.port === 8788 ? 8789 : 8788;
  fail(`Port ${provider.port} is already in use. Stop the other server or try "pnpm demo:web --port ${port} --origin http://localhost:${port}".`);
});
