import { afterEach, describe, expect, it } from "vitest";
import { Tag } from "cbor-x";
import { canonicalJson, DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, PHOTO_ID, OfferDocument, offerHash, publishOffer, createAgentProof, generateSigningKey, randomToken, sha256b64url, signJws, type PublishedOffer, type RegistryDocument, type Clock, type SigningKey } from "@no-identity/protocol";
import { authorizeBooking, readOffer } from "@no-identity/agent";
import { webCryptoReaderAuthSigner, type AppleWalletRequest } from "@no-identity/mdoc-request";
import { createBookingService, MemoryTransactionStore, type BookingSink, type Reservation } from "../src/index.ts";
import { certificate, fixtureWallet, testCa, type WalletOptions } from "./wallet.ts";
import { assertSchema } from "./schema.ts";

const ORIGIN = "https://booking.synthetic.example";
const FOREIGN = "com.synthetic.visitor.1";
const CANARIES = ["ABCD1234", "Canary Secretvalue", "1990-02-03", "ZXCV9988", "EXTRASECRET", "INVALID_123"];
const VALUES = { given_name: CANARIES[0], family_name: CANARIES[1], birth_date: new Tag(CANARIES[2], 1004), member_code: CANARIES[3], given_name_unicode: CANARIES[0], family_name_unicode: CANARIES[1] };
const observations: { bodies: unknown[]; logs: unknown[] }[] = [];
afterEach(() => {
  for (const observed of observations.splice(0)) {
    const serialized = JSON.stringify(observed);
    for (const value of CANARIES) expect(serialized).not.toContain(value);
    for (const event of observed.logs as Record<string, unknown>[]) {
      expect(Object.keys(event).filter(key => !["event", "txn_id", "code", "reason"].includes(key))).toEqual([]);
      if ("reason" in event) expect(event.reason).toMatch(/^[a-z_]+(:[a-z0-9_.+]+)?$/);
    }
  }
});
class TestClock implements Clock {
  milliseconds = Date.parse("2026-06-01T00:00:00Z");
  nowMs() { return this.milliseconds; }
  nowSeconds() { return Math.floor(this.milliseconds / 1000); }
  now() { return new Date(this.milliseconds); }
  advance(seconds: number) { this.milliseconds += seconds * 1000; }
}
class TestSink implements BookingSink {
  bookings = new Map<string, Reservation>();
  calls = 0;
  lookups = 0;
  fail: "before" | "after" | undefined;
  gate?: Promise<void>;
  async reserve(input: Reservation) {
    this.calls++;
    if (this.gate) await this.gate;
    if (this.fail === "before") { this.fail = undefined; throw new Error(CANARIES[1]); }
    if (!this.bookings.has(input.reservation_key)) this.bookings.set(input.reservation_key, structuredClone(input));
    if (this.fail === "after") { this.fail = undefined; throw new Error(CANARIES[1]); }
    return { locator: CANARIES[0], canary: CANARIES[1] };
  }
  async lookup(key: string) { this.lookups++; return this.bookings.has(key); }
}
async function setup(options: { retention?: number; foreign?: boolean; docTypes?: string[]; distinctAnchors?: boolean; longName?: boolean; continuationTtlSeconds?: number; offerLifetimeSeconds?: number } = {}) {
  const clock = new TestClock(), store = new MemoryTransactionStore(), sink = new TestSink();
  const agent = await generateSigningKey(), other = await generateSigningKey(), stranger = await generateSigningKey(), serviceKey = await generateSigningKey();
  // Intent kid is deliberately not its proof's thumbprint.
  const aliasedAgent: SigningKey = { ...agent, kid: "linked-agent-alias", publicJwk: { ...agent.publicJwk, kid: "linked-agent-alias" } };
  const readerCa = await testCa(), issuerCa = await testCa(), reader = await certificate(readerCa, "Reader");
  const registryDocument: RegistryDocument = structuredClone(DEFAULT_FIELD_REGISTRY);
  registryDocument.fields.find(f => f.id === "person.given_name")!.format = "[A-Z0-9_-]{1,100}";
  if (options.foreign) {
    for (const field of registryDocument.fields) {
      const mappings = field.elements[MDL];
      if (mappings) field.elements[FOREIGN] = mappings.map(m => ({ namespace: "com.synthetic.visitor", element: m.element }));
    }
    registryDocument.fields.push({ id: "visitor.member_code", label: "membership code", format: "[A-Z0-9]{8}", elements: { [FOREIGN]: [{ namespace: "com.synthetic.visitor", element: "member_code" }] } });
  }
  const registry = FieldRegistry.load(registryDocument);
  const offer = OfferDocument.parse({
    spec: "no-identity/0.2", offer_id: "synthetic-booking", version: 1, service: { id: ORIGIN, name: options.longName ? "N".repeat(120) : "Synthetic Booking" },
    title: "Synthetic Booking <safe>", terms: { summary: "Synthetic test only", date: "2029-02-01", price: { amount: "19.00", currency: "USD" } },
    required_fields: ["person.given_name", "person.family_name", "person.birth_date", ...(options.foreign ? ["visitor.member_code"] : [])],
    accepted_doc_types: options.docTypes ?? [options.foreign ? FOREIGN : MDL], retention_days: options.retention ?? 1, expires_at: clock.nowSeconds() + (options.offerLifetimeSeconds ?? 3600),
  });
  let current: PublishedOffer | undefined = await publishOffer(offer, { key: serviceKey, registry, clock });
  const observed = { bodies: [] as unknown[], logs: [] as unknown[] }; observations.push(observed);
  const app = createBookingService({ serviceId: ORIGIN, serviceName: offer.service.name, origin: ORIGIN,
    currentOffer: id => current?.offer.offer_id === id ? current : undefined,
    catalogOffers: () => current ? [current] : [], registry, registryDocument,
    linkedAgentKeys: [aliasedAgent.publicJwk, other.publicJwk],
    readerAuthSigner: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]),
    trustAnchors: Object.fromEntries(offer.accepted_doc_types.map(type => [type, [new Uint8Array((options.distinctAnchors && type === PHOTO_ID ? readerCa : issuerCa).certificate.rawData)]])),
    store, sink, clock, shareTtlSeconds: 900, continuationTtlSeconds: options.continuationTtlSeconds ?? 900, log: event => observed.logs.push(event),
  });
  const wallet = await fixtureWallet(readerCa, issuerCa);
  async function request(method: "GET" | "POST", path: string, body?: unknown, key: SigningKey = aliasedAgent, proofOverride?: string) {
    const raw = body === undefined ? "" : JSON.stringify(body);
    const proof = proofOverride ?? await createAgentProof(key, { method, url: ORIGIN + path.split("?")[0], body: raw }, clock);
    const response = await app.request(ORIGIN + path, { method, headers: { ...(path === "/no-identity/v1/offers" ? {} : { "agent-proof": proof }), "Content-Type": "application/json" }, ...(method === "POST" ? { body: raw } : {}) });
    const data = await response.json() as any;
    observed.bodies.push(data);
    assertSchema(response.status >= 400 ? "error" : path === "/no-identity/v1/offers" ? "catalog-response" : path.endsWith("/complete") ? response.status === 202 ? "complete-pending" : "complete-response" : "transaction-status", data);
    if (data.fields) {
      if (data.state !== "awaiting_approval") expect(data.share).toBeUndefined();
      if (data.state !== "identity_accepted") expect(data.continuation).toBeUndefined();
      if (data.state !== "completed") expect(data.locator).toBeUndefined();
    }
    return { response, data };
  }
  async function intent(key = aliasedAgent, lifetimeSeconds = 300) {
    const parsed = await readOffer(current!.jws, { serviceId: ORIGIN, serviceKeys: [serviceKey.publicJwk], registry, clock });
    if (!parsed.ok) throw new Error(parsed.code);
    return authorizeBooking(parsed.value, { agentKey: key, passengerRef: "opaque-passenger-reference", clock, lifetimeSeconds });
  }
  const create = async (key = aliasedAgent, lifetimeSeconds = 300) => request("POST", "/no-identity/v1/transactions", { booking_intent: await intent(key, lifetimeSeconds) }, key);
  async function page(share: { url: string }) {
    const response = await app.request(share.url);
    const markup = await response.text();
    const json = markup.match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">(.*?)<\/script>/s)?.[1];
    expect(response.status).toBe(200);
    expect(json).toBeDefined();
    return { response, markup, digital: JSON.parse(json!)[0] as AppleWalletRequest["digital"] };
  }
  async function submit(share: { url: string }, body: unknown, origin: string | undefined = ORIGIN) {
    const response = await app.request(share.url + "/response", { method: "POST", headers: { ...(origin === undefined ? {} : { Origin: origin }), "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (response.status >= 400) assertSchema("error", data);
    return { response, data };
  }
  const status = (id: string, key?: SigningKey) => request("GET", `/no-identity/v1/transactions/${id}`, undefined, key);
  const complete = (id: string, continuation: string, idempotency_key = "same_key_123456789", key?: SigningKey) => request("POST", `/no-identity/v1/transactions/${id}/complete`, { continuation, idempotency_key }, key);
  async function accept(walletOptions: Partial<WalletOptions> = {}, lifetime = 300, bookingIntent?: string) {
    const created = (bookingIntent ? await request("POST", "/no-identity/v1/transactions", { booking_intent: bookingIntent }) : await create(aliasedAgent, lifetime)).data;
    const view = await page(created.share);
    const disclosed = await wallet(view.digital, ORIGIN, { values: VALUES, ...walletOptions });
    const ingress = await submit(created.share, disclosed);
    expect(ingress.data).toEqual({ state: "identity_accepted" });
    const accepted = (await status(created.txn_id)).data;
    const tables = store.transaction(t => t);
    expect(JSON.stringify(tables.transactions.get(created.txn_id))).not.toContain(accepted.continuation);
    expect(JSON.stringify([...tables.secrets.values()])).not.toContain(accepted.continuation);
    return { created, accepted, disclosed, view };
  }
  return { app, agent: aliasedAgent, other, stranger, serviceKey, readerCa, issuerCa, wallet, registry, registryDocument, offer, clock, store, sink, logs: observed.logs, request, intent, create, page, submit, status, complete, accept,
    setCurrent: (value: PublishedOffer | undefined) => { current = value; }, current: () => current };
}

function intentBeyondOffer(h: Awaited<ReturnType<typeof setup>>) {
  const now = h.clock.nowSeconds();
  return signJws({ spec: "no-identity/0.2", offer_id: h.offer.offer_id, offer_sha256: h.current()!.offer_sha256, passenger_ref: "opaque-passenger-reference" }, h.agent,
    { typ: "no-identity-booking-intent+jwt", issuedAtSeconds: now, expiresAtSeconds: now + 300, audience: ORIGIN, jti: randomToken() });
}

describe("protected offline service flow", () => {
  it("catalog → create → share → wallet → acceptance → completion never exposes identity to the agent or logs", async () => {
    const h = await setup();
    const catalog = (await h.request("GET", "/no-identity/v1/offers")).data;
    expect(catalog.registry.sha256).toBe(sha256b64url(canonicalJson(h.registryDocument)));
    expect(catalog.offers).toEqual([{ offer_id: h.offer.offer_id, version: 1, offer_sha256: offerHash(h.offer), jws: h.current()!.jws }]);
    const { created, accepted, disclosed, view } = await h.accept();
    expect(created.share.label).toBe("Share ID with Synthetic Booking");
    expect(created.fields).toEqual(h.offer.required_fields.map(id => ({ id, label: h.registry.label(id) })));
    expect(accepted.share).toBeUndefined(); expect(accepted.continuation).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(h.sink.bookings.size).toBe(0);
    expect(view.markup).toContain("Synthetic Booking &lt;safe&gt;");
    expect(view.markup).toContain("2029-02-01"); expect(view.markup).toContain("19.00 USD"); expect(view.markup).toContain("Retention: 1 days");
    expect(view.response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const completed = await h.complete(created.txn_id, accepted.continuation);
    expect(completed.response.status).toBe(200);
    expect(completed.data.identity_check).toEqual({ status: "accepted", fields: h.offer.required_fields });
    expect(completed.data.locator).not.toBe(CANARIES[0]);
    expect(h.sink.bookings.size).toBe(1);
    expect(h.store.transaction(t => t.identities.has(created.txn_id))).toBe(true);
    expect([...h.sink.bookings.values()][0].passenger).toEqual({ "person.given_name": CANARIES[0], "person.family_name": CANARIES[1], "person.birth_date": CANARIES[2] });
    expect((await h.status(created.txn_id)).data).toMatchObject({ state: "completed", locator: completed.data.locator });
    expect((await h.complete(created.txn_id, accepted.continuation)).data).toEqual(completed.data);
    expect((await h.complete(created.txn_id, accepted.continuation, "different_12345678")).data).toEqual({ error: "conflict" });
    expect(h.sink.calls).toBe(1);
    expect((await h.submit(created.share, disclosed)).data).toEqual({ error: "invalid_response" });
    const publicRow = h.store.transaction(t => t.transactions.get(created.txn_id)!);
    for (const canary of CANARIES) expect(JSON.stringify(publicRow)).not.toContain(canary);
    expect(publicRow.shareHash).toBeUndefined(); expect(publicRow.request).toBeUndefined();
  });
  it("supports an extended foreign registry/docType without SDK source changes", async () => {
    const h = await setup({ foreign: true });
    await h.request("GET", "/no-identity/v1/offers");
    const { created, accepted } = await h.accept();
    expect((await h.complete(created.txn_id, accepted.continuation)).data.identity_check.fields).toContain("visitor.member_code");
    expect([...h.sink.bookings.values()][0].passenger["visitor.member_code"]).toBe(CANARIES[3]);
  });
  // The photo ID entries list alternative names and date shapes; the first readable, well-formed one supplies the field.
  const birth = () => new Tag(CANARIES[2], 1004), nestedBirth = () => new Map([["birth_date", birth()]]);
  it.each([
    ["Apple's documentation", { given_name_unicode: CANARIES[0], family_name_unicode: CANARIES[1], birth_date: nestedBirth() }],
    ["Google's photo ID pass", { given_name: CANARIES[0], family_name: CANARIES[1], birth_date: birth() }],
    ["Multipaz", { given_name: CANARIES[0], family_name: CANARIES[1], birth_date: nestedBirth() }],
  ])("books a photo ID shaped as in %s", async (_, values) => {
    const h = await setup({ docTypes: [PHOTO_ID] });
    const { created, accepted } = await h.accept({ docType: PHOTO_ID, values });
    expect((await h.complete(created.txn_id, accepted.continuation)).data.state).toBe("completed");
    expect([...h.sink.bookings.values()][0].passenger).toEqual({ "person.given_name": CANARIES[0], "person.family_name": CANARIES[1], "person.birth_date": CANARIES[2] });
  });
  it.each([
    ["the preferred element when both are well formed", { given_name_unicode: CANARIES[0], given_name: CANARIES[3] }],
    ["the alternative when the preferred one does not match the format", { given_name_unicode: CANARIES[5] + "!", given_name: CANARIES[0] }],
    ["the alternative when the preferred one cannot be read as text", { given_name_unicode: [CANARIES[3]], given_name: CANARIES[0] }],
  ])("stores %s", async (_, names) => {
    const h = await setup({ docTypes: [PHOTO_ID] });
    const { created } = await h.accept({ docType: PHOTO_ID, values: { ...names, family_name: CANARIES[1], birth_date: birth() } });
    expect(h.store.transaction(t => t.identities.get(created.txn_id))).toEqual({ "person.given_name": CANARIES[0], "person.family_name": CANARIES[1], "person.birth_date": CANARIES[2] });
  });
  it.each([
    ["missing_element:person.given_name", {}],
    ["value_type:person.given_name", { given_name_unicode: [CANARIES[0]] }],
    ["value_format:person.given_name", { given_name_unicode: CANARIES[5] + "!", given_name: CANARIES[5] + "?" }],
    ["value_format:person.given_name", { given_name_unicode: CANARIES[5] + "!", given_name: [CANARIES[0]] }],
  ])("rejects a photo ID with %s", async (reason, names) => {
    const h = await setup({ docTypes: [PHOTO_ID] });
    const created = (await h.create()).data, view = await h.page(created.share);
    const body = await h.wallet(view.digital, ORIGIN, { values: { ...names, family_name: CANARIES[1], birth_date: birth() }, docType: PHOTO_ID });
    expect((await h.submit(created.share, body)).data).toEqual({ error: "invalid_response" });
    expect(h.logs.at(-1)).toEqual({ event: "request_rejected", code: "invalid_response", reason });
    expect(h.sink.calls).toBe(0);
  });
  it("tries the next accepted docType on doctype_mismatch", async () => {
    const h = await setup({ docTypes: [PHOTO_ID, MDL] });
    const { created, accepted } = await h.accept({ docType: MDL });
    expect((await h.complete(created.txn_id, accepted.continuation)).data.state).toBe("completed");
  });
  it("supports distinct trust anchors for multiple accepted document profiles", async () => {
    const h = await setup({ docTypes: [PHOTO_ID, MDL], distinctAnchors: true });
    const { created, accepted } = await h.accept({ docType: MDL });
    expect((await h.complete(created.txn_id, accepted.continuation)).data.state).toBe("completed");
  });
  it.each(["changed", "expired", "removed"])("requires fresh authorization when the offer is %s", async reason => {
    const h = await setup(); const { created, accepted } = await h.accept();
    if (reason === "changed") {
      const offer = { ...h.offer, version: 2 };
      h.setCurrent(await publishOffer(offer, { key: h.serviceKey, registry: h.registry, clock: h.clock }));
    } else if (reason === "removed") h.setCurrent(undefined);
    else h.clock.advance(301);
    const result = await h.complete(created.txn_id, accepted.continuation);
    expect(result.response.status).toBe(409); expect(result.data).toEqual({ error: "offer_changed" });
    expect((await h.status(created.txn_id)).data.state).toBe("authorization_required"); expect(h.sink.calls).toBe(0);
  });
  it.each([60, 61])("rejects an offer at/past expiry after %i seconds even while its intent remains valid", async elapsed => {
    const h = await setup({ offerLifetimeSeconds: 60 });
    const { created, accepted } = await h.accept({}, 300, await intentBeyondOffer(h));
    h.clock.advance(elapsed);
    expect(h.store.transaction(t => t.transactions.get(created.txn_id)!.intent.expires_at)).toBeGreaterThan(h.clock.nowSeconds());
    const result = await h.complete(created.txn_id, accepted.continuation);
    expect(result.response.status).toBe(409); expect(result.data).toEqual({ error: "offer_expired" });
    expect((await h.status(created.txn_id)).data.state).toBe("authorization_required");
    expect((await h.complete(created.txn_id, accepted.continuation)).data).toEqual({ error: "offer_expired" });
    expect(h.sink.calls).toBe(0); expect(h.sink.bookings.size).toBe(0);
  });
  it("deletes retained values only for retention 0 after booking", async () => {
    const h = await setup({ retention: 0 }); const { created, accepted } = await h.accept();
    expect(h.store.transaction(t => t.identities.has(created.txn_id))).toBe(true);
    await h.complete(created.txn_id, accepted.continuation);
    expect(h.store.transaction(t => t.identities.has(created.txn_id))).toBe(false);
  });
  it("deletes identity values once a transaction can no longer book", async () => {
    const expired = await setup({ retention: 30, continuationTtlSeconds: 30 }); const first = await expired.accept(); expired.clock.advance(31);
    expect(expired.store.transaction(t => t.identities.has(first.created.txn_id))).toBe(true);
    await expired.status(first.created.txn_id);
    expect(expired.store.transaction(t => t.identities.has(first.created.txn_id))).toBe(false);
    const changed = await setup({ retention: 30 }); const second = await changed.accept();
    changed.setCurrent({ ...changed.current()!, offer_sha256: "different" });
    expect((await changed.complete(second.created.txn_id, second.accepted.continuation)).data).toEqual({ error: "offer_changed" });
    expect(changed.store.transaction(t => t.identities.has(second.created.txn_id))).toBe(false);
    expect(changed.sink.calls).toBe(0);
  });
  it("bounds long share labels and handles empty catalogs", async () => {
    const h = await setup({ longName: true });
    expect((await h.create()).data.share.label).toHaveLength(120);
    h.setCurrent(undefined);
    expect((await h.request("GET", "/no-identity/v1/offers")).data.offers).toEqual([]);
  });
});

describe("authorization boundaries", () => {
  it.each(["offer_unknown", "offer_changed", "offer_expired", "intent_invalid"])("maps %s at creation without a transaction", async code => {
    const h = await setup(); const booking_intent = await h.intent();
    if (code === "offer_unknown") h.setCurrent(undefined);
    if (code === "offer_changed") h.setCurrent({ ...h.current()!, offer_sha256: "different" });
    if (code === "offer_expired") h.setCurrent({ ...h.current()!, offer: { ...h.offer, expires_at: h.clock.nowSeconds() - 1 } });
    if (code === "intent_invalid") h.clock.advance(306);
    expect((await h.request("POST", "/no-identity/v1/transactions", { booking_intent })).data).toEqual({ error: code });
    expect(h.store.transaction(t => t.transactions.size)).toBe(0);
  });
  it("rejects unlinked agents, mismatched proof/intent keys, replayed intents and proofs", async () => {
    const h = await setup();
    expect((await h.create(h.stranger)).data).toEqual({ error: "agent_not_linked" });
    const intent = await h.intent(); const body = { booking_intent: intent };
    expect((await h.request("POST", "/no-identity/v1/transactions", body, h.other)).data).toEqual({ error: "intent_invalid" });
    expect((await h.request("POST", "/no-identity/v1/transactions", body)).response.status).toBe(201);
    expect((await h.request("POST", "/no-identity/v1/transactions", body)).data).toEqual({ error: "replayed" });
    const proof = await createAgentProof(h.agent, { method: "POST", url: ORIGIN + "/no-identity/v1/transactions", body: JSON.stringify(body) }, h.clock);
    await h.request("POST", "/no-identity/v1/transactions", body, h.agent, proof);
    expect((await h.request("POST", "/no-identity/v1/transactions", body, h.agent, proof)).data).toEqual({ error: "replayed" });
  });
  it("hides transactions from another key, rejects wrong continuations and pre-disclosure completion", async () => {
    const h = await setup(); const { created, accepted } = await h.accept();
    expect((await h.status(created.txn_id, h.other)).data).toEqual({ error: "not_found" });
    expect((await h.status("nonexistent_txn", h.other)).data).toEqual({ error: "not_found" });
    expect((await h.complete(created.txn_id, accepted.continuation, undefined, h.other)).data).toEqual({ error: "not_found" });
    expect((await h.complete(created.txn_id, "wrong_continuation_123")).data).toEqual({ error: "conflict" });
    const fresh = (await h.create()).data;
    expect((await h.complete(fresh.txn_id, "wrong_continuation_123")).data).toEqual({ error: "conflict" });
    expect(h.sink.calls).toBe(0);
  });
  it("records replays only for linked creators or transaction owners and prunes expired entries", async () => {
    const h = await setup();
    expect((await h.create(h.stranger)).response.status).toBe(403);
    expect(h.store.transaction(t => t.replays.size)).toBe(0);
    const { created, accepted } = await h.accept();
    const replays = () => h.store.transaction(t => [...t.replays]);
    const prior = replays();
    expect((await h.status(created.txn_id, h.stranger)).response.status).toBe(404);
    expect((await h.complete(created.txn_id, accepted.continuation, undefined, h.other)).response.status).toBe(404);
    expect(replays()).toEqual(prior);
    h.clock.advance(306);
    expect((await h.status(created.txn_id)).response.status).toBe(200);
    expect(replays()).toHaveLength(1);
  });
  it("rejects expired continuations without booking", async () => {
    const h = await setup({ continuationTtlSeconds: 30 }); const { created, accepted } = await h.accept(); h.clock.advance(31);
    expect((await h.complete(created.txn_id, accepted.continuation)).data).toEqual({ error: "conflict" });
    expect((await h.status(created.txn_id)).data.state).toBe("expired");
    expect(h.sink.calls).toBe(0);
  });
  it("rejects malformed and missing proofs and request bodies", async () => {
    const h = await setup();
    expect((await h.request("POST", "/no-identity/v1/transactions", {}, h.agent, "invalid")).data).toEqual({ error: "intent_invalid" });
    expect((await h.request("POST", "/no-identity/v1/transactions", {})).data).toEqual({ error: "invalid_request" });
    expect((await h.request("POST", "/no-identity/v1/transactions", { booking_intent: "a.b.c", extra: true })).data).toEqual({ error: "invalid_request" });
    const wrongBodyProof = await createAgentProof(h.agent, { method: "POST", url: ORIGIN + "/no-identity/v1/transactions", body: "different body" }, h.clock);
    expect((await h.request("POST", "/no-identity/v1/transactions", {}, h.agent, wrongBodyProof)).data).toEqual({ error: "intent_invalid" });
    const response = await h.app.request(ORIGIN + "/no-identity/v1/transactions", { method: "POST", body: "{}" });
    const data = await response.json(); assertSchema("error", data); observations[observations.length - 1].bodies.push(data);
    expect(data).toEqual({ error: "intent_invalid" });
    expect((await h.request("GET", "/no-identity/v1/offers?identity=EXTRASECRET")).data).toEqual({ error: "invalid_request" });
  });
});

describe("booking idempotency and uncertain outcomes", () => {
  it.each(["before", "after"] as const)("reconciles after offer expiry when the sink failed %s recording a booking", async failure => {
    const h = await setup({ offerLifetimeSeconds: 60 });
    const { created, accepted } = await h.accept({}, 300, await intentBeyondOffer(h));
    h.sink.fail = failure;
    expect((await h.complete(created.txn_id, accepted.continuation)).data.state).toBe("outcome_unknown");
    h.clock.advance(61);
    const result = await h.complete(created.txn_id, accepted.continuation);
    if (failure === "after") {
      expect(result.response.status).toBe(200); expect(result.data.state).toBe("completed"); expect(h.sink.bookings.size).toBe(1);
    } else {
      expect(result.response.status).toBe(409); expect(result.data).toEqual({ error: "offer_expired" });
      expect((await h.status(created.txn_id)).data.state).toBe("authorization_required"); expect(h.sink.bookings.size).toBe(0);
    }
    expect(h.sink.calls).toBe(1); expect(h.sink.lookups).toBe(1);
  });
  it.each(["before", "after"] as const)("reconciles a sink failure %s recording the booking", async failure => {
    const h = await setup(); const { created, accepted } = await h.accept(); h.sink.fail = failure;
    const first = await h.complete(created.txn_id, accepted.continuation);
    expect(first.response.status).toBe(202); expect(first.data).toEqual({ txn_id: created.txn_id, state: "outcome_unknown" });
    expect((await h.status(created.txn_id)).data.state).toBe("outcome_unknown");
    expect((await h.complete(created.txn_id, accepted.continuation, "different_12345678")).data).toEqual({ error: "conflict" });
    const result = await h.complete(created.txn_id, accepted.continuation);
    expect(result.data.state).toBe("completed"); expect(h.sink.bookings.size).toBe(1); expect(h.sink.lookups).toBe(1);
    expect(h.sink.calls).toBe(failure === "after" ? 1 : 2);
  });
  it("returns 202 completing during a concurrent reserve and never books twice", async () => {
    const h = await setup(); const { created, accepted } = await h.accept();
    let release!: () => void; h.sink.gate = new Promise<void>(resolve => { release = resolve; });
    const first = h.complete(created.txn_id, accepted.continuation);
    // Await the dispatch rather than using a time delay.
    const entered = new Promise<void>(resolve => {
      const reserve = h.sink.reserve.bind(h.sink);
      h.sink.reserve = input => { resolve(); return reserve(input); };
    });
    await entered;
    const second = await h.complete(created.txn_id, accepted.continuation);
    expect(second.response.status).toBe(202); expect(second.data.state).toBe("completing");
    release(); expect((await first).data.state).toBe("completed"); expect(h.sink.calls).toBe(1);
  });
  it("reconciles an already-booked result even if authorization subsequently expires", async () => {
    const h = await setup(); const { created, accepted } = await h.accept(); h.sink.fail = "after";
    await h.complete(created.txn_id, accepted.continuation); h.clock.advance(301);
    expect((await h.complete(created.txn_id, accepted.continuation)).data.state).toBe("completed"); expect(h.sink.calls).toBe(1);
  });
  it("does not make a new reservation after a failed attempt if authorization expires", async () => {
    const h = await setup(); const { created, accepted } = await h.accept(); h.sink.fail = "before";
    await h.complete(created.txn_id, accepted.continuation); h.clock.advance(301);
    const result = await h.complete(created.txn_id, accepted.continuation);
    expect(result.response.status).toBe(409); expect(result.data).toEqual({ error: "offer_changed" });
    expect((await h.status(created.txn_id)).data.state).toBe("authorization_required");
    expect(h.sink.calls).toBe(1); expect(h.sink.bookings.size).toBe(0); expect(h.sink.lookups).toBe(1);
  });
});

describe("wallet ingress rejection is uniform and non-mutating", () => {
  it.each(["intent expired", "offer expired", "offer withdrawn"])("rejects disclosures after authorization is lost (%s)", async reason => {
    const h = await setup(reason === "offer expired" ? { offerLifetimeSeconds: 60 } : {});
    const created = (await h.create()).data;
    const view = await h.page(created.share);
    const body = await h.wallet(view.digital, ORIGIN, { values: VALUES });
    if (reason === "offer withdrawn") h.setCurrent(undefined);
    else h.clock.advance(reason === "offer expired" ? 60 : 300);
    expect((await h.app.request(created.share.url)).status).toBe(400);
    expect((await h.submit(created.share, body)).data).toEqual({ error: "invalid_response" });
    expect((await h.status(created.txn_id)).data).toMatchObject({ state: "authorization_required" });
    expect(h.store.transaction(t => t.identities.size)).toBe(0);
    expect(h.sink.calls).toBe(0);
  });
  it.each([
    ["origin", "origin_mismatch"], ["stale", "verifier:decrypt_failed"], ["device_origin", "verifier:device_signature_invalid"], ["extra", "verifier:unrequested_element"],
    ["missing", "missing_element:person.given_name"], ["format", "value_format:person.given_name"], ["issuer", "verifier:untrusted_issuer"], ["signature", "verifier:device_signature_invalid"],
    ["malformed", "malformed_body"], ["no_request", "no_pending_request"], ["expired", "share_unavailable"],
  ])("rejects %s", async (reason, logged) => {
    const h = await setup(); const created = (await h.create()).data;
    const view = await h.page(created.share);
    const opts: WalletOptions = { values: VALUES };
    if (reason === "device_origin") opts.origin = "https://other.synthetic.example";
    if (reason === "extra") opts.extras = [{ namespace: "org.iso.18013.5.1", element: "unrequested", value: CANARIES[4] }];
    if (reason === "missing") opts.omit = ["given_name"];
    if (reason === "format") opts.values = { ...VALUES, given_name: CANARIES[5] + "!" };
    if (reason === "signature") opts.corruptSignature = true;
    const wallet = reason === "issuer" ? await fixtureWallet(h.readerCa, await testCa()) : h.wallet;
    let body: unknown = await wallet(view.digital, ORIGIN, opts);
    if (reason === "stale") await h.page(created.share);
    if (reason === "no_request") h.store.transaction(t => { delete t.transactions.get(created.txn_id)!.request; });
    if (reason === "expired") h.clock.advance(901);
    if (reason === "malformed") body = { protocol: "org-iso-mdoc", data: { response: "broken" }, extra: CANARIES[1] };
    const before = h.store.transaction(t => t.transactions.get(created.txn_id)!);
    const response = await h.submit(created.share, body, reason === "origin" ? "https://other.synthetic.example" : ORIGIN);
    expect(response.response.status).toBe(400); expect(response.data).toEqual({ error: "invalid_response" });
    expect(h.logs.at(-1)).toEqual({ event: "request_rejected", code: "invalid_response", reason: logged });
    expect(h.store.transaction(t => t.transactions.get(created.txn_id)!)).toEqual(before);
    expect(h.store.transaction(t => t.identities.size)).toBe(0); expect(h.sink.calls).toBe(0);
    expect((await h.status(created.txn_id)).data.state).toBe(reason === "expired" ? "expired" : "awaiting_approval");
  });
  it("logs one verifier code per attempted document type, in attempt order", async () => {
    const h = await setup({ docTypes: [PHOTO_ID, MDL], distinctAnchors: true }); const created = (await h.create()).data;
    const view = await h.page(created.share);
    const response = await h.submit(created.share, await h.wallet(view.digital, ORIGIN, { values: VALUES, docType: MDL, corruptSignature: true }));
    expect(response.response.status).toBe(400); expect(response.data).toEqual({ error: "invalid_response" });
    expect(h.logs.at(-1)).toEqual({ event: "request_rejected", code: "invalid_response", reason: "verifier:untrusted_issuer+device_signature_invalid" });
  });
  it("rejects page query parameters, expired links, and acceptance races", async () => {
    const h = await setup(); const created = (await h.create()).data;
    const queried = await h.app.request(created.share.url + "?x=1");
    expect(queried.status).toBe(400); expect(await queried.json()).toEqual({ error: "invalid_response" });
    const view = await h.page(created.share); const body = await h.wallet(view.digital, ORIGIN, { values: VALUES });
    const pending = h.store.transaction(t => t.transactions.get(created.txn_id)!);
    expect((pending.request!.offered[0]!.state as { recipient: CryptoKeyPair }).recipient.privateKey.extractable).toBe(false);
    expect(JSON.stringify(pending)).not.toContain(created.share.url.split("/").at(-1)!);
    const results = await Promise.all([h.submit(created.share, body), h.submit(created.share, body)]);
    expect(results.map(r => r.response.status).sort()).toEqual([200, 400]);
    expect((await h.app.request(created.share.url)).status).toBe(400);
    const next = (await h.create()).data; h.clock.advance(901);
    expect((await h.app.request(next.share.url)).status).toBe(400);
  });
  it("the fixture wallet independently rejects a request for a different page origin", async () => {
    const h = await setup(); const created = (await h.create()).data; const view = await h.page(created.share);
    await expect(h.wallet(view.digital, "https://wrong.synthetic.example", { values: VALUES })).rejects.toThrow("invalid ReaderAuth signature");
  });
});

describe("memory store transaction boundary", () => {
  it("rolls back a state transition and its associated identity write together", async () => {
    const h = await setup(); const created = (await h.create()).data;
    expect(() => h.store.transaction(t => {
      t.transactions.get(created.txn_id)!.state = "identity_accepted";
      t.identities.set(created.txn_id, { field: CANARIES[1] });
      throw new Error("rollback");
    })).toThrow("rollback");
    expect((await h.status(created.txn_id)).data.state).toBe("awaiting_approval");
    expect(h.store.transaction(t => t.identities.size)).toBe(0);
  });
  it("rolls back public, identity and secret writes together and rejects asynchronous callbacks", () => {
    const store = new MemoryTransactionStore();
    expect(() => store.transaction(t => { t.identities.set("txn", { field: CANARIES[1] }); t.secrets.set("key", "secret"); throw new Error("rollback"); })).toThrow("rollback");
    expect(store.transaction(t => [t.identities.size, t.secrets.size])).toEqual([0, 0]);
    expect(() => store.transaction(async t => { t.secrets.set("key", "secret"); })).toThrow("transaction must be synchronous");
    expect(store.transaction(t => t.secrets.size)).toBe(0);
  });
});
