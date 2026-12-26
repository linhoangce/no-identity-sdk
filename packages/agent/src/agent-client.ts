// Personal-agent client for the chat-started no-identity/0.2 flow (EXPERIMENTAL).
//
// One service origin, no redirects, JSON only, capped bodies, every request signed with the
// agent's own key (the key that signs its booking intents). Every response is parsed against a
// strict schema; the agent receives offer terms, field labels, states, a share link, a
// continuation and a booking locator — never identity values. Strict parsing is defense in depth:
// a value a service puts in an allowed string field still reaches this process, so services must
// build agent responses from their public records only.

import { z } from "zod";
import type { JWK } from "jose";
import {
  AGENT_PROOF_HEADER, CatalogResponse, CompletePending, CompleteRequest, CompleteResponse, CreateTransactionRequest, ErrorBody, FieldRegistry, TransactionStatus, TxnIdSchema, contentHash, createAgentProof, randomToken,
  type AgentState, type Clock, type RegistryDocument, type ServiceErrorCode, type SigningKey,
} from "@no-identity/protocol";
import { authorizeBooking, readOffer, type OfferFailure, type OfferView, type VerifiedOffer } from "./agent.ts";

export { AGENT_STATES, CatalogResponse, CompletePending, CompleteRequest, CompleteResponse, CreateTransactionRequest, ERROR_CODES, ErrorBody, TransactionStatus, TxnIdSchema, type AgentState, type ServiceErrorCode } from "@no-identity/protocol";

export const MAX_RESPONSE_BYTES = 64 * 1024;
// A full 200-entry catalog can carry over 3 MiB of signed offers.
const MAX_CATALOG_RESPONSE_BYTES = 4 * 1024 * 1024;

export type AgentClientErrorCode = "origin_not_allowed" | "network_error" | "unexpected_response" | "protocol_violation" | "registry_mismatch" | "unknown_transaction" | "not_ready" | "timeout" | ServiceErrorCode;

export class AgentClientError extends Error {
  constructor(readonly code: AgentClientErrorCode, readonly status?: number) {
    super(code);
  }
}

export interface ClientOptions {
  /** The service id from its offers; the only origin this client contacts. An HTTPS origin, or http://localhost for local runs. */
  serviceId: string;
  /** The service's offer-signing keys, pinned when the user linked this agent to the service. */
  serviceKeys: readonly JWK[];
  /** The field registry document the agent trusts; the catalog must name its exact hash. */
  registry: RegistryDocument;
  /** The agent's key: signs request proofs and booking intents. The service must have it linked. */
  agentKey: SigningKey;
  clock: Clock;
  fetchImpl?: typeof fetch;
}

export interface WaitForCompletionOptions {
  timeoutSeconds: number;
  intervalSeconds: number;
  signal?: AbortSignal;
}

interface Booking {
  offer: VerifiedOffer;
  idempotencyKey: string;
  continuation?: string;
}

export interface CatalogResult {
  service: { id: string; name: string };
  offers: VerifiedOffer[];
  rejected: { offer_id: string; code: OfferFailure | "listing_mismatch" }[];
}

export class AgentClient {
  private readonly origin: string;
  private readonly registry: FieldRegistry;
  private readonly registryHash: string;
  private readonly bookings = new Map<string, Booking>();

