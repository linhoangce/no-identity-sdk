// End to end: the personal-agent client (AgentClient) against the booking service,
// with the synthetic fixture wallet standing in for Apple Wallet on the service's share page. The
// offer, its terms, a registry field and a document type are generated here and exist in no fixture.
// Every byte the agent receives is scanned for the synthetic identity values.

import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Tag } from "cbor-x";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, publishOffer, generateSigningKey, type PublishedOffer, type RegistryDocument, type Clock } from "@no-identity/protocol";
import { AgentClient, describeOffer, shareButton } from "@no-identity/agent";
import { webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
import { createBookingService, MemoryTransactionStore, type BookingSink, type Reservation } from "../src/index.ts";
import { certificate, fixtureWallet, testCa } from "./wallet.ts";

const rand = (n: number) => randomBytes(n).toString("hex");
const IDENTITY = { given: "Quorvandel", family: "Vexmirtha", birth: "1987-02-27", member: `QZ${rand(3).toUpperCase()}` };
const CANARIES = [IDENTITY.given, IDENTITY.family, IDENTITY.birth, "19870227", IDENTITY.member];

class FixedClock implements Clock {
  ms = Date.parse("2026-06-01T00:00:00Z");
  nowMs() { return this.ms; }
  nowSeconds() { return Math.floor(this.ms / 1000); }
  now() { return new Date(this.ms); }
}
class Sink implements BookingSink {
  bookings: Reservation[] = [];
  async reserve(r: Reservation) { if (!this.bookings.some(b => b.reservation_key === r.reservation_key)) this.bookings.push(structuredClone(r)); return {}; }
  async lookup(key: string) { return this.bookings.some(b => b.reservation_key === key); }
}

async function setup() {
  const clock = new FixedClock(), sink = new Sink();
  const origin = `https://svc-${rand(4)}.synthetic.example`;
  const docType = `org.synthetic.${rand(3)}.pass.1`, ns = `org.synthetic.${rand(3)}`, memberField = `membership.code_${rand(2)}`;
  const registryDocument: RegistryDocument = structuredClone(DEFAULT_FIELD_REGISTRY);
  registryDocument.version = 7;
  for (const f of registryDocument.fields) {
    const m = f.elements[MDL];
    if (m && ["person.given_name", "person.family_name", "person.birth_date"].includes(f.id)) f.elements[docType] = m.map(e => ({ namespace: ns, element: e.element }));
  }
  registryDocument.fields.push({ id: memberField, label: "membership code", format: "[A-Z0-9]{8}", elements: { [docType]: [{ namespace: ns, element: "member_code" }] } });
  const registry = FieldRegistry.load(registryDocument);
  const serviceKey = await generateSigningKey(), agentKey = await generateSigningKey();
  const readerCa = await testCa(), issuerCa = await testCa(), reader = await certificate(readerCa, "Reader");
  let current: PublishedOffer = await publishOffer({
    spec: "no-identity/0.2", offer_id: `ferry-${rand(4)}`, version: 1, service: { id: origin, name: `Harbour Ferries ${rand(2)}` },
    title: `Ferry crossing ${rand(2)}`, terms: { summary: "Cabin for two, synthetic test only", date: "2029-07-14", price: { amount: "64.50", currency: "CAD" }, boarding: "Gate closes 30 minutes before departure" },
    required_fields: ["person.given_name", "person.family_name", "person.birth_date", memberField], accepted_doc_types: [docType], retention_days: 14, expires_at: clock.nowSeconds() + 3600,
  }, { key: serviceKey, registry, clock });
  const app = createBookingService({
    serviceId: origin, serviceName: current.offer.service.name, origin,
    currentOffer: id => current.offer.offer_id === id ? current : undefined, catalogOffers: () => [current],
    registry, registryDocument, linkedAgentKeys: [agentKey.publicJwk],
    readerAuthSigner: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]),
    trustAnchors: { [docType]: [new Uint8Array(issuerCa.certificate.rawData)] },
    store: new MemoryTransactionStore(), sink, clock, shareTtlSeconds: 900, continuationTtlSeconds: 900,
  });
  const received: string[] = [];
  const agentFetch: typeof fetch = async (input, init) => {
    const res = await app.request(String(input), init as RequestInit);
    received.push(await res.clone().text());
    return res;
  };
  const client = new AgentClient({ serviceId: origin, serviceKeys: [serviceKey.publicJwk], registry: registryDocument, agentKey, clock, fetchImpl: agentFetch });
  const wallet = await fixtureWallet(readerCa, issuerCa);
  /** The user's browser and wallet: open the share page, press the button, post the wallet's result. */
  async function userSharesId(shareUrl: string) {
    const page = await (await app.request(shareUrl)).text();
    const json = /<script id="wallet-request" type="application\/json" nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page)![1]!;
    const submission = await wallet(JSON.parse(json)[0], origin, { values: { given_name: IDENTITY.given, family_name: IDENTITY.family, birth_date: new Tag(IDENTITY.birth, 1004), member_code: IDENTITY.member } });
    return app.request(`${shareUrl}/response`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(submission) });
  }
  const republish = async (amount: string) => {
    current = await publishOffer({ ...current.offer, version: current.offer.version + 1, terms: { ...current.offer.terms, price: { amount, currency: "CAD" } } }, { key: serviceKey, registry, clock });
  };
  return { client, sink, received, userSharesId, republish, memberField };
}

const expectNoIdentity = (received: string[], ...held: unknown[]) => {
  const all = [...received, ...held.map(h => JSON.stringify(h))].join("\n");
  for (const c of CANARIES) expect(all).not.toContain(c);
};

describe("AgentClient against the no-identity/0.2 booking service", () => {
  it("books a service-defined, non-fixture offer from chat approval to completion; the agent receives no identity values", async () => {
    const { client, sink, received, userSharesId, memberField } = await setup();
    const catalog = await client.listOffers();
    expect(catalog.rejected).toEqual([]);
    const offer = catalog.offers[0]!;
    expect(describeOffer(offer.view)).toContain("membership code");
    const created = await client.authorizeAndCreate(offer, { passengerRef: "P1" });
    const button = shareButton(created)!;
    expect(button.label).toBe(`Share ID with ${offer.view.service.name}`);
    expect((await client.advance(created.txn_id)).state).toBe("awaiting_approval");

    expect((await userSharesId(button.url)).status).toBe(200);
    const done = await client.advance(created.txn_id);
    expect(done.state).toBe("completed");
    expect(done.locator).toMatch(/^[A-Z0-9]{4,12}$/);
    expect(await client.advance(created.txn_id)).toEqual({ state: "completed", locator: done.locator });

    expect(sink.bookings).toHaveLength(1);
    expect(sink.bookings[0]!.passenger).toEqual({ "person.given_name": IDENTITY.given, "person.family_name": IDENTITY.family, "person.birth_date": IDENTITY.birth, [memberField]: IDENTITY.member });
    expectNoIdentity(received, catalog, created, done);
  });

  it("does not book when the service changes the offer after the user approved it", async () => {
    const { client, sink, received, userSharesId, republish } = await setup();
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    expect((await userSharesId(shareButton(created)!.url)).status).toBe(200);
    expect((await client.status(created.txn_id)).state).toBe("identity_accepted");
    await republish("89.00");
    await expect(client.complete(created.txn_id)).rejects.toMatchObject({ code: "offer_changed" });
    expect(await client.advance(created.txn_id)).toEqual({ state: "authorization_required" });
    expect(sink.bookings).toEqual([]);
    expect((await client.listOffers()).offers[0]!.view.price).toBe("89.00 CAD");
    expectNoIdentity(received);
  });
});
