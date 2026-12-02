import assert from "node:assert/strict";
import { AgentClient, describeOffer, shareButton } from "@no-identity/agent";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, publishOffer, AdjustableClock, generateSigningKey, randomToken } from "@no-identity/protocol";
import { createBookingService, MemoryTransactionStore } from "@no-identity/booking-provider";
import { webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
import { verifyDeviceResponse } from "@no-identity/mdoc-verifier";

const clock = new AdjustableClock();
const agentKey = await generateSigningKey();
const registryDocument = DEFAULT_FIELD_REGISTRY;

/** @param {{ origin: string, title: string, field: string, identity: string, price: string }} config */
async function createProvider({ origin, title, field, identity, price }) {
  const signingKey = await generateSigningKey();
  const registry = FieldRegistry.load(registryDocument);
  const [element] = registry.elementsFor(field, MDL) ?? [];
  assert.ok(element);
  const offer = await publishOffer({
    spec: "no-identity/0.2", offer_id: "synthetic-trip", version: 1,
    service: { id: origin, name: title },
    title, terms: { summary: "Synthetic reservation", date: "2030-03-01", price: { amount: price, currency: "CAD" } },
    required_fields: [field], accepted_doc_types: [MDL],
    retention_days: 0, expires_at: clock.nowSeconds() + 600,
  }, { key: signingKey, registry, clock });

  // This stub tests routing and consent only. It does not verify any credential.
  /** @type {import("@no-identity/booking-provider").PresentationAdapter} */
  const adapter = {
    protocol: "synthetic-local-only",
    testOnly: true,
    async buildRequest() {
      const challenge = randomToken();
      return { data: challenge, state: challenge };
    },
    async verify(data, challenge) {
      assert.equal(data, challenge);
      return { docType: MDL, namespaces: { [element.namespace]: { [element.element]: identity } } };
    },
  };

  /** @type {Map<string, import("@no-identity/booking-provider").Reservation>} */
  const reservations = new Map();
  const app = createBookingService({
    serviceId: origin, origin, serviceName: title,
    catalogOffers: () => [offer], currentOffer: id => id === offer.offer.offer_id ? offer : undefined,
    registry, registryDocument, linkedAgentKeys: [agentKey.publicJwk],
    presentation: [adapter], trustAnchors: {}, environment: "test",
    clock, store: new MemoryTransactionStore(), shareTtlSeconds: 120, continuationTtlSeconds: 120,
    sink: {
      async reserve(reservation) {
        if (!reservations.has(reservation.reservation_key)) reservations.set(reservation.reservation_key, reservation);
      },
      async lookup(key) { return reservations.has(key); },
    },
  });

  /** @type {string[]} */
  const agentResponses = [];
  /** @type {typeof fetch} */
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin);
    assert.ok(!url.pathname.startsWith("/no-identity/v1/share/"));
    const response = await app.request(url.href, init);
    agentResponses.push(await response.clone().text());
    return response;
  };

  return {
    agentOptions: { serviceId: origin, serviceKeys: [signingKey.publicJwk], registry: registryDocument, agentKey, clock, fetchImpl },
    reservations, agentResponses,
    // Represents a separate wallet interaction. No agent transport handles this request.
    async walletApproves(/** @type {string} */ shareUrl) {
      assert.equal(new URL(shareUrl).origin, origin);
      const page = await app.request(shareUrl);
      assert.equal(page.status, 200);
      const marker = (await page.text()).match(/<script id="wallet-request"[^>]*>(.*?)<\/script>/s);
      assert.ok(marker);
      const [walletResponse] = JSON.parse(marker[1]);
      const response = await app.request(shareUrl + "/response", {
        method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(walletResponse),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { state: "identity_accepted" });
    },
  };
}

/** @param {import("@no-identity/agent").ClientOptions} options */
async function startBooking(options) {
  const agent = new AgentClient(options);
  const { offers, rejected } = await agent.listOffers();
  assert.deepEqual(rejected, []);
  const [offer] = offers;
  assert.ok(offer);
  console.log(describeOffer(offer.view));
  // This example simulates chat approval. A real agent must ask first.
  const created = await agent.authorizeAndCreate(offer, { passengerRef: "opaque-demo-passenger" });
  const share = shareButton(created);
  assert.ok(share);
  return { agent, txnId: created.txn_id, shareUrl: share.url };
}

const fixtures = [
  { origin: "https://rail.synthetic.example", title: "Example Rail", field: "person.given_name", identity: "Private given canary", price: "27.00" },
  { origin: "https://lodge.synthetic.example", title: "Example Lodge", field: "person.family_name", identity: "Private family canary", price: "83.00" },
];
const providers = await Promise.all(fixtures.map(createProvider));
for (const [index, provider] of providers.entries()) {
  const fixture = fixtures[index];
  const { agent, txnId, shareUrl } = await startBooking(provider.agentOptions);
  assert.equal((await agent.advance(txnId)).state, "awaiting_approval");
  await provider.walletApproves(shareUrl);
  assert.equal(provider.reservations.size, 0, "wallet approval alone does not book");
  const completed = await agent.advance(txnId);
  assert.equal(completed.state, "completed");
  assert.ok(completed.locator);
  assert.deepEqual(await agent.advance(txnId), completed);
  assert.equal(provider.reservations.size, 1);
  const [reservation] = provider.reservations.values();
  assert.deepEqual({ ...reservation.passenger }, { [fixture.field]: fixture.identity });
  for (const { identity } of fixtures) assert.ok(!provider.agentResponses.join("\n").includes(identity));
}

// Imports for the other two packed public entry points must also resolve.
assert.equal(typeof webCryptoReaderAuthSigner, "function");
assert.equal(typeof verifyDeviceResponse, "function");
console.log("Packed SDK walkthrough: two bookings completed, one reservation each, no identity values reached the agent.");
