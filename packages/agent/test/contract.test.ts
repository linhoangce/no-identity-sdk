import { describe, expect, it } from "vitest";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, GOOGLE_ID_PASS, MAX_INTENT_LIFETIME_SECONDS, OfferDocument, OfferRejected, PHOTO_ID, MDL, generateSigningKey, offerHash as offerHashOf, publishOffer, requestedFields, signJws, verifyBookingIntent, type PublishedOffer } from "@no-identity/protocol";
import { authorizeBooking, readOffer } from "../src/agent.ts";
import { ext202Offer } from "./fixtures/ext202.ts";
import { MemoryJtis, clock as newClock } from "./helpers.ts";

const registry = FieldRegistry.load(DEFAULT_FIELD_REGISTRY);

async function setup() {
  const clock = newClock();
  const serviceKey = await generateSigningKey();
  const agentKey = await generateSigningKey();
  const pub = await publishOffer(ext202Offer(clock.nowSeconds()), { key: serviceKey, registry, clock });
  const catalog = new Map<string, PublishedOffer>([[pub.offer.offer_id, pub]]);
  const jtis = new MemoryJtis();
  const serviceId = pub.offer.service.id;
  const verify = (token: string, keys = [agentKey.publicJwk]) =>
    verifyBookingIntent(token, { serviceId, linkedAgentKeys: keys, currentOffer: (id) => catalog.get(id), jtis, clock });
  const read = async () => {
    const r = await readOffer(pub.jws, { serviceId, serviceKeys: [serviceKey.publicJwk], registry, clock });
    if (!r.ok) throw new Error(r.code);
    return r.value;
  };
  return { clock, serviceKey, agentKey, pub, catalog, verify, read, serviceId };
}

