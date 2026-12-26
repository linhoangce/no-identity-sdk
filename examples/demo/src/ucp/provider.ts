// A small UCP 2026-08-25 checkout business for one synthetic airline, with a private identity
// step behind continue_url. The checkout routes speak UCP only. The traveler's page and its
// response route use the No Identity SDK's presentation adapter, field registry and request
// field mapping to ask a wallet for the fields this fare requires and to verify the encrypted
// answer. Verified values stay in a provider-only map; every agent-facing body is built from an
// allowlist of public inputs.
//
// In-memory state and a test clock: a local experiment, not a production checkout. There is no
// Update, Complete or Cancel Checkout, no payment and no booking.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Clock, FieldRegistry, PresentationAdapter } from "@no-identity/booking-provider";
import { OfferDocument, checkOfferFields, offerHash, requestedFields } from "@no-identity/protocol";

export const UCP_VERSION = "2026-08-25";

/** A fare in the airline's own catalog. Only the provider reads it. */
export interface Fare {
  itemId: string;
  version: number;
  flight: string;
  title: string;
  summary: string;
  date: string;
  departs: string;
  arrives: string;
  /** Minor units, as UCP amounts are. */
  price: number;
  currency: string;
}

export interface Platform { id: string; profile: string; apiKey: string }

export interface UcpProviderConfig {
  /** HTTPS origin of the business; also the origin wallet responses are bound to. */
  origin: string;
  serviceName: string;
  /** Path of the REST endpoint for the shopping service, for example /ucp/v1. */
  basePath: string;
  /** Platforms this business has registered, by profile and key. A profile alone is not proof of identity. */
  platforms: Platform[];
  catalog: ReadonlyMap<string, Fare>;
  /** Registry fields the fare requires and the document types that may supply them. */
  identity: { fields: string[]; docTypes: string[] };
  registry: FieldRegistry;
  presentation: PresentationAdapter;
  trustAnchors: Record<string, Uint8Array[]>;
  /** Public payment handler configuration returned in ucp.payment_handlers. */
  paymentHandlers: Record<string, unknown[]>;
  clock: Clock;
  checkoutTtlSeconds: number;
  handoffTtlSeconds: number;
  log?(event: ProviderEvent): void;
}
export interface ProviderEvent { event: string; checkout?: string; reason?: string }

interface Handoff {
  generation: string;
  termsHash: string;
  offer: OfferDocument;
  expiresAt: number;
  pending?: { protocol: string; state: unknown };
}
interface CheckoutRecord {
  id: string;
  platform: string;
  itemId: string;
  expiresAt: number;
  identity: { status: "required" } | { status: "verified"; termsHash: string };
  handoff?: Handoff;
}
type Verified = Awaited<ReturnType<PresentationAdapter["verify"]>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const exactObject = (value: unknown, keys: string[]): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const html = (s: string) => s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

// The SDK's booking service maps verified mdoc elements to registry fields internally and does not
// export that code, so this mirrors its reading of the text, date and tagged values an mdoc holds.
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

/** Selects exactly the offer's required fields from a verified presentation, first usable source first. */
export function selectFields(verified: Verified, offer: OfferDocument, registry: FieldRegistry, protocol: string): { ok: true; values: Record<string, string> } | { ok: false; reason: string } {
  const values: Record<string, string> = Object.create(null);
  let fields: ReturnType<typeof requestedFields>;
  try { fields = requestedFields(offer, registry, verified.docType, protocol); } catch { return { ok: false, reason: "doc_type_not_accepted" }; }
  for (const { field, sources } of fields) {
    let reached = "missing_element";
    for (const { namespace, element, path } of sources) {
      const elements = verified.namespaces[namespace];
      if (!elements || !Object.hasOwn(elements, element)) continue;
      const value = textValue(atPath(elements[element], path));
      if (value === undefined) { if (reached === "missing_element") reached = "value_type"; continue; }
      if (!registry.valueMatches(field, value)) { reached = "value_format"; continue; }
      values[field] = value;
      break;
    }
    if (!Object.hasOwn(values, field)) return { ok: false, reason: `${reached}:${field}` };
  }
  return { ok: true, values };
}

/** Verifier error codes only; never an exception message. */
function failureReason(error: unknown): string {
  const codes = [error, ...(error instanceof Error ? [error.cause].flat() : [])]
    .map(entry => (entry as { code?: unknown } | undefined)?.code).filter((code): code is string => typeof code === "string" && /^[a-z_]{1,40}$/.test(code));
  return codes.length ? `verifier:${[...new Set(codes)].join("+")}` : "verification_failed";
}

