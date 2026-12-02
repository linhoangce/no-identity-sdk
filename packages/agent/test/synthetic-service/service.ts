// A synthetic booking service at the documented no-identity/0.2 interface, for agent-client
// tests only. It holds synthetic identity values server-side after a simulated Wallet acceptance and
// builds every agent response from its public record. Fault and leak switches exercise the client.

import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, contentHash, generateSigningKey, publishOffer, randomToken, verifyAgentProof, verifyBookingIntent, type Clock, type PublishedOffer, type SigningKey } from "@no-identity/protocol";
import { MemoryJtis } from "../helpers.ts";

type State = "awaiting_approval" | "identity_accepted" | "completing" | "completed" | "authorization_required" | "outcome_unknown";

interface Txn {
  id: string;
  offer: PublishedOffer;
  agentKid: string;
  state: State;
  continuation?: string;
  completion?: { key: string; locator: string };
  /** Server-side only. Never serialized to an agent. */
  identity?: Record<string, string>;
}

export interface Faults {
  /** Drop the reply after committing the first completion. */
  loseFirstCompletionReply?: boolean;
  /** Put a value into the status body under an extra key. */
  leakExtraKey?: boolean;
  /** Replace a field label with an identity value. */
  leakInLabel?: boolean;
  /** Point the share link at another origin. */
  foreignShareOrigin?: boolean;
  /** Answer the catalog with a redirect. */
  redirectCatalog?: boolean;
}

