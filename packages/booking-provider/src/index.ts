import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { JWK } from "jose";
import { canonicalJson, FieldRegistry, requestedFields, verifyBookingIntent, AGENT_PROOF_TTL_SECONDS, randomToken, sha256b64url, thumbprint, verifyAgentProof, type PublishedOffer, type RegistryDocument, type Clock } from "@no-identity/protocol";
import type { ReaderAuthSigner } from "@no-identity/mdoc-request";
import { MdocVerificationError } from "@no-identity/mdoc-verifier";
import { createAnnexCAdapter } from "./adapters/annex-c.ts";
import type { PresentationAdapter } from "./adapters/types.ts";
import type { BookingSink, TransactionRow, TransactionStore, TransactionTables } from "./store.ts";

export { createAnnexCAdapter } from "./adapters/annex-c.ts";
export { createOpenId4VpAdapter } from "./adapters/openid4vp.ts";
export type { PresentationAdapter } from "./adapters/types.ts";
export { MemoryTransactionStore, type TransactionStore, type TransactionTables, type TransactionRow, type TransactionState, type BookingSink, type Reservation } from "./store.ts";
export { AdjustableClock, DEFAULT_FIELD_REGISTRY, FieldRegistry, GOOGLE_ID_PASS, MDL, PHOTO_ID, generateSigningKey, importSigningKey, publishOffer, type Clock } from "@no-identity/protocol";
export { webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
export interface BookingServiceConfig {
  serviceId: string;
  serviceName: string;
  origin: string;
  currentOffer(offerId: string): PublishedOffer | undefined;
  catalogOffers(): readonly PublishedOffer[];
  registry: FieldRegistry;
  registryDocument: RegistryDocument;
  linkedAgentKeys: JWK[];
  readerAuthSigner?: ReaderAuthSigner;
  presentation?: PresentationAdapter[];
  environment?: "production" | "test";
  trustAnchors: Record<string, Uint8Array[]>;
  store: TransactionStore;
  sink: BookingSink;
  clock: Clock;
  shareTtlSeconds: number;
  continuationTtlSeconds: number;
  log?(event: { event: string; txn_id?: string; code?: string; reason?: string }): void;
}
type ErrorCode = "agent_not_linked" | "offer_unknown" | "offer_changed" | "offer_expired" | "lifetime_too_long" | "replayed" | "intent_invalid" | "not_found" | "conflict" | "invalid_request" | "invalid_response" | "rate_limited";
class Rejected extends Error {
  constructor(readonly code: ErrorCode, readonly status: 400 | 401 | 403 | 404 | 409 = 400, readonly reason?: string) { super(code); }
}
const reject = (code: ErrorCode, status: Rejected["status"] = 400, reason?: string): never => { throw new Rejected(code, status, reason); };
const refuse = (reason: string): never => reject("invalid_response", 400, reason);
function adapterReason(error: unknown): string {
  const causes: unknown[] = error instanceof Error ? [error.cause].flat() : [];
  const codes = [error, ...causes].filter(e => e instanceof MdocVerificationError).map(e => e.code);
  return codes.length ? `verifier:${codes.join("+")}` : "adapter_error";
}
const equalHash = (a: string | undefined, b: string) => a !== undefined && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const exactObject = (value: unknown, keys: string[]): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function parseBody(raw: string): unknown { try { return JSON.parse(raw); } catch { return reject("invalid_request"); } }
function textValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return String(value);
  if (value && typeof value === "object" && "tag" in value && "value" in value && (value.tag === 1004 || value.tag === 0)) return textValue(value.value);
  return undefined;
}
function atPath(value: unknown, path: readonly string[] = []): unknown {
  for (const key of path) {
    if (value instanceof Map) value = value.get(key);
    else if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array) && Object.hasOwn(value, key)) value = (value as Record<string, unknown>)[key];
    else return undefined;
  }
  return value;
}
const html = (s: string) => s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