describe("no-identity/0.2 booking authorization (EXT202 regression fixture)", () => {
  it("accepts a chat authorization for the current offer exactly once", async () => {
    const s = await setup();
    const offer = await s.read();
    expect(offer.view.fields).toEqual(["given name", "family name", "date of birth"]);
    const intent = await authorizeBooking(offer, { agentKey: s.agentKey, passengerRef: "P1", clock: s.clock });
    const first = await s.verify(intent);
    expect(first).toMatchObject({ ok: true, intent: { offer_id: "EXT202", offer_sha256: s.pub.offer_sha256, agent_kid: s.agentKey.kid } });
    expect(await s.verify(intent)).toEqual({ ok: false, code: "replayed" });
  });

  it("refuses the authorization once the offer changes, and accepts a new one for the new version", async () => {
    const s = await setup();
    const intent = await authorizeBooking(await s.read(), { agentKey: s.agentKey, passengerRef: "P1", clock: s.clock });
    const changed = { ...s.pub.offer, version: 2, terms: { ...s.pub.offer.terms, price: { amount: "275.00", currency: "EUR" } } };
    const next = await publishOffer(changed, { key: s.serviceKey, registry, clock: s.clock });
    s.catalog.set(next.offer.offer_id, next);
    expect(await s.verify(intent)).toEqual({ ok: false, code: "offer_changed" });
    const r = await readOffer(next.jws, { serviceId: s.serviceId, serviceKeys: [s.serviceKey.publicJwk], registry, clock: s.clock });
    if (!r.ok) throw new Error(r.code);
    expect((await s.verify(await authorizeBooking(r.value, { agentKey: s.agentKey, passengerRef: "P1", clock: s.clock }))).ok).toBe(true);
  });

  it("refuses unlinked agents, unknown offers, expired offers, other audiences and long-lived intents", async () => {
    const s = await setup();
    const offer = await s.read();
    const stranger = await generateSigningKey();
    expect(await s.verify(await authorizeBooking(offer, { agentKey: stranger, passengerRef: "P1", clock: s.clock }))).toEqual({ ok: false, code: "agent_not_linked" });

    const now = s.clock.nowSeconds();
    const forge = (payload: Record<string, unknown>, exp = now + 300, aud = s.serviceId) =>
      signJws({ spec: "no-identity/0.2", passenger_ref: "P1", ...payload }, s.agentKey, { typ: "no-identity-booking-intent+jwt", issuedAtSeconds: now, expiresAtSeconds: exp, audience: aud, jti: `j-${Math.random()}` });
    expect(await s.verify(await forge({ offer_id: "NOPE", offer_sha256: s.pub.offer_sha256 }))).toEqual({ ok: false, code: "offer_unknown" });
    expect(await s.verify(await forge({ offer_id: "EXT202", offer_sha256: s.pub.offer_sha256 }, now + MAX_INTENT_LIFETIME_SECONDS + 1))).toEqual({ ok: false, code: "lifetime_too_long" });
    expect(await s.verify(await forge({ offer_id: "EXT202", offer_sha256: s.pub.offer_sha256 }, now + 300, "https://other.test"))).toEqual({ ok: false, code: "intent_invalid" });
    expect(await s.verify(await forge({ offer_id: "EXT202", offer_sha256: "x".repeat(43) }))).toEqual({ ok: false, code: "offer_changed" });
    const future = await signJws({ spec: "no-identity/0.2", passenger_ref: "P1", offer_id: "EXT202", offer_sha256: s.pub.offer_sha256 }, s.agentKey, { typ: "no-identity-booking-intent+jwt", issuedAtSeconds: now + 1200, expiresAtSeconds: now + 1500, audience: s.serviceId, jti: "j-future" });
    expect(await s.verify(future)).toEqual({ ok: false, code: "intent_invalid" });
    const skewed = await signJws({ spec: "no-identity/0.2", passenger_ref: "P1", offer_id: "EXT202", offer_sha256: s.pub.offer_sha256 }, s.agentKey, { typ: "no-identity-booking-intent+jwt", issuedAtSeconds: now + 3, expiresAtSeconds: now + 3 + MAX_INTENT_LIFETIME_SECONDS, audience: s.serviceId, jti: "j-skewed" });
    expect((await s.verify(skewed)).ok).toBe(true);

    const late = await authorizeBooking(offer, { agentKey: s.agentKey, passengerRef: "P1", clock: s.clock, lifetimeSeconds: 600 });
    s.catalog.set("EXT202", { ...s.pub, offer: { ...s.pub.offer, expires_at: now + 10 } });
    s.clock.advanceSeconds(20);
    expect(await s.verify(late)).toEqual({ ok: false, code: "offer_expired" });
    await expect(authorizeBooking(offer, { agentKey: s.agentKey, passengerRef: "P1", clock: s.clock, lifetimeSeconds: 601 })).rejects.toThrow();
  });

  it("agent rejects offers that are not what the service signed", async () => {
    const s = await setup();
    const opts = { serviceId: s.serviceId, serviceKeys: [s.serviceKey.publicJwk], registry, clock: s.clock };
    const now = s.clock.nowSeconds();
    const resign = (payload: Record<string, unknown>, key = s.serviceKey, iss = s.serviceId) =>
      signJws(payload, key, { typ: "no-identity-offer+jwt", issuedAtSeconds: now, expiresAtSeconds: now + 600, issuer: iss });
    const tampered = { ...s.pub.offer, terms: { ...s.pub.offer.terms, price: { amount: "1.00", currency: "EUR" } } };
    expect(await readOffer(await resign({ spec: "no-identity/0.2", offer: tampered, offer_sha256: s.pub.offer_sha256 }), opts)).toEqual({ ok: false, code: "hash_mismatch" });
    const other = await generateSigningKey();
    expect(await readOffer(await resign({ spec: "no-identity/0.2", offer: s.pub.offer, offer_sha256: s.pub.offer_sha256 }, other), opts)).toEqual({ ok: false, code: "offer_invalid" });
    expect(await readOffer(s.pub.jws, { ...opts, serviceId: "https://impostor.test" })).toEqual({ ok: false, code: "offer_invalid" });
    const expiring = await resign({ spec: "no-identity/0.2", offer: { ...s.pub.offer, expires_at: now }, offer_sha256: offerHashOf({ ...s.pub.offer, expires_at: now }) });
    expect(await readOffer(expiring, opts)).toEqual({ ok: false, code: "offer_expired" });
    const unknownField = { ...s.pub.offer, required_fields: ["person.shoe_size"] };
    const { offerHash } = await import("@no-identity/protocol");
    expect(await readOffer(await resign({ spec: "no-identity/0.2", offer: unknownField, offer_sha256: offerHash(unknownField) }), opts)).toEqual({ ok: false, code: "unknown_field" });
  });

  it("service refuses to publish offers no accepted document can satisfy", async () => {
    const s = await setup();
    const base = ext202Offer(s.clock.nowSeconds());
    const pub = (o: unknown) => publishOffer(o, { key: s.serviceKey, registry, clock: s.clock });
    await expect(pub({ ...base, required_fields: ["person.shoe_size"] })).rejects.toThrow(/unknown_field:person.shoe_size/);
    await expect(pub({ ...base, required_fields: ["document.passport_number"], accepted_doc_types: [MDL] })).rejects.toThrow(/unmapped_field:document.passport_number/);
    await expect(pub({ ...base, required_fields: ["document.driving_licence_number"], accepted_doc_types: [PHOTO_ID] })).rejects.toThrow(OfferRejected);
    await expect(pub({ ...base, expires_at: s.clock.nowSeconds() - 1 })).rejects.toThrow(/expired/);
    await expect(pub({ ...base, surprise: true })).rejects.toThrow(/invalid offer document/);
  });

  it("maps required fields to the alternative mdoc elements of the presented document type", async () => {
    const s = await setup();
    const element = (name: string) => ({ namespace: "org.iso.23220.1", element: name });
    const annexC = (name: string) => ({ ...element(name), protocols: ["org-iso-mdoc"] });
    const birth = { field: "person.birth_date", sources: [element("birth_date"), { ...element("birth_date"), path: ["birth_date"] }], elements: [element("birth_date")] };
    expect(requestedFields(s.pub.offer, registry, PHOTO_ID, "org-iso-mdoc")).toEqual([
      { field: "person.given_name", sources: [annexC("given_name_unicode"), element("given_name")], elements: [element("given_name_unicode"), element("given_name")] },
      { field: "person.family_name", sources: [annexC("family_name_unicode"), element("family_name")], elements: [element("family_name_unicode"), element("family_name")] },
      birth,
    ]);
    expect(requestedFields(s.pub.offer, registry, PHOTO_ID, "openid4vp-v1-signed")).toEqual([
      { field: "person.given_name", sources: [element("given_name")], elements: [element("given_name")] },
      { field: "person.family_name", sources: [element("family_name")], elements: [element("family_name")] },
      birth,
    ]);
    expect(requestedFields(s.pub.offer, registry, PHOTO_ID).map(f => f.elements.length)).toEqual([2, 2, 1]);
    expect(() => requestedFields(s.pub.offer, registry, "org.example.other")).toThrow(OfferRejected);
  });

  it("loads paths into element values and refuses malformed alternatives", () => {
    const field = (sources: unknown[]) => ({ ...DEFAULT_FIELD_REGISTRY, fields: [{ id: "person.alias", label: "alias", format: ".+", elements: { [MDL]: sources } }] });
    const ns = "org.iso.18013.5.1";
    expect(FieldRegistry.load(field([{ namespace: ns, element: "alias" }, { namespace: ns, element: "alias", path: ["a", "b"] }])).elementsFor("person.alias", MDL)).toHaveLength(2);
    expect(() => FieldRegistry.load(field([{ namespace: ns, element: "alias" }, { namespace: ns, element: "alias" }]))).toThrow(/duplicate element source/);
    expect(() => FieldRegistry.load(field([{ namespace: ns, element: "alias", path: [] }]))).toThrow();
    expect(() => FieldRegistry.load(field([{ namespace: ns, element: "alias", path: ["a", "b", "c", "d", "e"] }]))).toThrow();
    expect(() => FieldRegistry.load(field(Array.from({ length: 9 }, (_, i) => ({ namespace: ns, element: `alias_${i}` }))))).toThrow();
    expect(() => FieldRegistry.load(field([{ namespace: ns, element: "alias", protocols: [] }]))).toThrow();
    expect(() => FieldRegistry.load(field([{ namespace: ns, element: "alias", protocols: ["org-iso-mdoc", "org-iso-mdoc"] }]))).toThrow();
  });

  it("treats a field whose sources all belong to another protocol as unmapped for that protocol", () => {
    const ns = "org.iso.18013.5.1";
    const limited = FieldRegistry.load({ ...DEFAULT_FIELD_REGISTRY, fields: [{ id: "person.alias", label: "alias", format: ".+", elements: { [MDL]: [{ namespace: ns, element: "alias", protocols: ["org-iso-mdoc"] }] } }] });
    const offer = OfferDocument.parse({ ...ext202Offer(1), required_fields: ["person.alias"], accepted_doc_types: [MDL] });
    expect(requestedFields(offer, limited, MDL, "org-iso-mdoc")).toHaveLength(1);
    expect(() => requestedFields(offer, limited, MDL, "openid4vp-v1-signed")).toThrow(/unmapped_field:person.alias/);
  });

  it("refuses an offer whose alternatives multiply beyond the limit", async () => {
    const s = await setup();
    const ns = "org.iso.18013.5.1";
    const fields = ["a", "b", "c"].map(id => ({ id: `club.${id}`, label: id, format: ".+", elements: { [MDL]: Array.from({ length: 5 }, (_, i) => ({ namespace: ns, element: `${id}_${i}` })) } }));
    const wide = FieldRegistry.load({ ...DEFAULT_FIELD_REGISTRY, fields });
    const offer = { ...ext202Offer(s.clock.nowSeconds()), required_fields: fields.map(f => f.id), accepted_doc_types: [MDL] };
    await expect(publishOffer(offer, { key: s.serviceKey, registry: wide, clock: s.clock })).rejects.toThrow(/too_many_alternatives:club.c/);
    await expect(publishOffer({ ...offer, required_fields: ["club.a", "club.b"] }, { key: s.serviceKey, registry: wide, clock: s.clock })).resolves.toBeDefined();
  });

  it("rejects duplicate accepted document types before a provider signs or an agent presents the offer", async () => {
    const s = await setup();
    const offer = { ...s.pub.offer, accepted_doc_types: [MDL, MDL] };
    await expect(publishOffer(offer, { key: s.serviceKey, registry, clock: s.clock })).rejects.toThrow(/accepted_doc_types/);
    const jws = await signJws({ spec: "no-identity/0.2", offer, offer_sha256: offerHashOf(offer) }, s.serviceKey, {
      typ: "no-identity-offer+jwt", issuedAtSeconds: s.clock.nowSeconds(), expiresAtSeconds: offer.expires_at, issuer: s.serviceId,
    });
    expect(await readOffer(jws, { serviceId: s.serviceId, serviceKeys: [s.serviceKey.publicJwk], registry, clock: s.clock })).toEqual({ ok: false, code: "offer_invalid" });
  });

  it("maps Google ID pass names, birth date and nationality, but never a document number", async () => {
    const s = await setup();
    const offer = { ...s.pub.offer, required_fields: ["person.given_name", "person.family_name", "person.birth_date", "person.nationality"], accepted_doc_types: [GOOGLE_ID_PASS, PHOTO_ID] };
    expect(requestedFields(offer, registry, GOOGLE_ID_PASS)).toEqual(
      ["given_name", "family_name", "birth_date", "nationality"].map((element, i) => ({ field: offer.required_fields[i], sources: [{ namespace: "org.iso.18013.5.1", element }], elements: [{ namespace: "org.iso.18013.5.1", element }] })),
    );
    const base = ext202Offer(s.clock.nowSeconds());
    const pub = (o: unknown) => publishOffer(o, { key: s.serviceKey, registry, clock: s.clock });
    for (const field of ["document.passport_number", "document.driving_licence_number"])
      await expect(pub({ ...base, required_fields: [field], accepted_doc_types: [GOOGLE_ID_PASS] })).rejects.toThrow(new RegExp(`unmapped_field:${field}`));
  });
});
