import { describe, expect, it } from "vitest";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, publishOffer, generateSigningKey, randomToken, type Clock } from "@no-identity/protocol";
import { AgentClient, shareButton } from "@no-identity/agent";
import { webCryptoReaderAuthSigner, type AppleWalletRequest } from "@no-identity/mdoc-request";
import { createAnnexCAdapter, createBookingService, MemoryTransactionStore, type BookingServiceConfig, type PresentationAdapter, type Reservation } from "../src/index.ts";
import { certificate, fixtureWallet, testCa } from "./wallet.ts";

const origin = "https://adapters.synthetic.example";
const values = { given_name: "Synthetic", family_name: "Passenger" };
const clock: Clock = {
  now: () => new Date("2026-06-01T00:00:00Z"),
  nowMs: () => Date.parse("2026-06-01T00:00:00Z"),
  nowSeconds: () => Date.parse("2026-06-01T00:00:00Z") / 1000,
};

async function setup() {
  const registryDocument = structuredClone(DEFAULT_FIELD_REGISTRY), registry = FieldRegistry.load(registryDocument);
  const serviceKey = await generateSigningKey(), agentKey = await generateSigningKey();
  const readerCa = await testCa(), issuerCa = await testCa(), reader = await certificate(readerCa, "Reader");
  const published = await publishOffer({
    spec: "no-identity/0.2", offer_id: "adapter-booking", version: 1, service: { id: origin, name: "Synthetic Booking" },
    title: "Adapter Booking", terms: { summary: "Synthetic only", date: "2029-02-01", price: { amount: "19.00", currency: "USD" } },
    required_fields: ["person.given_name", "person.family_name"], accepted_doc_types: [MDL], retention_days: 1, expires_at: clock.nowSeconds() + 3600,
  }, { key: serviceKey, registry, clock });
  const bookings: Reservation[] = [];
  const readerAuthSigner = webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]);
  const annex = createAnnexCAdapter({ readerAuthSigner });
  const fake: PresentationAdapter = {
    protocol: "test-fake",
    async buildRequest() {
      const nonce = randomToken();
      return { data: { nonce }, state: { nonce, serverOnly: "private-state" } };
    },
    async verify(data, state) {
      if ((data as { nonce?: unknown })?.nonce !== (state as { nonce: string }).nonce) throw new Error("bad nonce");
      return { docType: MDL, namespaces: { "org.iso.18013.5.1": values } };
    },
  };
  const config: BookingServiceConfig = {
    serviceId: origin, serviceName: "Synthetic Booking", origin,
    currentOffer: id => id === published.offer.offer_id ? published : undefined, catalogOffers: () => [published],
    registry, registryDocument, linkedAgentKeys: [agentKey.publicJwk], presentation: [annex],
    trustAnchors: { [MDL]: [new Uint8Array(issuerCa.certificate.rawData)] }, store: new MemoryTransactionStore(),
    sink: { async reserve(r) { bookings.push(r); }, async lookup(key) { return bookings.some(r => r.reservation_key === key); } },
    clock, shareTtlSeconds: 900, continuationTtlSeconds: 900,
  };
  function service(presentation = [annex]) {
    const app = createBookingService({ ...config, presentation });
    const client = new AgentClient({
      serviceId: origin, serviceKeys: [serviceKey.publicJwk], registry: registryDocument, agentKey, clock,
      fetchImpl: async (input, init) => app.request(String(input), init as RequestInit),
    });
    async function create() {
      return client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    }
    async function page(url: string) {
      const response = await app.request(url);
      expect(response.status).toBe(200);
      const markup = await response.text();
      const requests = JSON.parse(markup.match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">(.*?)<\/script>/s)![1]!) as { protocol: string; data: unknown }[];
      return { markup, requests };
    }
    async function submit(url: string, body: unknown) {
      return app.request(url + "/response", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }
    return { app, client, create, page, submit };
  }
  return { config, readerAuthSigner, annex, fake, service, bookings, wallet: await fixtureWallet(readerCa, issuerCa) };
}

describe("presentation adapters", () => {
  it("accepts either configuration style and rejects missing, both, empty and duplicate protocols", async () => {
    const { config, annex, readerAuthSigner } = await setup();
    expect(() => createBookingService(config)).not.toThrow();
    expect(() => createBookingService({ ...config, presentation: undefined, readerAuthSigner })).not.toThrow();
    for (const overrides of [
      { presentation: undefined },
      { readerAuthSigner },
      { presentation: [] },
      { presentation: [annex, { ...annex }] },
    ]) expect(() => createBookingService({ ...config, ...overrides })).toThrow("invalid service configuration");
  });

  it("accepts an http://localhost origin only in the test environment", async () => {
    const { config } = await setup();
    const at = (url: string) => ({ origin: url, serviceId: url });
    for (const url of ["http://localhost:8787", "http://localhost"]) expect(() => createBookingService({ ...config, ...at(url), environment: "test" })).not.toThrow();
    for (const overrides of [
      at("http://localhost:8787"),
      { ...at("http://localhost:8787"), environment: "production" as const },
      { ...at("http://example.com"), environment: "test" as const },
      { ...at("http://localhost.example.com"), environment: "test" as const },
      { ...at("http://127.0.0.1:8787"), environment: "test" as const },
      { origin: "http://localhost:8787", serviceId: "https://other.synthetic.example", environment: "test" as const },
    ]) expect(() => createBookingService({ ...config, ...overrides })).toThrow("invalid service configuration");
  });

  it("names the failing setting in each service configuration error", async () => {
    const { config, annex, fake, readerAuthSigner } = await setup();
    const testOnlyAdapter: PresentationAdapter = { ...fake, testOnly: true };
    const cases: [Partial<BookingServiceConfig>, string][] = [
      [{ presentation: undefined }, "invalid service configuration: set exactly one of presentation or readerAuthSigner"],
      [{ readerAuthSigner }, "invalid service configuration: set exactly one of presentation or readerAuthSigner"],
      [{ presentation: [] }, "invalid service configuration: presentation must be a non-empty array"],
      [{ presentation: "bad" as unknown as PresentationAdapter[] }, "invalid service configuration: presentation must be a non-empty array"],
      [{ presentation: [annex, { ...annex }] }, "invalid service configuration: presentation protocols must be unique"],
      [{ presentation: [testOnlyAdapter] }, 'invalid service configuration: a testOnly presentation adapter needs environment "test"'],
      [{ origin: "http://example.com", serviceId: "http://example.com" }, 'invalid service configuration: origin must be an https:// origin (or http://localhost in environment "test")'],
      [{ origin: "http://127.0.0.1:8787", serviceId: "http://127.0.0.1:8787", environment: "test" }, 'invalid service configuration: origin must be an https:// origin (or http://localhost in environment "test")'],
      [{ origin: "https://adapters.synthetic.example/path", serviceId: "https://adapters.synthetic.example/path" }, "invalid service configuration: origin must be an https:// origin with no path"],
      [{ origin: "https://adapters.synthetic.example/", serviceId: "https://adapters.synthetic.example/" }, "invalid service configuration: origin must be an https:// origin with no path"],
      [{ serviceId: "https://other.synthetic.example" }, "invalid service configuration: serviceId must equal origin"],
      [{ serviceName: "" }, "invalid service configuration: serviceName must be between 1 and 120 characters"],
      [{ serviceName: "a".repeat(121) }, "invalid service configuration: serviceName must be between 1 and 120 characters"],
      [{ shareTtlSeconds: 0 }, "invalid service configuration: shareTtlSeconds must be a positive safe integer"],
      [{ shareTtlSeconds: -1 }, "invalid service configuration: shareTtlSeconds must be a positive safe integer"],
      [{ shareTtlSeconds: 1.5 }, "invalid service configuration: shareTtlSeconds must be a positive safe integer"],
      [{ shareTtlSeconds: Number.NaN }, "invalid service configuration: shareTtlSeconds must be a positive safe integer"],
      [{ continuationTtlSeconds: 0 }, "invalid service configuration: continuationTtlSeconds must be a positive safe integer"],
      [{ continuationTtlSeconds: -5 }, "invalid service configuration: continuationTtlSeconds must be a positive safe integer"],
      [{ continuationTtlSeconds: 1.5 }, "invalid service configuration: continuationTtlSeconds must be a positive safe integer"],
      [{ continuationTtlSeconds: Number.POSITIVE_INFINITY }, "invalid service configuration: continuationTtlSeconds must be a positive safe integer"],
    ];
    for (const [overrides, message] of cases) {
      expect(() => createBookingService({ ...config, ...overrides })).toThrow(message);
    }
  });

  it("completes the agent-to-share-to-complete flow with explicit Annex C configuration", async () => {
    const h = await setup(), s = h.service();
    const created = await s.create(), url = shareButton(created)!.url;
    const view = await s.page(url);
    expect(view.requests.map(r => r.protocol)).toEqual(["org-iso-mdoc"]);
    const submission = await h.wallet(view.requests[0] as AppleWalletRequest["digital"], origin, { values });
    expect((await s.submit(url, submission)).status).toBe(200);
    expect((await s.client.advance(created.txn_id)).state).toBe("completed");
    expect(h.bookings[0]!.passenger).toEqual({ "person.given_name": values.given_name, "person.family_name": values.family_name });
  });

  it("offers adapters in configured order and completes through the second adapter", async () => {
    const h = await setup(), s = h.service([h.annex, h.fake]);
    const created = await s.create(), url = shareButton(created)!.url;
    const view = await s.page(url);
    expect(view.requests.map(r => r.protocol)).toEqual(["org-iso-mdoc", "test-fake"]);
    expect(view.markup).toContain("Verify with digital ID");
    expect(view.markup).toContain('digital:{requests}');
    expect(view.markup).not.toContain("private-state");
    expect((await s.submit(url, view.requests[1])).status).toBe(200);
    expect((await s.client.advance(created.txn_id)).state).toBe("completed");
    expect(h.bookings).toHaveLength(1);
  });

  it("rejects protocols not offered for this view", async () => {
    const h = await setup(), s = h.service();
    const created = await s.create(), url = shareButton(created)!.url;
    await s.page(url);
    const response = await s.submit(url, { protocol: h.fake.protocol, data: {} });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_response" });
    expect((await s.client.status(created.txn_id)).state).toBe("awaiting_approval");
  });

  it("rejects responses from an earlier view after a newer view", async () => {
    const h = await setup(), s = h.service([h.annex, h.fake]);
    const created = await s.create(), url = shareButton(created)!.url;
    const old = await s.page(url), latest = await s.page(url);
    const oldApple = await h.wallet(old.requests[0] as AppleWalletRequest["digital"], origin, { values });
    for (const submission of [old.requests[1], oldApple]) {
      const response = await s.submit(url, submission);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_response" });
    }
    expect((await s.submit(url, latest.requests[1])).status).toBe(200);
  });

  it("normalizes malformed envelopes and adapter failures without accepting identity", async () => {
    const h = await setup(), s = h.service([h.fake]);
    const created = await s.create(), url = shareButton(created)!.url;
    await s.page(url);
    for (const body of [{}, { protocol: 1, data: {} }, { protocol: "test-fake", data: {}, extra: true }, { protocol: "test-fake", data: {} }]) {
      const response = await s.submit(url, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_response" });
    }
    expect((await s.client.status(created.txn_id)).state).toBe("awaiting_approval");
    expect(h.bookings).toEqual([]);
  });
});