export async function startSyntheticService(clock: Clock, faults: Faults = {}) {
  const id = "https://rail.synthetic.test";
  const key: SigningKey = await generateSigningKey();
  const registry = FieldRegistry.load(DEFAULT_FIELD_REGISTRY);
  const proofJtis = new MemoryJtis();
  const intentJtis = new MemoryJtis();
  const linkedAgentKeys: import("jose").JWK[] = [];
  const offers = new Map<string, PublishedOffer>();
  const txns = new Map<string, Txn>();
  const bookings: { txn: string; passenger: Record<string, string> }[] = [];

  const publish = async (offerId: string, version: number, amount: string) => {
    const p = await publishOffer(
      {
        spec: "no-identity/0.2",
        offer_id: offerId,
        version,
        service: { id, name: "Synthetic Rail" },
        title: "Overnight sleeper, synthetic",
        terms: { summary: "Two-berth cabin, test data only", date: "2031-05-02", price: { amount, currency: "EUR" }, cancellation: "Free until 24 hours before" },
        required_fields: ["person.given_name", "person.family_name", "person.birth_date"],
        accepted_doc_types: [MDL],
        retention_days: 30,
        expires_at: clock.nowSeconds() + 7200,
      },
      { key, registry, clock },
    );
    offers.set(offerId, p);
    return p;
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  const view = (t: Txn) => {
    const current = t.offer;
    const fields = current.offer.required_fields.map((f) => ({ id: f, label: registry.label(f)! }));
    if (faults.leakInLabel && t.identity) fields[0] = { ...fields[0]!, label: t.identity["person.given_name"]! };
    return {
      txn_id: t.id,
      state: t.state,
      offer_id: current.offer.offer_id,
      offer_version: current.offer.version,
      offer_sha256: current.offer_sha256,
      fields,
      ...(t.state === "awaiting_approval" ? { share: { url: `${faults.foreignShareOrigin ? "https://evil.test" : id}/no-identity/share/${t.id}`, label: "Share ID with Synthetic Rail", expires_at: clock.nowSeconds() + 900 } } : {}),
      ...(t.state === "identity_accepted" && t.continuation ? { continuation: t.continuation } : {}),
      ...(t.state === "completed" && t.completion ? { locator: t.completion.locator } : {}),
      ...(faults.leakExtraKey && t.identity ? { passenger_name: t.identity["person.family_name"] } : {}),
    };
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const req = new Request(input as string, init as RequestInit);
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.text() : "";
    if (url.origin !== id) return json(404, { error: "not_found" });
    if (url.pathname === "/no-identity/v1/offers" && req.method === "GET") {
      if (faults.redirectCatalog) return new Response(null, { status: 302, headers: { location: "https://evil.test/no-identity/v1/offers" } });
      return json(200, {
        spec: "no-identity/0.2",
        service: { id, name: "Synthetic Rail" },
        registry: { registry: "no-identity/0.2-fields", version: DEFAULT_FIELD_REGISTRY.version, sha256: contentHash(DEFAULT_FIELD_REGISTRY) },
        offers: [...offers.values()].map((o) => ({ offer_id: o.offer.offer_id, version: o.offer.version, offer_sha256: o.offer_sha256, jws: o.jws })),
      });
    }
    const proof = await verifyAgentProof(req.headers.get("agent-proof") ?? undefined, { method: req.method as "GET" | "POST", url: `${url.origin}${url.pathname}`, body }, { clock, jtis: proofJtis });
    if (!proof.ok) return json(401, { error: "invalid_request" });

    if (url.pathname === "/no-identity/v1/transactions" && req.method === "POST") {
      const parsed = JSON.parse(body) as { booking_intent?: string };
      if (Object.keys(parsed).length !== 1 || typeof parsed.booking_intent !== "string") return json(400, { error: "invalid_request" });
      const v = await verifyBookingIntent(parsed.booking_intent, { serviceId: id, linkedAgentKeys, currentOffer: (o) => offers.get(o), jtis: intentJtis, clock });
      if (!v.ok) return json(v.code === "agent_not_linked" ? 403 : 409, { error: v.code });
      if (v.intent.agent_kid !== proof.kid) return json(403, { error: "agent_not_linked" });
      const t: Txn = { id: `txn_${randomToken(12)}`, offer: offers.get(v.intent.offer_id)!, agentKid: proof.kid, state: "awaiting_approval" };
      txns.set(t.id, t);
      return json(201, view(t));
    }
    const m = /^\/no-identity\/v1\/transactions\/([A-Za-z0-9_-]+)(\/complete)?$/.exec(url.pathname);
    const t = m ? txns.get(m[1]!) : undefined;
    if (!m || !t || t.agentKid !== proof.kid) return json(404, { error: "not_found" });
    if (!m[2] && req.method === "GET") {
      if (t.state === "identity_accepted" && offers.get(t.offer.offer.offer_id)!.offer_sha256 !== t.offer.offer_sha256) t.state = "authorization_required";
      return json(200, view(t));
    }
    if (m[2] && req.method === "POST") {
      const b = JSON.parse(body) as { continuation: string; idempotency_key: string };
      if (t.completion) {
        if (b.idempotency_key !== t.completion.key) return json(409, { error: "conflict" });
        t.state = "completed";
        return json(200, { txn_id: t.id, state: "completed", locator: t.completion.locator, identity_check: { status: "accepted", fields: t.offer.offer.required_fields } });
      }
      if (t.state !== "identity_accepted" || b.continuation !== t.continuation) return json(409, { error: "conflict" });
      if (offers.get(t.offer.offer.offer_id)!.offer_sha256 !== t.offer.offer_sha256) {
        t.state = "authorization_required";
        return json(409, { error: "offer_changed" });
      }
      t.completion = { key: b.idempotency_key, locator: randomToken(6).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6).padEnd(6, "X") };
      bookings.push({ txn: t.id, passenger: { ...t.identity! } });
      if (faults.loseFirstCompletionReply && bookings.length === 1) {
        t.state = "outcome_unknown";
        throw new TypeError("connection reset");
      }
      t.state = "completed";
      return json(200, { txn_id: t.id, state: "completed", locator: t.completion.locator, identity_check: { status: "accepted", fields: t.offer.offer.required_fields } });
    }
    return json(404, { error: "not_found" });
  };

  return {
    id,
    key,
    fetchImpl,
    publish,
    bookings,
    link: (jwk: import("jose").JWK) => linkedAgentKeys.push(jwk),
    /** Stands in for the share page + verified Wallet presentation (separate workstreams). */
    acceptIdentity(txnId: string, values: Record<string, string>) {
      const t = txns.get(txnId)!;
      if (t.state !== "awaiting_approval") throw new Error(`cannot accept in ${t.state}`);
      t.identity = values;
      t.continuation = randomToken(24);
      t.state = "identity_accepted";
    },
  };
}