  constructor(private readonly opts: ClientOptions) {
    const url = new URL(opts.serviceId);
    // Request proofs, continuations and share links must not cross the network in cleartext.
    if (url.origin !== opts.serviceId || (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))) throw new AgentClientError("origin_not_allowed");
    this.origin = url.origin;
    this.registry = FieldRegistry.load(opts.registry);
    this.registryHash = contentHash(opts.registry);
  }

  /** GET /no-identity/v1/offers: verifies every offer against the pinned service key; unverifiable ones are listed as rejected. */
  async listOffers(): Promise<CatalogResult> {
    const body = this.parse(CatalogResponse, await this.send("GET", "/no-identity/v1/offers"), [200]);
    if (body.service.id !== this.opts.serviceId) throw new AgentClientError("protocol_violation");
    if (body.registry.sha256 !== this.registryHash) throw new AgentClientError("registry_mismatch");
    const offers: VerifiedOffer[] = [];
    const rejected: CatalogResult["rejected"] = [];
    for (const entry of body.offers) {
      const r = await readOffer(entry.jws, { serviceId: this.opts.serviceId, serviceKeys: this.opts.serviceKeys, registry: this.registry, clock: this.opts.clock });
      if (!r.ok) rejected.push({ offer_id: entry.offer_id, code: r.code });
      else if (r.value.offer.offer_id !== entry.offer_id || r.value.offer.version !== entry.version || r.value.offer_sha256 !== entry.offer_sha256) rejected.push({ offer_id: entry.offer_id, code: "listing_mismatch" });
      else offers.push(r.value);
    }
    return { service: body.service, offers, rejected };
  }

  /**
   * Call only after the user approved `offer` (as shown by `describeOffer`) in chat. Signs the booking
   * intent for that exact offer version and creates the transaction (POST /no-identity/v1/transactions).
   */
  async authorizeAndCreate(offer: VerifiedOffer, opts: { passengerRef: string }): Promise<TransactionStatus> {
    if (offer.offer.service.id !== this.opts.serviceId) throw new AgentClientError("protocol_violation");
    const booking_intent = await authorizeBooking(offer, { agentKey: this.opts.agentKey, passengerRef: opts.passengerRef, clock: this.opts.clock });
    const res = await this.send("POST", "/no-identity/v1/transactions", CreateTransactionRequest.parse({ booking_intent }));
    const status = this.checkStatus(this.parse(TransactionStatus, res, [201]), offer);
    this.bookings.set(status.txn_id, { offer, idempotencyKey: randomToken(18) });
    return status;
  }

  /** GET /no-identity/v1/transactions/{id}, checked against the offer the user authorized. */
  async status(txnId: string, signal?: AbortSignal): Promise<TransactionStatus> {
    const b = this.booking(txnId);
    const status = this.checkStatus(this.parse(TransactionStatus, await this.send("GET", `/no-identity/v1/transactions/${txnId}`, undefined, signal), [200]), b.offer);
    if (status.txn_id !== txnId) throw new AgentClientError("protocol_violation");
    if (status.continuation) b.continuation = status.continuation;
    return status;
  }

  /**
   * Completes an identity-accepted transaction with its continuation under the booking authorization the
   * user already gave. Repeats with the same idempotency key, so retrying after a lost reply is safe.
   * `offer_changed` means the offer changed after the user approved it: show the new offer and ask again.
   */
  async complete(txnId: string, signal?: AbortSignal): Promise<z.infer<typeof CompleteResponse> | z.infer<typeof CompletePending>> {
    const b = this.booking(txnId);
    if (!b.continuation) throw new AgentClientError("not_ready");
    const res = await this.send("POST", `/no-identity/v1/transactions/${txnId}/complete`, CompleteRequest.parse({ continuation: b.continuation, idempotency_key: b.idempotencyKey }), signal);
    if (res.status === 202) {
      const p = this.parse(CompletePending, res, [202]);
      if (p.txn_id !== txnId) throw new AgentClientError("protocol_violation");
      return p;
    }
    const done = this.parse(CompleteResponse, res, [200]);
    if (done.txn_id !== txnId || !sameSet(done.identity_check.fields, b.offer.offer.required_fields)) throw new AgentClientError("protocol_violation");
    return done;
  }

  /** One step of the agent's loop: reads status and completes when ready, or retries an uncertain completion. */
  async advance(txnId: string, signal?: AbortSignal): Promise<{ state: AgentState; locator?: string; share?: TransactionStatus["share"] }> {
    const s = await this.status(txnId, signal);
    signal?.throwIfAborted();
    if (s.state === "identity_accepted" || ((s.state === "completing" || s.state === "outcome_unknown") && this.booking(txnId).continuation)) {
      const r = await this.complete(txnId, signal);
      return r.state === "completed" ? { state: "completed", locator: r.locator } : { state: r.state };
    }
    return { state: s.state, ...(s.locator ? { locator: s.locator } : {}), ...(s.share ? { share: s.share } : {}) };
  }

  /**
   * Advance immediately, then poll until completion or a state requiring the agent to stop.
   * A timeout rejects with AgentClientError("timeout"). Aborting stops the wait, not the booking.
   */
  async waitForCompletion(txnId: string, options: WaitForCompletionOptions): Promise<{ state: AgentState; locator?: string }> {
    const timeout = timerMs(options.timeoutSeconds, "timeoutSeconds");
    const interval = timerMs(options.intervalSeconds, "intervalSeconds");
    const deadline = this.opts.clock.nowMs() + timeout;
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    signal.throwIfAborted();
    let nextPoll: NodeJS.Timeout | undefined;
    const poll = async () => {
      while (this.opts.clock.nowMs() < deadline) {
        signal.throwIfAborted();
        const { state, locator } = await this.advance(txnId, signal);
        signal.throwIfAborted();
        if (state === "completed") return locator ? { state, locator } : { state };
        if (["authorization_required", "expired", "declined", "cancelled", "failed"].includes(state)) return { state };
        const remaining = deadline - this.opts.clock.nowMs();
        if (remaining <= 0) break;
        await new Promise<void>(resolve => { nextPoll = setTimeout(resolve, Math.min(interval, remaining)); });
      }
      throw new AgentClientError("timeout");
    };

    // Bound the wait even if a custom fetch ignores its signal. A late status must not start a completion.
    const timer = setTimeout(() => controller.abort(new AgentClientError("timeout")), timeout);
    let onAbort!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([poll(), interrupted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      clearTimeout(nextPoll);
    }
  }

  private booking(txnId: string): Booking {
    const b = this.bookings.get(txnId);
    if (!b || !TxnIdSchema.safeParse(txnId).success) throw new AgentClientError("unknown_transaction");
    return b;
  }

  private checkStatus(s: TransactionStatus, offer: VerifiedOffer): TransactionStatus {
    const fieldsMatch =
      s.fields.length === offer.offer.required_fields.length &&
      s.fields.every((f, i) => f.id === offer.offer.required_fields[i] && f.label === this.registry.label(f.id));
    const consistent =
      s.offer_id === offer.offer.offer_id &&
      s.offer_version === offer.offer.version &&
      s.offer_sha256 === offer.offer_sha256 &&
      fieldsMatch &&
      !!s.share === (s.state === "awaiting_approval") &&
      (!s.continuation || s.state === "identity_accepted") &&
      (!s.locator || s.state === "completed") &&
      (!s.share || new URL(s.share.url).origin === this.origin);
    if (!consistent) throw new AgentClientError("protocol_violation");
    return s;
  }

  private parse<T>(schema: z.ZodType<T>, res: { status: number; json: unknown }, okStatuses: number[]): T {
    if (!okStatuses.includes(res.status)) {
      const err = ErrorBody.safeParse(res.json);
      throw new AgentClientError(err.success ? err.data.error : "unexpected_response", res.status);
    }
    const parsed = schema.safeParse(res.json);
    if (!parsed.success) throw new AgentClientError("unexpected_response", res.status);
    return parsed.data;
  }

  private async send(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; json: unknown }> {
    const url = `${this.origin}${path}`;
    const u = new URL(url);
    if (u.origin !== this.origin || u.search || u.hash) throw new AgentClientError("origin_not_allowed");
    const text = body === undefined ? "" : JSON.stringify(body);
    const proof = await createAgentProof(this.opts.agentKey, { method, url, body: text }, this.opts.clock);
    const headers: Record<string, string> = { [AGENT_PROOF_HEADER]: proof, accept: "application/json" };
    if (method === "POST") headers["content-type"] = "application/json";
    let res: Response;
    signal?.throwIfAborted();
    try {
      res = await (this.opts.fetchImpl ?? fetch)(url, { method, headers, body: method === "POST" ? text : undefined, redirect: "manual", signal });
    } catch {
      signal?.throwIfAborted();
      throw new AgentClientError("network_error");
    }
    if (!/^application\/json\b/i.test(res.headers.get("content-type") ?? "")) {
      await res.body?.cancel();
      throw new AgentClientError("unexpected_response", res.status);
    }
    let raw: string | null;
    try {
      raw = await readCapped(res, path === "/no-identity/v1/offers" && res.status === 200 ? MAX_CATALOG_RESPONSE_BYTES : MAX_RESPONSE_BYTES);
    } catch {
      signal?.throwIfAborted();
      throw new AgentClientError("network_error");
    }
    if (raw === null) throw new AgentClientError("unexpected_response", res.status);
    try {
      return { status: res.status, json: JSON.parse(raw) };
    } catch {
      throw new AgentClientError("unexpected_response", res.status);
    }
  }
}

