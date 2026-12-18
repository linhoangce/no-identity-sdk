import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, publishOffer, createAgentProof, generateSigningKey, type Clock } from "@no-identity/protocol";
import { authorizeBooking, AgentClient, readOffer, shareButton } from "@no-identity/agent";
import { webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
import { encryptJson, fixtureWallet as googleWallet, type WalletMutation } from "../../mdoc-verifier/test/openid4vp-wallet.ts";
import { synthetic } from "../../mdoc-verifier/test/synthetic.ts";
import { certificate, crypto, fixtureWallet, testCa, utopiaShapedCa, type WalletOptions } from "./wallet.ts";
import { createAnnexCAdapter, createBookingService, createOpenId4VpAdapter, MemoryTransactionStore, type Reservation } from "@no-identity/booking-provider";

const clock: Clock = {
  now: () => new Date("2026-06-01T00:00:00Z"),
  nowMs: () => Date.parse("2026-06-01T00:00:00Z"),
  nowSeconds: () => Date.parse("2026-06-01T00:00:00Z") / 1000,
};
const canaries = ["SYNTHETIC given_name", "SYNTHETIC family_name", "SYNTHETIC unrequested_canary"];
const captures: string[][] = [];
afterEach(() => {
  for (const capture of captures.splice(0)) for (const value of canaries) expect(capture.join("\n")).not.toContain(value);
});
type Profile = "gw" | "apple";

async function setup(profile: Profile, direct = false) {
  const sharedCa = await testCa(), sharedReader = await certificate(sharedCa, "Reader");
  const sharedSigner = webCryptoReaderAuthSigner(sharedReader.keys.privateKey, [new Uint8Array(sharedReader.cert.rawData)]);
  const received: string[] = [];
  captures.push(received);
  const services = await Promise.all([0, 1].map(async index => {
    const origin = `https://s${index + 1}-${randomBytes(4).toString("hex")}.synthetic.example`;
    const docType = index ? "org.iso.23220.photoid.1" : MDL;
    const registryDocument = structuredClone(DEFAULT_FIELD_REGISTRY);
    for (const field of registryDocument.fields) {
      if (field.elements[MDL]) field.elements[docType] = structuredClone(field.elements[MDL]);
      if (["person.given_name", "person.family_name"].includes(field.id)) field.format = "[A-Za-z_ ]{1,100}";
    }
    const registry = FieldRegistry.load(registryDocument);
    let serviceKey = await generateSigningKey();
    const agentKey = await generateSigningKey(), source = await synthetic();
    const readerCa = await testCa(), issuerCa = await testCa(), reader = await certificate(readerCa, "Reader");
    const signer = webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]);
    let current = await publishOffer({
      spec: "no-identity/0.2", offer_id: "trip-" + randomBytes(5).toString("hex"), version: 1,
      service: { id: origin, name: `Synthetic service ${index + 1}` }, title: `Crossing ${index + 1}`,
      terms: { summary: `Synthetic cabin ${index + 1}`, date: "2029-05-01", price: { amount: index ? "42.00" : "27.00", currency: "CAD" } },
      required_fields: index ? ["person.given_name", "person.family_name"] : ["person.given_name"],
      accepted_doc_types: [docType], retention_days: index ? 7 : 0, expires_at: clock.nowSeconds() + 3600,
    }, { key: serviceKey, registry, clock });
    const store = new MemoryTransactionStore(), bookings: Reservation[] = [], logs: string[] = [];
    captures.push(logs);
    const config = {
      serviceId: origin, serviceName: current.offer.service.name, origin, registry, registryDocument,
      currentOffer: (id: string) => id === current.offer.offer_id ? current : undefined,
      catalogOffers: () => [current], linkedAgentKeys: [agentKey.publicJwk],
      presentation: [profile === "gw"
        ? createOpenId4VpAdapter({ signer: direct ? signer : sharedSigner, trustMode: direct ? "google-direct-rp" : "google-sandbox", rpMetadata: new Uint8Array([1, 2, 3]) })
        : createAnnexCAdapter({ readerAuthSigner: signer })],
      trustAnchors: { [docType]: [new Uint8Array((profile === "gw" ? source.ca.certificate : issuerCa.certificate).rawData)] },
      store, clock, shareTtlSeconds: 900, continuationTtlSeconds: 900, environment: "test" as const,
      sink: { async reserve(r: Reservation) { bookings.push(structuredClone(r)); }, async lookup(key: string) { return bookings.some(b => b.reservation_key === key); } },
      log: (event: unknown) => { logs.push(JSON.stringify(event)); },
    };
    const app = createBookingService(config), apple = await fixtureWallet(readerCa, issuerCa);
    return {
      origin, docType, registry, registryDocument, agentKey, source, readerCa, issuerCa, app, store, bookings, logs, config,
      get current() { return current; }, get serviceKey() { return serviceKey; },
      async change(rotate = false) {
        if (rotate) serviceKey = await generateSigningKey();
        current = await publishOffer({ ...current.offer, version: current.offer.version + 1, terms: { ...current.offer.terms, summary: "Changed approval required" } }, { key: serviceKey, registry, clock });
      },
      async page(url: string) {
        const response = await app.request(url);
        expect(response.status).toBe(200);
        return JSON.parse((await response.text()).match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">(.*?)<\/script>/s)![1]!)[0];
      },
      async answer(view: any, mutation: WalletMutation & Partial<WalletOptions> = {}) {
        if (profile === "gw") return { protocol: view.protocol, data: (await googleWallet(source, view.data.request, origin, mutation)).data };
        return apple(view, origin, { values: { given_name: canaries[0], family_name: canaries[1] }, ...mutation });
      },
      async submit(url: string, body: unknown) {
        return app.request(url + "/response", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      },
    };
  }));
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input), service = services.find(s => s.origin === new URL(url).origin);
    if (!service) throw new Error("Unlinked origin");
    const response = await service.app.request(url, init as RequestInit);
    received.push(url, JSON.stringify([...response.headers]), await response.clone().text());
    return response;
  };
  const agents = services.map(s => new AgentClient({ serviceId: s.origin, serviceKeys: [s.serviceKey.publicJwk], registry: s.registryDocument, agentKey: s.agentKey, clock, fetchImpl }));
  async function request(index: number, method: "GET" | "POST", path: string, body?: unknown, key = services[index]!.agentKey) {
    const url = services[index]!.origin + path, raw = body === undefined ? "" : JSON.stringify(body);
    const proof = await createAgentProof(key, { method, url, body: raw }, clock);
    return fetchImpl(url, { method, headers: { "agent-proof": proof, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: raw }) });
  }
  async function create(index: number) {
    const agent = agents[index]!;
    const created = await agent.authorizeAndCreate((await agent.listOffers()).offers[0]!, { passengerRef: "opaque-passenger" });
    return { ...created, url: shareButton(created)!.url };
  }
  async function accept(index: number, created: Awaited<ReturnType<typeof create>>) {
    const s = services[index]!;
    expect((await s.submit(created.url, await s.answer(await s.page(created.url)))).status).toBe(200);
  }
  return { services, agents, received, request, create, accept };
}