export function createBookingService(config: BookingServiceConfig): Hono {
  const c = { ...config, registry: FieldRegistry.load(config.registryDocument) };
  if ((c.presentation === undefined) === (c.readerAuthSigner === undefined)) {
    throw new Error("invalid service configuration: set exactly one of presentation or readerAuthSigner");
  }
  if (c.presentation !== undefined && (!Array.isArray(c.presentation) || c.presentation.length === 0)) {
    throw new Error("invalid service configuration: presentation must be a non-empty array");
  }
  if (c.presentation !== undefined && new Set(c.presentation.map(a => a.protocol)).size !== c.presentation.length) {
    throw new Error("invalid service configuration: presentation protocols must be unique");
  }
  const presentation = c.presentation ? [...c.presentation] : [createAnnexCAdapter({ readerAuthSigner: c.readerAuthSigner! })];
  if (c.environment !== "test" && presentation.some(adapter => adapter.testOnly)) {
    throw new Error('invalid service configuration: a testOnly presentation adapter needs environment "test"');
  }
  const origin = new URL(c.origin);
  const localTestOrigin = c.environment === "test" && origin.protocol === "http:" && origin.hostname === "localhost";
  if (origin.protocol !== "https:" && !localTestOrigin) {
    throw new Error('invalid service configuration: origin must be an https:// origin (or http://localhost in environment "test")');
  }
  if (origin.origin !== c.origin) {
    throw new Error("invalid service configuration: origin must be an https:// origin with no path");
  }
  if (c.serviceId !== c.origin) {
    throw new Error("invalid service configuration: serviceId must equal origin");
  }
  if (!c.serviceName.length || c.serviceName.length > 120) {
    throw new Error("invalid service configuration: serviceName must be between 1 and 120 characters");
  }
  if (!Number.isSafeInteger(c.shareTtlSeconds) || c.shareTtlSeconds <= 0) {
    throw new Error("invalid service configuration: shareTtlSeconds must be a positive safe integer");
  }
  if (!Number.isSafeInteger(c.continuationTtlSeconds) || c.continuationTtlSeconds <= 0) {
    throw new Error("invalid service configuration: continuationTtlSeconds must be a positive safe integer");
  }
  const registryDocument = structuredClone(c.registryDocument);
  if (registryDocument.version !== config.registry.version || registryDocument.fields.some(f => {
    const registered = config.registry.get(f.id);
    return !registered || registered.label !== f.label || registered.format !== f.format || canonicalJson(registered.elements) !== canonicalJson(f.elements);
  })) throw new Error("registry document does not match registry");
  const registryHash = sha256b64url(canonicalJson(registryDocument));
  const secret = c.store.transaction(t => {
    const key = t.secrets.get("token-key") ?? randomToken();
    t.secrets.set("token-key", key);
    return key;
  });
  const token = (row: TransactionRow, purpose: "share" | "continuation") => createHmac("sha256", secret).update(`${purpose}:${row.txn_id}:${row.agentKid}`).digest("base64url");
  const log = (event: string, txn_id?: string, code?: string, reason?: string) => { try { c.log?.({ event, ...(txn_id ? { txn_id } : {}), ...(code ? { code } : {}), ...(reason ? { reason } : {}) }); } catch { /* Logging cannot affect a transaction. */ } };
  // Identity values of a transaction that can no longer book are never needed again.
  function purgeIdentities(t: TransactionTables) {
    const now = c.clock.nowSeconds();
    for (const id of [...t.identities.keys()]) {
      const row = t.transactions.get(id);
      if (!row || row.state === "authorization_required" || (row.state === "identity_accepted" && now > row.continuationExpires!)) t.identities.delete(id);
    }
  }
  function recordReplay(t: TransactionTables, key: string, expires: number, status: 401 | 409) {
    const cutoff = c.clock.nowSeconds() - 5;
    for (const [record, expiry] of t.replays) if (expiry < cutoff) t.replays.delete(record);
    purgeIdentities(t);
    if (t.replays.has(key)) return reject("replayed", status);
    t.replays.set(key, expires);
  }
  const read = (id: string) => c.store.transaction(t => t.transactions.get(id));
  const byShare = (value: string) => c.store.transaction(t => [...t.transactions.values()].find(row => equalHash(row.shareHash, sha256b64url(value))));
  const completeResponse = (row: TransactionRow) => ({ txn_id: row.txn_id, state: "completed" as const, locator: row.locator, identity_check: { status: "accepted" as const, fields: row.fields.map(f => f.id) } });
  const authorizationFailure = (row: TransactionRow): "offer_changed" | "offer_expired" | undefined => {
    const now = c.clock.nowSeconds();
    const current = c.currentOffer(row.intent.offer_id);
    if (!current || current.offer_sha256 !== row.intent.offer_sha256) return "offer_changed";
    if (now >= current.offer.expires_at) return "offer_expired";
    if (now >= row.intent.expires_at) return "offer_changed";
  };
  function status(row: TransactionRow) {
    const now = c.clock.nowSeconds();
    let state: TransactionRow["state"] | "expired" = row.state;
    if (row.state === "awaiting_approval") {
      if (row.shareExpires < now) state = "expired";
      else if (authorizationFailure(row)) state = "authorization_required";
    } else if (row.state === "identity_accepted" && row.continuationExpires! < now) {
      state = "expired";
    }
    return {
      txn_id: row.txn_id, state,
      offer_id: row.intent.offer_id, offer_version: row.intent.offer_version, offer_sha256: row.intent.offer_sha256,
      fields: row.fields,
      ...(state === "awaiting_approval" && row.shareHash ? { share: { url: `${c.origin}/no-identity/v1/share/${token(row, "share")}`, label: `Share ID with ${row.offer.service.name}`.slice(0, 120), expires_at: row.shareExpires } } : {}),
      ...(state === "identity_accepted" && row.continuationHash ? { continuation: token(row, "continuation") } : {}),
      ...(state === "completed" ? { locator: row.locator } : {}),
    };
  }
  async function proof(header: string | undefined, method: "GET" | "POST", path: string, body: string) {
    try {
      let replay: { key: string; expires: number } | undefined;
      const result = await verifyAgentProof(header, { method, url: c.origin + path, body }, {
        clock: c.clock,
        jtis: { seen: () => false, record: (key, expires) => { replay = { key, expires }; } },
      });
      if (!result.ok || !replay) return reject("intent_invalid", 401);
      const { key, expires } = replay;
      const liveUntil = Math.min(expires, c.clock.nowSeconds() + AGENT_PROOF_TTL_SECONDS + 5);
      return { ...result, consume: () => c.store.transaction(t => recordReplay(t, `proof:${key}`, liveUntil, 401)) };
    } catch (e) { if (e instanceof Rejected) throw e; return reject("intent_invalid", 401); }
  }
  function shareReady(row: TransactionRow | undefined): TransactionRow {
    if (!row || row.state !== "awaiting_approval" || !row.shareHash || c.clock.nowSeconds() > row.shareExpires || authorizationFailure(row)) return refuse("share_unavailable");
    return row;
  }
  const app = new Hono();
  app.onError((error, ctx) => {
    const ingress = ctx.req.path.endsWith("/response") && ctx.req.path.startsWith("/no-identity/v1/share/");
    const code = ingress ? "invalid_response" : error instanceof Rejected ? error.code : "invalid_request";
    log("request_rejected", undefined, code, error instanceof Rejected ? error.reason : ingress ? adapterReason(error) : undefined);
    return ctx.json({ error: code }, ingress ? 400 : error instanceof Rejected ? error.status : 400);
  });
  app.notFound(ctx => ctx.json({ error: "not_found" }, 404));
  app.use("*", bodyLimit({ maxSize: 1024 * 1024, onError: ctx => ctx.json({ error: ctx.req.path.startsWith("/no-identity/v1/share/") ? "invalid_response" : "invalid_request" }, 400) }));
  app.use("*", async (ctx, next) => {
    ctx.header("Cache-Control", "no-store");
    ctx.header("Referrer-Policy", "no-referrer");
    ctx.header("X-Content-Type-Options", "nosniff");
    if (new URL(ctx.req.url).search) reject(ctx.req.path.startsWith("/no-identity/v1/share/") ? "invalid_response" : "invalid_request");
    await next();
  });
  app.get("/no-identity/v1/offers", ctx => {
    const offers = c.catalogOffers().filter(p => p.offer.service.id === c.serviceId && p.offer.expires_at > c.clock.nowSeconds());
    if (offers.length > 200 || offers.some(p => p.jws.length > 16384)) reject("invalid_request");
    return ctx.json({ spec: "no-identity/0.2", service: { id: c.serviceId, name: c.serviceName }, registry: { registry: registryDocument.registry, version: registryDocument.version, sha256: registryHash }, offers: offers.map(p => ({ offer_id: p.offer.offer_id, version: p.offer.version, offer_sha256: p.offer_sha256, jws: p.jws })) });
  });
  app.post("/no-identity/v1/transactions", async ctx => {
    const raw = await ctx.req.text();
    const agent = await proof(ctx.req.header("agent-proof"), "POST", ctx.req.path, raw);
    if (!c.linkedAgentKeys.some(key => key.kty === agent.jwk.kty && key.crv === agent.jwk.crv && key.x === agent.jwk.x && key.y === agent.jwk.y)) {
      return reject("agent_not_linked", 403);
    }
    agent.consume();
    const body = parseBody(raw);
    if (!exactObject(body, ["booking_intent"]) || typeof body.booking_intent !== "string" || body.booking_intent.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body.booking_intent)) return reject("invalid_request");
    const accepted = await verifyBookingIntent(body.booking_intent, { serviceId: c.serviceId, currentOffer: c.currentOffer, linkedAgentKeys: c.linkedAgentKeys, clock: c.clock, jtis: { seen: () => false, record: () => {} } });
    if (!accepted.ok) return reject(accepted.code, accepted.code === "agent_not_linked" ? 403 : accepted.code === "offer_unknown" ? 404 : accepted.code === "offer_changed" ? 409 : 400);
    const signingKey = c.linkedAgentKeys.find(key => key.kid === accepted.intent.agent_kid);
    if (!signingKey || await thumbprint(signingKey) !== agent.kid) return reject("intent_invalid", 403);
    const current = c.currentOffer(accepted.intent.offer_id);
    if (!current || current.offer_sha256 !== accepted.intent.offer_sha256 || current.offer.service.id !== c.serviceId) return reject("offer_changed", 409);
    const row: TransactionRow = {
      txn_id: randomToken(18), state: "awaiting_approval", agentKid: agent.kid, intent: accepted.intent,
      offer: structuredClone(current.offer), fields: current.offer.required_fields.map(id => {
        const label = c.registry.label(id);
        if (!label) return reject("invalid_request");
        return { id, label };
      }),
      shareExpires: c.clock.nowSeconds() + c.shareTtlSeconds,
      reservationKey: randomToken(), locator: randomBytes(5).toString("hex").toUpperCase(),
    };
    row.shareHash = sha256b64url(token(row, "share"));
    c.store.transaction(t => {
      recordReplay(t, `intent:${agent.kid}:${row.intent.jti}`, row.intent.expires_at, 409);
      t.transactions.set(row.txn_id, row);
    });
    log("transaction_created", row.txn_id);
    return ctx.json(status(row), 201);
  });
  app.get("/no-identity/v1/transactions/:id", async ctx => {
    const agent = await proof(ctx.req.header("agent-proof"), "GET", ctx.req.path, "");
    const row = read(ctx.req.param("id"));
    if (!row || row.agentKid !== agent.kid) return reject("not_found", 404);
    agent.consume();
    return ctx.json(status(row));
  });
  app.get("/no-identity/v1/share/:token", async ctx => {
    const row = shareReady(byShare(ctx.req.param("token")));
    const requests: { protocol: string; data: unknown }[] = [];
    const offered: { protocol: string; state: unknown }[] = [];
    for (const adapter of presentation) {
      const { data, state } = await adapter.buildRequest({ offer: row.offer, registry: c.registry, origin: c.origin, now: c.clock.now() });
      requests.push({ protocol: adapter.protocol, data });
      offered.push({ protocol: adapter.protocol, state });
    }
    c.store.transaction(t => {
      const latest = shareReady(t.transactions.get(row.txn_id));
      latest.request = { generation: randomToken(16), offered };
    });
    const nonce = randomToken(18);
    const notices = presentation.map(adapter => adapter.pageNotice?.({ serviceName: row.offer.service.name })).filter((notice): notice is string => notice !== undefined);
    ctx.header("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    ctx.header("Permissions-Policy", "digital-credentials-get=(self)");
    return ctx.html(`<!doctype html><html><head><meta charset="utf-8"><title>${html(row.offer.title)}</title></head><body><h1>${html(row.offer.title)}</h1><p>${html(row.offer.terms.date)}</p><p>${html(row.offer.terms.price.amount)} ${html(row.offer.terms.price.currency)}</p><ul>${row.fields.map(f => `<li>${html(f.label)}</li>`).join("")}</ul><p>Retention: ${row.offer.retention_days} days</p>${notices.map(notice => `<p role="note" class="presentation-notice">${html(notice)}</p>`).join("")}<button id="continue">Verify with digital ID</button><p id="result" role="status"></p><script id="wallet-request" type="application/json" nonce="${nonce}">${scriptJson(requests)}</script><script nonce="${nonce}">
// Device behaviour is untested; synthetic offline SDK checks only.
document.getElementById('continue').addEventListener('click', async () => {
 const button = document.getElementById('continue'); button.disabled = true;
 try {
  if (!navigator.credentials?.get || !window.DigitalCredential) { document.getElementById('result').textContent = 'Not available in this browser.'; return; }
  const offered = JSON.parse(document.getElementById('wallet-request').textContent);
  const requests = typeof window.DigitalCredential.userAgentAllowsProtocol === 'function'
    ? offered.filter(request => window.DigitalCredential.userAgentAllowsProtocol(request.protocol))
    : offered;
  if (!requests.length) { document.getElementById('result').textContent = 'Not available in this browser.'; return; }
  const result = await navigator.credentials.get({mediation:"required", digital:{requests}});
  const response = await fetch(location.pathname + '/response', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({protocol:result.protocol, data:result.data})});
  document.getElementById('result').textContent = response.ok ? 'Identity accepted. Return to your agent.' : 'Unable to accept identity.';
 } catch (error) { document.getElementById('result').textContent = error?.name === 'NotSupportedError' ? 'Not available in this browser.' : 'Unable to accept identity.'; }
 finally { button.disabled = false; }
});</script></body></html>`);
  });
  app.post("/no-identity/v1/share/:token/response", async ctx => {
    if (ctx.req.header("Origin") !== c.origin) return refuse("origin_mismatch");
    const row = shareReady(byShare(ctx.req.param("token")));
    const request = row.request;
    if (!request) return refuse("no_pending_request");
    let body: unknown;
    try { body = await ctx.req.json(); } catch { return refuse("malformed_body"); }
    if (!exactObject(body, ["protocol", "data"]) || typeof body.protocol !== "string") return refuse("malformed_body");
    const offered = request.offered.find(a => a.protocol === body.protocol);
    const adapter = presentation.find(a => a.protocol === body.protocol);
    if (!offered || !adapter) return refuse("protocol_not_offered");
    const verified = await adapter.verify(body.data, offered.state, { offer: row.offer, trustAnchors: c.trustAnchors, now: c.clock.now() });
    const values: Record<string, string> = Object.create(null);
    // The first source, in registry order, that is disclosed, readable and well formed supplies the field.
    for (const { field, sources } of requestedFields(row.offer, c.registry, verified.docType, adapter.protocol)) {
      let reached: "missing_element" | "value_type" | "value_format" = "missing_element";
      for (const { namespace, element, path } of sources) {
        const elements = verified.namespaces[namespace];
        if (!elements || !Object.hasOwn(elements, element)) continue;
        const value = textValue(atPath(elements[element], path));
        if (value === undefined) { if (reached === "missing_element") reached = "value_type"; continue; }
        if (!c.registry.valueMatches(field, value)) { reached = "value_format"; continue; }
        values[field] = value;
        break;
      }
      if (!Object.hasOwn(values, field)) return refuse(`${reached}:${field}`);
    }
    c.store.transaction(t => {
      const latest = shareReady(t.transactions.get(row.txn_id));
      if (latest.request?.generation !== request.generation || latest.shareHash !== row.shareHash) return refuse("superseded");
      t.identities.set(row.txn_id, values);
      latest.continuationHash = sha256b64url(token(latest, "continuation"));
      latest.continuationExpires = c.clock.nowSeconds() + c.continuationTtlSeconds;
      latest.state = "identity_accepted";
      delete latest.shareHash;
      delete latest.request;
    });
    log("identity_accepted", row.txn_id);
    return ctx.json({ state: "identity_accepted" });
  });
  app.post("/no-identity/v1/transactions/:id/complete", async ctx => {
    const raw = await ctx.req.text();
    const agent = await proof(ctx.req.header("agent-proof"), "POST", ctx.req.path, raw);
    const row = read(ctx.req.param("id"));
    if (!row || row.agentKid !== agent.kid) return reject("not_found", 404);
    agent.consume();
    const body = parseBody(raw);
    if (!exactObject(body, ["continuation", "idempotency_key"]) || typeof body.continuation !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(body.continuation) || typeof body.idempotency_key !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(body.idempotency_key)) return reject("invalid_request");
    const continuationHash = sha256b64url(body.continuation);
    const action = c.store.transaction(t => {
      const latest = t.transactions.get(row.txn_id)!;
      if (!equalHash(latest.continuationHash, continuationHash)) return reject("conflict", 409);
      if (latest.idempotencyKey && latest.idempotencyKey !== body.idempotency_key) return reject("conflict", 409);
      if (latest.state === "completed" || latest.state === "completing") return { kind: "return" as const, row: latest };
      if (latest.state === "authorization_required") return { kind: "authorization" as const, code: latest.authorizationError ?? "offer_changed" as const };
      if (latest.state !== "identity_accepted" && latest.state !== "outcome_unknown") return reject("conflict", 409);
      const reconcile = latest.state === "outcome_unknown";
      const failure = reconcile ? undefined : authorizationFailure(latest);
      if (failure) {
        latest.state = "authorization_required";
        latest.authorizationError = failure;
        t.identities.delete(row.txn_id);
        return { kind: "authorization" as const, code: failure };
      }
      if (!reconcile && c.clock.nowSeconds() > latest.continuationExpires!) return reject("conflict", 409);
      latest.idempotencyKey = body.idempotency_key as string;
      latest.state = "completing";
      return { kind: "book" as const, row: latest, reconcile, passenger: t.identities.get(row.txn_id)! };
    });
    if (action.kind === "authorization") return reject(action.code, 409);
    if (action.kind === "return") return action.row.state === "completed" ? ctx.json(completeResponse(action.row)) : ctx.json({ txn_id: row.txn_id, state: "completing" }, 202);
    try {
      const found = action.reconcile ? await c.sink.lookup(action.row.reservationKey) : false;
      if (typeof found !== "boolean") throw new Error("invalid sink lookup");
      if (!found) {
        const failure = authorizationFailure(action.row);
        if (failure) {
          c.store.transaction(t => {
            const latest = t.transactions.get(row.txn_id)!;
            latest.state = "authorization_required";
            latest.authorizationError = failure;
            t.identities.delete(row.txn_id);
          });
          return reject(failure, 409);
        }
        await c.sink.reserve({ reservation_key: action.row.reservationKey, offer_id: row.intent.offer_id, offer_version: row.intent.offer_version, offer_sha256: row.intent.offer_sha256, passenger_ref: row.intent.passenger_ref, passenger: action.passenger });
      }
      const completed = c.store.transaction(t => {
        const latest = t.transactions.get(row.txn_id)!;
        latest.state = "completed";
        if (latest.offer.retention_days === 0) t.identities.delete(row.txn_id);
        return latest;
      });
      log("booking_completed", row.txn_id);
      return ctx.json(completeResponse(completed));
    } catch (e) {
      if (e instanceof Rejected) throw e;
      c.store.transaction(t => { t.transactions.get(row.txn_id)!.state = "outcome_unknown"; });
      log("booking_outcome_unknown", row.txn_id);
      return ctx.json({ txn_id: row.txn_id, state: "outcome_unknown" }, 202);
    }
  });
  return app;
}