function timerMs(seconds: number, name: string): number {
  // Node turns an overflowing delay into a 1 ms timer.
  const ms = Math.ceil(seconds * 1000);
  if (!Number.isFinite(seconds) || ms < 1 || ms > 2_147_483_647) throw new RangeError(`${name} must be positive and fit a Node timer`);
  return ms;
}

/** The chat text for an offer the user is asked to approve: terms and field labels, no values. */
export function describeOffer(view: OfferView): string {
  const extra = Object.entries(view.extra_terms).map(([k, v]) => `\n${k.replace(/_/g, " ")}: ${v}`).join("");
  return (
    `${view.service.name}: ${view.title}\n${view.summary}\nDate: ${view.date}\nPrice: ${view.price}${extra}\n` +
    `To book, you will share from your ID, directly with ${view.service.name}: ${view.fields.join(", ")}. ` +
    `${view.service.name} keeps them for ${view.retention_days} days. Approving books this offer as shown; if it changes, I will ask again.`
  );
}

/** The chat button for the share step. Opening the link shares nothing; the service's page asks Wallet. */
export function shareButton(status: TransactionStatus): { label: string; url: string } | undefined {
  return status.state === "awaiting_approval" && status.share ? { label: status.share.label, url: status.share.url } : undefined;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
}

async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