for (const profile of ["gw", "apple"] as const) describe(`[SYN] two-service ${profile}`, () => {
  it(`A1 [${profile}] one agent build books both generated catalogs with only required fields`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const c = await h.create(i); await h.accept(i, c);
      const completed = await h.agents[i]!.advance(c.txn_id);
      expect(completed.state).toBe("completed");
      expect(await h.agents[i]!.advance(c.txn_id)).toEqual(completed);
      const s = h.services[i]!;
      expect(s.bookings).toHaveLength(1);
      expect(s.bookings[0]!.offer_id).toBe(s.current.offer.offer_id);
      expect(Object.keys(s.bookings[0]!.passenger).sort()).toEqual([...s.current.offer.required_fields].sort());
      expect(s.store.transaction(t => t.identities.has(c.txn_id))).toBe(i === 1);
    }
  });
  it(`A2 [${profile}] scans every captured agent response on success and failure`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const c = await h.create(i), s = h.services[i]!;
      await s.page(c.url);
      expect((await s.submit(c.url, { protocol: "unsigned", data: { value: canaries[0] } })).status).toBe(400);
      expect((await h.agents[i]!.status(c.txn_id)).state).toBe("awaiting_approval");
      await h.accept(i, c);
      expect((await h.agents[i]!.advance(c.txn_id)).state).toBe("completed");
      expect((await h.request(i, "GET", "/no-identity/v1/transactions/unknown_txn")).status).toBe(404);
    }
    expect(h.received.length).toBeGreaterThan(20);
  });
  it(`A3 [${profile}] refuses cross-service booking intents in both directions`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const offer = (await h.agents[i]!.listOffers()).offers[0]!;
      const booking_intent = await authorizeBooking(offer, { agentKey: h.services[i]!.agentKey, passengerRef: "opaque", clock });
      expect(await (await h.request(1 - i, "POST", "/no-identity/v1/transactions", { booking_intent })).json()).toEqual({ error: "agent_not_linked" });
    }
  });
  it(`A4 [${profile}] foreign share, status, continuation and locator are unknown`, async () => {
    const h = await setup(profile), created = await Promise.all([h.create(0), h.create(1)]);
    for (const i of [0, 1]) {
      const other = 1 - i, c = created[i]!;
      const foreignShare = await h.services[other]!.app.request(h.services[other]!.origin + new URL(c.url).pathname);
      expect(await foreignShare.json()).toEqual({ error: "invalid_response" });
      expect(foreignShare.status).toBe(400);
      expect((await h.request(other, "GET", "/no-identity/v1/transactions/" + c.txn_id)).status).toBe(404);
      await h.accept(i, c);
      const accepted = await h.agents[i]!.status(c.txn_id);
      expect((await h.request(other, "POST", "/no-identity/v1/transactions/" + created[other]!.txn_id + "/complete", { continuation: accepted.continuation, idempotency_key: "synthetic_key_123456" })).status).toBe(409);
      const done = await h.agents[i]!.advance(c.txn_id);
      expect((await h.request(other, "GET", "/no-identity/v1/transactions/" + done.locator)).status).toBe(404);
    }
  });
  it(`A5 [${profile}] cross-view responses fail both ways including the shared sandbox signer`, async () => {
    const h = await setup(profile), cs = await Promise.all([h.create(0), h.create(1)]);
    const views = await Promise.all(cs.map((c, i) => h.services[i]!.page(c.url)));
    const answers = await Promise.all(views.map((v, i) => h.services[i]!.answer(v)));
    for (const i of [0, 1]) {
      expect(await (await h.services[i]!.submit(cs[i]!.url, answers[1 - i])).json()).toEqual({ error: "invalid_response" });
      expect(h.services[i]!.bookings).toEqual([]);
    }
  });
  it(`A6 [${profile}] foreign signing keys fail and S1 rotation leaves S2 usable`, async () => {
    const h = await setup(profile), [s1, s2] = h.services;
    for (const i of [0, 1]) {
      const target = h.services[i]!, foreign = h.services[1 - i]!;
      const forged = await publishOffer(target.current.offer, { key: foreign.serviceKey, registry: target.registry, clock });
      expect(await readOffer(forged.jws, { serviceId: target.origin, serviceKeys: [target.serviceKey.publicJwk], registry: target.registry, clock })).toMatchObject({ ok: false });
      const own = await h.create(i);
      expect(await (await h.request(i, "GET", "/no-identity/v1/transactions/" + own.txn_id, undefined, foreign.agentKey)).json()).toEqual({ error: "not_found" });
      const foreignIntent = await authorizeBooking((await h.agents[i]!.listOffers()).offers[0]!, { agentKey: foreign.agentKey, passengerRef: "opaque", clock });
      expect(await (await h.request(i, "POST", "/no-identity/v1/transactions", { booking_intent: foreignIntent })).json()).toEqual({ error: "agent_not_linked" });
    }
    const own = await h.create(1);
    const stableView = await s2!.page(own.url), stableAnswer = await s2!.answer(stableView);
    const beforeRotation = await h.create(0);
    const originalView = await s1!.page(beforeRotation.url);
    const rotatedCa = await testCa(), rotatedReader = await certificate(rotatedCa, "Reader");
    const rotatedSigner = webCryptoReaderAuthSigner(rotatedReader.keys.privateKey, [new Uint8Array(rotatedReader.cert.rawData)]);
    const rotatedApp = createBookingService({ ...s1!.config, presentation: [profile === "gw"
      ? createOpenId4VpAdapter({ signer: rotatedSigner, trustMode: "google-sandbox", rpMetadata: new Uint8Array([1, 2, 3]) })
      : createAnnexCAdapter({ readerAuthSigner: rotatedSigner })] });
    const rotatedPage = await rotatedApp.request(beforeRotation.url);
    expect(rotatedPage.status).toBe(200);
    const rotatedMarkup = await rotatedPage.text();
    const rotatedView = JSON.parse(rotatedMarkup.match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">(.*?)<\/script>/s)![1]!)[0];
    const original = await s1!.answer(originalView);
    expect(await (await s1!.submit(beforeRotation.url, original)).json()).toEqual({ error: "invalid_response" });
    expect(s1!.bookings).toEqual([]);
    if (profile === "gw") {
      const jar = (view: any) => JSON.parse(Buffer.from(view.data.request.split(".")[1], "base64url").toString());
      expect(jar(rotatedView).nonce).not.toBe(jar(originalView).nonce);
      expect(jar(rotatedView).client_metadata.jwks.keys[0].kid).not.toBe(jar(originalView).client_metadata.jwks.keys[0].kid);
      expect(jar(rotatedView).client_id).not.toBe(jar(originalView).client_id);
      await googleWallet(s1!.source, rotatedView.data.request, s1!.origin);
    } else {
      expect(rotatedView.data.encryptionInfo).not.toBe(originalView.data.encryptionInfo);
      await (await fixtureWallet(rotatedCa, s1!.issuerCa))(rotatedView, s1!.origin, { values: { given_name: canaries[0] } });
    }
    await s1!.change(true);
    expect((await h.agents[0]!.listOffers()).rejected).toHaveLength(1);
    expect((await rotatedApp.request(beforeRotation.url)).status).toBe(400);
    expect(await h.agents[0]!.advance(beforeRotation.txn_id)).toEqual({ state: "authorization_required" });
    expect((await s2!.submit(own.url, stableAnswer)).status).toBe(200);
    expect((await h.agents[1]!.advance(own.txn_id)).state).toBe("completed");
    const c = await h.create(1); await h.accept(1, c);
    expect((await h.agents[1]!.advance(c.txn_id)).state).toBe("completed");
  });
  if (profile === "gw") it("A6 [gw] direct-RP signers and response bindings are isolated both directions", async () => {
    const h = await setup(profile, true), cs = await Promise.all([h.create(0), h.create(1)]);
    const views = await Promise.all(cs.map((c, i) => h.services[i]!.page(c.url)));
    const wallets = await Promise.all(views.map((v, i) => googleWallet(h.services[i]!.source, v.data.request, h.services[i]!.origin)));
    expect(wallets[0]!.jar.client_id).not.toBe(wallets[1]!.jar.client_id);
    expect(wallets[0]!.jar.nonce).not.toBe(wallets[1]!.jar.nonce);
    expect(wallets[0]!.jwk.kid).not.toBe(wallets[1]!.jwk.kid);
    for (const i of [0, 1]) {
      const s = h.services[i]!;
      const response = await s.submit(cs[i]!.url, { protocol: views[i].protocol, data: wallets[1 - i]!.data });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_response" });
      expect(s.bookings).toEqual([]);
      expect((await h.agents[i]!.status(cs[i]!.txn_id)).state).toBe("awaiting_approval");
      expect((await s.submit(cs[i]!.url, { protocol: views[i].protocol, data: wallets[i]!.data })).status).toBe(200);
    }
  });
  it(`A7 [${profile}] stores, sinks and logs stay isolated without identity logs`, async () => {
    const h = await setup(profile), cs = await Promise.all([h.create(0), h.create(1)]);
    for (const i of [0, 1]) { await h.accept(i, cs[i]!); await h.agents[i]!.advance(cs[i]!.txn_id); }
    for (const i of [0, 1]) {
      const s = h.services[i]!, other = cs[1 - i]!;
      const snapshot = s.store.transaction(t => ({ transactions: [...t.transactions], identities: [...t.identities] }));
      expect(JSON.stringify([snapshot, s.logs, s.bookings])).not.toContain(other.txn_id);
      expect(JSON.stringify([snapshot, s.logs, s.bookings])).not.toContain(h.services[1 - i]!.current.offer.offer_id);
      expect(snapshot.transactions).toHaveLength(1);
      expect(s.bookings).toHaveLength(1);
    }
  });
  it(`A8 [${profile}] changed authorization books nothing and asks again at either service`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const c = await h.create(i); await h.accept(i, c); await h.agents[i]!.status(c.txn_id);
      await h.services[i]!.change();
      await expect(h.agents[i]!.complete(c.txn_id)).rejects.toMatchObject({ code: "offer_changed" });
      expect(await h.agents[i]!.advance(c.txn_id)).toEqual({ state: "authorization_required" });
      expect(h.services[i]!.bookings).toEqual([]);
    }
  });
  if (profile === "gw") it("A12 [gw] production trust rejects a Utopia-labelled synthetic IACA chain", async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const s = h.services[i]!, c = await h.create(i);
      const ca = await testCa(), reader = await certificate(ca, "Reader");
      const source = await synthetic(), utopia = await utopiaShapedCa(), issuer = await certificate(utopia, "Issuer");
      source.ca = utopia;
      source.signer = issuer.keys;
      (source.document.get("issuerSigned") as Map<string, any>).get("issuerAuth")[1] = new Map([[33, [new Uint8Array(issuer.cert.rawData), new Uint8Array(utopia.certificate.rawData)]]]);
      expect(utopia.certificate.subject).toContain("Utopia IACA");
      const production = createBookingService({ ...s.config, environment: "production", presentation: [
        createOpenId4VpAdapter({ signer: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]), trustMode: "google-direct-rp", trustAnchors: { [s.docType]: [new Uint8Array(ca.certificate.rawData)] } }),
      ], trustAnchors: { [s.docType]: [new Uint8Array(utopia.certificate.rawData)] } });
      const view = await s.page(c.url);
      const answer = { protocol: view.protocol, data: (await googleWallet(source, view.data.request, s.origin)).data };
      const response = await production.request(c.url + "/response", { method: "POST", headers: { Origin: s.origin, "Content-Type": "application/json" }, body: JSON.stringify(answer) });
      expect(await response.json()).toEqual({ error: "invalid_response" });
      expect(response.status).toBe(400);
      expect(s.bookings).toEqual([]);
      expect((await h.agents[i]!.status(c.txn_id)).state).toBe("awaiting_approval");
      const sandbox = createBookingService({ ...s.config, trustAnchors: { [s.docType]: [new Uint8Array(utopia.certificate.rawData)] } });
      const accepted = await sandbox.request(c.url + "/response", { method: "POST", headers: { Origin: s.origin, "Content-Type": "application/json" }, body: JSON.stringify(answer) });
      expect(accepted.status).toBe(200);
      expect(s.bookings).toEqual([]);
    }
  });
  if (profile === "gw") for (const invalid of ["empty", "zero", "alg-none", "bad-signature"] as const) it(`A12 [gw] rejects ${invalid} request signing at both services`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const s = h.services[i]!, c = await h.create(i);
      if (invalid === "empty" || invalid === "zero") {
        const ca = await testCa(), reader = await certificate(ca, "Reader");
        const broken = createBookingService({ ...s.config, presentation: [createOpenId4VpAdapter({
          signer: { x5chain: [new Uint8Array(reader.cert.rawData)], async sign() { return new Uint8Array(invalid === "empty" ? 0 : 64); } },
          trustMode: "google-direct-rp",
        })] });
        const response = await broken.request(c.url);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_request" });
        expect(s.store.transaction(t => t.transactions.get(c.txn_id)!.request)).toBeUndefined();
      } else {
        const view = await s.page(c.url), parts = view.data.request.split(".");
        if (invalid === "alg-none") {
          const header = JSON.parse(Buffer.from(parts[0], "base64url").toString());
          parts[0] = Buffer.from(JSON.stringify({ ...header, alg: "none" })).toString("base64url");
          parts[2] = "";
        } else {
          const signature = Buffer.from(parts[2], "base64url");
          signature[0] ^= 1;
          parts[2] = signature.toString("base64url");
        }
        const jar = parts.join(".");
        await expect(googleWallet(s.source, jar, s.origin)).rejects.toThrow();
        const response = await s.submit(c.url, { protocol: view.protocol, data: { request: jar } });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_response" });
      }
      expect((await h.agents[i]!.status(c.txn_id)).state).toBe("awaiting_approval");
      expect(s.bookings).toEqual([]);
    }
  });
  const cases = ["origin", "extra", "missing", "twoDocuments", "expired", "untrusted", "unsigned", "stale", "replay", "docType", "nonce", "encryption-key", ...(profile === "gw" ? ["thumbprint"] : ["recipient-key"])];
  for (const negative of cases) it(`A12 [${profile}] rejects ${negative} at both services without another booking`, async () => {
    const h = await setup(profile);
    for (const i of [0, 1]) {
      const s = h.services[i]!, c = await h.create(i), view = await s.page(c.url);
      const mutation: WalletMutation & Partial<WalletOptions> = {};
      if (negative === "origin") mutation.origin = h.services[1 - i]!.origin;
      if (negative === "extra") { mutation.extra = true; mutation.extras = [{ namespace: "org.iso.18013.5.1", element: "unrequested_canary", value: canaries[2] }]; }
      if (negative === "missing") { mutation.missing = true; mutation.omit = ["given_name"]; }
      if (negative === "twoDocuments") mutation.twoDocuments = true;
      if (negative === "expired") mutation.validUntil = new Date("2023-01-01");
      if (negative === "nonce") {
        if (profile === "gw") mutation.nonce = "wrong-nonce";
        else mutation.transcriptNonce = new Uint8Array(32).fill(91);
      }
      if (negative === "recipient-key" || (profile === "apple" && negative === "encryption-key")) {
        const key = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
        const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey));
        if (negative === "recipient-key") mutation.transcriptRecipientPublicKey = publicKey;
        else mutation.encryptionRecipientPublicKey = publicKey;
      }
      if (negative === "thumbprint") mutation.jwkThumbprint = new Uint8Array(32);
      if (negative === "docType") {
        if (profile === "gw") mutation.docType = "org.unoffered.document";
        else mutation.responseDocType = "org.unoffered.document";
      }
      let answer = await s.answer(view, mutation);
      if (profile === "gw" && negative === "encryption-key") {
        const wallet = await googleWallet(s.source, view.data.request, s.origin);
        const key = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
        const jwk = await crypto.subtle.exportKey("jwk", key.publicKey);
        answer = { protocol: view.protocol, data: { response: await encryptJson(wallet.json, { ...wallet.jwk, x: jwk.x, y: jwk.y }) } };
      }
      if (negative === "untrusted") {
        if (profile === "gw") answer = { protocol: view.protocol, data: (await googleWallet(h.services[1 - i]!.source, view.data.request, s.origin)).data };
        else answer = await (await fixtureWallet(s.readerCa, h.services[1 - i]!.issuerCa))(view, s.origin, { values: { given_name: canaries[0], family_name: canaries[1] } });
      }
      if (negative === "unsigned") answer = { protocol: "openid4vp-v1-unsigned", data: {} } as any;
      if (negative === "stale") await s.page(c.url);
      if (negative === "replay") expect((await s.submit(c.url, answer)).status).toBe(200);
      const response = await s.submit(c.url, answer);
      expect(await response.json()).toEqual({ error: "invalid_response" });
      expect(response.status).toBe(400);
      expect(s.bookings).toEqual([]);
      await h.agents[i]!.status(c.txn_id);
    }
  });
});