export function createUcpProvider(config: UcpProviderConfig) {
  const { origin, clock, registry } = config;
  if (new URL(origin).origin !== origin || new URL(origin).protocol !== "https:") throw new Error("The provider origin must be an HTTPS origin.");
  const labels = config.identity.fields.map(id => {
    const label = registry.label(id);
    if (!label) throw new Error(`Unknown registry field ${id}.`);
    return label;
  });
  const secret = randomBytes(32);
  const checkouts = new Map<string, CheckoutRecord>();
  // Provider-only: verified identity values by checkout ID. No response builder reads it.
  const identities = new Map<string, Readonly<Record<string, string>>>();
  const idempotency = new Map<string, { bodyHash: string; status: 200 | 201; body: string }>();
  const events: ProviderEvent[] = [];
  const log = (event: string, checkout?: string, reason?: string) => {
    const entry = { event, ...(checkout ? { checkout } : {}), ...(reason ? { reason } : {}) };
    events.push(entry);
    try { config.log?.({ ...entry }); } catch { /* Logging cannot affect a checkout. */ }
  };
  const now = () => clock.nowSeconds();
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

  // The terms the traveler reviews and the wallet request is built from. Provider-internal: no
  // platform receives this document, its hash or a signature over it.
  function offerFor(record: Pick<CheckoutRecord, "expiresAt">, fare: Fare): OfferDocument {
    return OfferDocument.parse({
      spec: "no-identity/0.2", offer_id: fare.itemId, version: fare.version,
      service: { id: origin, name: config.serviceName }, title: fare.title,
      terms: { summary: fare.summary, date: fare.date, price: { amount: (fare.price / 100).toFixed(2), currency: fare.currency }, flight: fare.flight, departs: fare.departs, arrives: fare.arrives },
      required_fields: config.identity.fields, accepted_doc_types: config.identity.docTypes,
      retention_days: 0, expires_at: record.expiresAt,
    });
  }
  for (const fare of config.catalog.values()) {
    const problems = checkOfferFields(offerFor({ expiresAt: now() + 60 }, fare), registry);
    if (problems.length) throw new Error(`The identity policy cannot be requested: ${problems.map(problem => problem.code).join(", ")}.`);
  }
  const handoffToken = (record: CheckoutRecord, handoff: Handoff) => createHmac("sha256", secret).update(`handoff:${record.id}:${record.platform}:${handoff.generation}`).digest("base64url");
  const currentTerms = (record: CheckoutRecord) => {
    const fare = config.catalog.get(record.itemId);
    if (!fare) return undefined;
    const offer = offerFor(record, fare);
    return { fare, offer, termsHash: offerHash(offer) };
  };

  /** Brings a checkout up to date with the catalog and the clock. Only Get and Create call it. */
  function refresh(record: CheckoutRecord) {
    const terms = now() >= record.expiresAt ? undefined : currentTerms(record);
    if (!terms) {
      if (record.handoff || identities.has(record.id)) log("checkout_expired", record.id);
      delete record.handoff;
      identities.delete(record.id);
      return undefined;
    }
    if (record.identity.status === "verified" && record.identity.termsHash !== terms.termsHash) {
      record.identity = { status: "required" };
      identities.delete(record.id);
      log("identity_invalidated", record.id, "terms_changed");
    }
    if (record.identity.status === "required") {
      const handoff = record.handoff;
      if (!handoff || handoff.termsHash !== terms.termsHash || now() >= handoff.expiresAt) {
        record.handoff = { generation: randomBytes(16).toString("base64url"), termsHash: terms.termsHash, offer: terms.offer, expiresAt: Math.min(now() + config.handoffTtlSeconds, record.expiresAt) };
        log("handoff_issued", record.id);
      }
    }
    return terms;
  }

  const successEnvelope = () => ({ version: UCP_VERSION, status: "success", capabilities: { "dev.ucp.shopping.checkout": [{ version: UCP_VERSION }] }, payment_handlers: structuredClone(config.paymentHandlers) });
  const errorResponse = (code: string, content: string) => ({ ucp: { version: UCP_VERSION, status: "error" }, messages: [{ type: "error", code, content, severity: "unrecoverable" }] });
  const amounts = (fare: Fare) => [{ type: "subtotal", amount: fare.price }, { type: "total", amount: fare.price }];

  /** The agent-facing checkout, assembled field by field from public inputs. */
  function publicCheckout(record: CheckoutRecord, terms: ReturnType<typeof refresh>) {
    const fare = terms?.fare ?? config.catalog.get(record.itemId);
    const lineItem = fare
      ? { id: "li_1", item: { id: fare.itemId, title: fare.title, price: fare.price }, quantity: 1, totals: amounts(fare) }
      : { id: "li_1", item: { id: record.itemId, title: "Unavailable fare", price: 0 }, quantity: 1, totals: [{ type: "subtotal", amount: 0 }, { type: "total", amount: 0 }] };
    const common = {
      ucp: successEnvelope(), id: record.id, currency: fare?.currency ?? "USD", line_items: [lineItem], totals: lineItem.totals.map(total => ({ ...total })),
      links: [{ type: "terms_of_service", url: `${origin}/legal/terms` }, { type: "privacy_policy", url: `${origin}/legal/privacy` }],
    };
    if (!terms) {
      return { ...common, status: "canceled", messages: [{ type: "error", code: "checkout_expired", severity: "unrecoverable", content_type: "plain", content: "This checkout has expired. Start a new checkout to continue." }], expires_at: iso(record.expiresAt) };
    }
    if (record.identity.status === "required") {
      return {
        ...common, status: "requires_escalation",
        messages: [{
          type: "error", code: "identity_verification_required", severity: "requires_buyer_input", content_type: "plain",
          content: `${config.serviceName} needs to verify the traveler's ${list(labels)} with a digital ID. Continue on the ${config.serviceName} website, where the traveler shares them with ${config.serviceName} directly.`,
        }],
        continue_url: `${origin}/checkout/continue/${handoffToken(record, record.handoff!)}`,
        expires_at: iso(record.expiresAt),
      };
    }
    // Identity is settled. This fixture still needs a payment instrument before Complete Checkout.
    return {
      ...common, status: "incomplete",
      messages: [{ type: "error", code: "payment_required", path: "$.payment", severity: "recoverable", content_type: "plain", content: "Select a payment method to continue." }],
      expires_at: iso(record.expiresAt),
    };
  }

  const app = new Hono();
  const protocolError = (ctx: Context, status: 400 | 401 | 404 | 409, code: string, content: string) => ctx.json({ code, content }, status);
  app.onError((_error, ctx) => {
    log("request_failed");
    return ctx.req.path.startsWith("/checkout/continue/") ? ctx.json({ result: "not_accepted" }, 400) : protocolError(ctx, 400, "invalid_request", "The request could not be processed.");
  });
  app.notFound(ctx => protocolError(ctx, 404, "not_found", "No such operation."));
  app.use("*", bodyLimit({ maxSize: 512 * 1024, onError: ctx => protocolError(ctx, 400, "invalid_request", "The request body is too large.") }));
  app.use("*", async (ctx, next) => {
    ctx.header("Cache-Control", "no-store");
    ctx.header("Referrer-Policy", "no-referrer");
    ctx.header("X-Content-Type-Options", "nosniff");
    await next();
  });

  // Platform authentication for this fixture: a registered profile in UCP-Agent and its API key.
  function caller(ctx: Context): Platform | Response {
    const agent = ctx.req.header("UCP-Agent") ?? "";
    const profile = /(?:^|,)\s*profile="((?:[^"\\]|\\.)*)"\s*(?:;[^,]*)?(?:,|$)/.exec(agent)?.[1];
    if (!profile || !URL.canParse(profile)) return protocolError(ctx, 400, "invalid_profile_url", "UCP-Agent must carry a profile URL.");
    if (!UUID.test(ctx.req.header("Request-Id") ?? "")) return protocolError(ctx, 400, "invalid_request", "Request-Id must be a UUID.");
    const key = ctx.req.header("X-API-Key") ?? "";
    const platform = config.platforms.find(entry => entry.profile === profile && equal(entry.apiKey, key));
    return platform ?? protocolError(ctx, 401, "unauthorized", "This platform is not registered with the business.");
  }

  app.post(`${config.basePath}/checkout-sessions`, async ctx => {
    const platform = caller(ctx);
    if (platform instanceof Response) return platform;
    const key = ctx.req.header("Idempotency-Key") ?? "";
    if (!UUID.test(key)) return protocolError(ctx, 400, "invalid_request", "Idempotency-Key must be a UUID.");
    if (!/^application\/json\b/i.test(ctx.req.header("Content-Type") ?? "")) return protocolError(ctx, 400, "invalid_request", "The body must be JSON.");
    const raw = await ctx.req.text();
    const bodyHash = createHash("sha256").update(raw).digest("base64url");
    // In memory only: a restart forgets keys, so this is not the 24-hour storage the binding asks for.
    const cacheKey = `${platform.id}:${key.toLowerCase()}`;
    const cached = idempotency.get(cacheKey);
    if (cached) {
      if (cached.bodyHash !== bodyHash) { log("idempotency_conflict"); return protocolError(ctx, 409, "idempotency_conflict", "This Idempotency-Key was used with a different request."); }
      log("create_replayed");
      return ctx.body(cached.body, cached.status, { "Content-Type": "application/json" });
    }
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return protocolError(ctx, 400, "invalid_request", "The body must be JSON."); }
    const lineItems = (body as { line_items?: unknown } | null)?.line_items;
    if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(lineItems) || !lineItems.length) return protocolError(ctx, 400, "invalid_request", "line_items is required.");
    // The other optional create fields (buyer, context, signals, attribution, payment) are neither used nor stored.
    let status: 200 | 201, result: unknown;
    const first = lineItems[0] as { item?: { id?: unknown }; quantity?: unknown } | undefined;
    const fare = typeof first?.item?.id === "string" ? config.catalog.get(first.item.id) : undefined;
    if (!fare) {
      status = 200;
      result = errorResponse("item_unavailable", "The requested fare is not available.");
    } else if (lineItems.length !== 1 || first!.quantity !== 1) {
      status = 200;
      result = errorResponse("invalid_quantity", "This fare is sold for one traveler per checkout.");
    } else {
      const record: CheckoutRecord = { id: `chk_${randomBytes(12).toString("base64url")}`, platform: platform.id, itemId: fare.itemId, expiresAt: now() + config.checkoutTtlSeconds, identity: { status: "required" } };
      checkouts.set(record.id, record);
      log("checkout_created", record.id);
      status = 201;
      result = publicCheckout(record, refresh(record));
    }
    const text = JSON.stringify(result);
    idempotency.set(cacheKey, { bodyHash, status, body: text });
    return ctx.body(text, status, { "Content-Type": "application/json" });
  });

  app.get(`${config.basePath}/checkout-sessions/:id`, ctx => {
    const platform = caller(ctx);
    if (platform instanceof Response) return platform;
    const record = checkouts.get(ctx.req.param("id"));
    if (!record || record.platform !== platform.id) return ctx.json(errorResponse("not_found", "Checkout session not found."), 200);
    return ctx.json(publicCheckout(record, refresh(record)), 200);
  });

  /** The checkout and handoff a continue_url token names, if it is still usable. Reads only. */
  function usableHandoff(token: string): { ok: true; record: CheckoutRecord; handoff: Handoff } | { ok: false; reason: string } {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, reason: "handoff_unknown" };
    for (const record of checkouts.values()) {
      const handoff = record.handoff;
      if (!handoff || !equal(handoffToken(record, handoff), token)) continue;
      if (now() >= record.expiresAt) return { ok: false, reason: "checkout_expired" };
      if (now() >= handoff.expiresAt) return { ok: false, reason: "handoff_expired" };
      if (currentTerms(record)?.termsHash !== handoff.termsHash) return { ok: false, reason: "terms_changed" };
      return { ok: true, record, handoff };
    }
    // A consumed handoff is deleted, so a used link is indistinguishable from an unknown one.
    return { ok: false, reason: "handoff_unknown" };
  }

  const gone = (ctx: Context) => ctx.html(`<!doctype html><html><head><meta charset="utf-8"><title>${html(config.serviceName)}</title></head><body><p>This link is no longer valid. Return to where you started your purchase for a new one.</p></body></html>`, 410);

  app.get("/checkout/continue/:token", async ctx => {
    const found = usableHandoff(ctx.req.param("token"));
    if (!found.ok) { log("handoff_rejected", undefined, found.reason); return gone(ctx); }
    const { record, handoff } = found;
    // Opening the page builds a fresh wallet request and replaces any earlier one. It shares nothing.
    const { data, state } = await config.presentation.buildRequest({ offer: handoff.offer, registry, origin, now: clock.now() });
    const still = usableHandoff(ctx.req.param("token"));
    if (!still.ok || still.handoff !== handoff) return gone(ctx);
    handoff.pending = { protocol: config.presentation.protocol, state };
    log("wallet_request_built", record.id);
    const offer = handoff.offer, nonce = randomBytes(18).toString("base64url");
    ctx.header("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    ctx.header("Permissions-Policy", "digital-credentials-get=(self)");
    return ctx.html(`<!doctype html><html><head><meta charset="utf-8"><title>${html(offer.title)}</title></head><body>
<h1>${html(offer.title)}</h1>
<p>${html(String(offer.terms.flight))} · ${html(offer.terms.date)} · ${html(String(offer.terms.departs))} to ${html(String(offer.terms.arrives))}</p>
<p id="price">${html(offer.terms.price.amount)} ${html(offer.terms.price.currency)} · ${html(offer.terms.summary)}</p>
<p>${html(config.serviceName)} asks your digital ID for:</p><ul id="fields">${labels.map(label => `<li>${html(label)}</li>`).join("")}</ul>
<p>They go to ${html(config.serviceName)} only, not to the assistant you started with. Retention: ${offer.retention_days} days after booking. Opening this page shares nothing; your wallet asks before it shares. Sharing does not buy the ticket.</p>
<button id="continue">Verify with digital ID</button><p id="result" role="status"></p>
<script id="wallet-request" type="application/json" nonce="${nonce}">${scriptJson([{ protocol: config.presentation.protocol, data }])}</script>
<script nonce="${nonce}">
// Device behaviour is untested; synthetic offline checks only.
document.getElementById('continue').addEventListener('click', async () => {
 const button = document.getElementById('continue'); button.disabled = true;
 try {
  if (!navigator.credentials?.get || !window.DigitalCredential) { document.getElementById('result').textContent = 'Not available in this browser.'; return; }
  const requests = JSON.parse(document.getElementById('wallet-request').textContent);
  const result = await navigator.credentials.get({mediation:"required", digital:{requests}});
  const response = await fetch(location.pathname + '/response', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({protocol:result.protocol, data:result.data})});
  document.getElementById('result').textContent = response.ok ? 'Verified. Return to your checkout.' : 'Unable to verify.';
 } catch (error) { document.getElementById('result').textContent = error?.name === 'NotSupportedError' ? 'Not available in this browser.' : 'Unable to verify.'; }
 finally { button.disabled = false; }
});</script></body></html>`);
  });

  app.post("/checkout/continue/:token/response", async ctx => {
    const token = ctx.req.param("token");
    const refuse = (reason: string, checkout?: string) => { log("identity_rejected", checkout, reason); return ctx.json({ result: "not_accepted" }, 400); };
    if (ctx.req.header("Origin") !== origin) return refuse("origin_mismatch");
    const found = usableHandoff(token);
    if (!found.ok) return refuse(found.reason);
    const { record, handoff } = found;
    const pending = handoff.pending;
    if (!pending) return refuse("no_pending_request", record.id);
    let body: unknown;
    try { body = await ctx.req.json(); } catch { return refuse("malformed_body", record.id); }
    if (!exactObject(body, ["protocol", "data"]) || body.protocol !== pending.protocol) return refuse("protocol_not_offered", record.id);
    let verified: Verified;
    try {
      verified = await config.presentation.verify(body.data, pending.state, { offer: handoff.offer, trustAnchors: config.trustAnchors, now: clock.now() });
    } catch (error) { return refuse(failureReason(error), record.id); }
    const selected = selectFields(verified, handoff.offer, registry, pending.protocol);
    if (!selected.ok) return refuse(selected.reason, record.id);
    // Verification is asynchronous: the checkout, handoff, request and terms must still be the ones verified against.
    const again = usableHandoff(token);
    if (!again.ok || again.record !== record || again.handoff !== handoff || handoff.pending !== pending) return refuse(again.ok ? "superseded" : again.reason, record.id);
    identities.set(record.id, Object.freeze({ ...selected.values }));
    record.identity = { status: "verified", termsHash: handoff.termsHash };
    // Single use: the handoff, its token and the request's private key material go with it.
    delete record.handoff;
    log("identity_verified", record.id);
    return ctx.json({ result: "verified" });
  });

  return {
    app,
    /**
     * Provider-internal views for the assertion harness. `identity` returns private values on
     * purpose, so a test can check what arrived; nothing on the platform path calls it.
     */
    inspect: {
      checkouts: () => checkouts.size,
      pendingRequests: () => [...checkouts.values()].filter(record => record.handoff?.pending).length,
      identity: (checkout: string) => identities.get(checkout),
      identityCount: () => identities.size,
      events: () => events.map(entry => ({ ...entry })),
    },
  };
}
export type UcpProvider = ReturnType<typeof createUcpProvider>;
