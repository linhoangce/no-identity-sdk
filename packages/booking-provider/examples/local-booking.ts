import assert from "node:assert/strict";
import { AgentClient, describeOffer, shareButton } from "@no-identity/agent";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, publishOffer, AdjustableClock, generateSigningKey } from "@no-identity/protocol";
import { createBookingService, MemoryTransactionStore, type Reservation } from "@no-identity/booking-provider";
import { webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
import { certificate, fixtureWallet, testCa } from "../test/wallet.ts";

const origin = "https://rail.synthetic.example";
const clock = new AdjustableClock();
const registryDocument = DEFAULT_FIELD_REGISTRY;
const registry = FieldRegistry.load(registryDocument);
const [providerKey, agentKey, readerCa, issuerCa] = await Promise.all([
  generateSigningKey(), generateSigningKey(), testCa(), testCa(),
]);
const reader = await certificate(readerCa, "Synthetic reader");
const signedOffer = await publishOffer({
  spec: "no-identity/0.2",
  offer_id: "local-rail",
  version: 1,
  service: { id: origin, name: "Example Rail" },
  title: "Example rail journey",
  terms: { summary: "Synthetic rail ticket", date: "2030-04-09", price: { amount: "27.00", currency: "CAD" } },
  required_fields: ["person.given_name"],
  accepted_doc_types: [MDL],
  retention_days: 0,
  expires_at: clock.nowSeconds() + 3600,
}, { key: providerKey, registry, clock });

const reservations = new Map<string, Reservation>();
const app = createBookingService({
  serviceId: origin,
  serviceName: signedOffer.offer.service.name,
  origin,
  registry,
  registryDocument,
  currentOffer: id => id === signedOffer.offer.offer_id ? signedOffer : undefined,
  catalogOffers: () => [signedOffer],
  linkedAgentKeys: [agentKey.publicJwk],
  readerAuthSigner: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]),
  environment: "test",
  trustAnchors: { [MDL]: [new Uint8Array(issuerCa.certificate.rawData)] },
  store: new MemoryTransactionStore(),
  sink: {
    async reserve(reservation) {
      if (!reservations.has(reservation.reservation_key)) reservations.set(reservation.reservation_key, reservation);
    },
    async lookup(key) { return reservations.has(key); },
  },
  clock,
  shareTtlSeconds: 300,
  continuationTtlSeconds: 300,
});

const received: string[] = [];
const agent = new AgentClient({
  serviceId: origin, serviceKeys: [providerKey.publicJwk], registry: registryDocument, agentKey, clock,
  fetchImpl: async (input, init) => {
    const url = String(input);
    assert.equal(new URL(url).origin, origin);
    const response = await app.request(url, init as RequestInit);
    received.push(url, JSON.stringify([...response.headers]), await response.clone().text());
    return response;
  },
});
const { offers: [offer] } = await agent.listOffers();
assert(offer);
console.log(describeOffer(offer.view));

// The synthetic traveler approves exactly this offer in place of a chat client.
const created = await agent.authorizeAndCreate(offer, { passengerRef: "synthetic-traveler" });
const button = shareButton(created);
assert(button);

// The browser and fixture wallet talk to the provider, not the agent.
const page = await app.request(button.url);
assert.equal(page.status, 200);
const requestJson = (await page.text()).match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
assert(requestJson);
const wallet = await fixtureWallet(readerCa, issuerCa);
const testName = "Synthetic Canary";
const submission = await wallet(JSON.parse(requestJson)[0], origin, { values: { given_name: testName }, validUntil: new Date(clock.nowMs() + 365 * 24 * 3600 * 1000) });
const accepted = await app.request(button.url + "/response", {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify(submission),
});
assert.equal(accepted.status, 200);

const done = await agent.advance(created.txn_id);
assert.equal(done.state, "completed");
assert(done.locator);
assert.deepEqual(await agent.advance(created.txn_id), done);
assert.equal(reservations.size, 1);
assert.deepEqual([...reservations.values()][0]?.passenger, { "person.given_name": testName });
assert(!received.join("\n").includes(testName));
console.log(`Synthetic booking completed (${done.locator}); no identity values reached the agent.`);
