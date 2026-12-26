import { runInNewContext } from "node:vm";
import { decodeJwt } from "jose";
import { Tag } from "cbor-x";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, PHOTO_ID, publishOffer, generateSigningKey, type Clock } from "@no-identity/protocol";
import { AgentClient, shareButton } from "@no-identity/agent";
import { webCryptoReaderAuthSigner, type AppleWalletRequest, type RequestSigner } from "@no-identity/mdoc-request";
import { createAnnexCAdapter, createBookingService, createOpenId4VpAdapter, MemoryTransactionStore, type BookingServiceConfig, type PresentationAdapter, type Reservation } from "../src/index.ts";
import { fixtureWallet as googleWallet, encryptJson, type WalletMutation } from "../../mdoc-verifier/test/openid4vp-wallet.ts";
import { crypto, synthetic } from "../../mdoc-verifier/test/synthetic.ts";
import { certificate, fixtureWallet as appleWallet, testCa } from "./wallet.ts";
import { assertSchema } from "./schema.ts";

const ID_PASS = "com.google.wallet.idcard.1";
const protocol = "openid4vp-v1-signed";
const clock: Clock = {
  now: () => new Date("2026-06-01T00:00:00Z"),
  nowMs: () => Date.parse("2026-06-01T00:00:00Z"),
  nowSeconds: () => Date.parse("2026-06-01T00:00:00Z") / 1000,
};
const observations: string[][] = [];
afterEach(() => {
  for (const received of observations.splice(0)) for (const value of ["SYNTHETIC given_name", "SYNTHETIC family_name"]) {
    expect(received.join("\n")).not.toContain(value);
  }
});

async function setup(options: { origin?: string; signer?: RequestSigner; direct?: boolean; mixed?: boolean; untrusted?: boolean; fallbackAnchors?: boolean; docTypes?: string[]; fields?: string[]; everyProtocol?: boolean } = {}) {
  const origin = options.origin ?? "https://s1.synthetic.example", serviceName = "Synthetic <Ferry> & Co";
  const registryDocument = structuredClone(DEFAULT_FIELD_REGISTRY);
  for (const field of registryDocument.fields) {
    if (["person.given_name", "person.family_name"].includes(field.id)) {
      field.elements[ID_PASS] = structuredClone(field.elements[MDL]);
      field.format = "[A-Za-z_ ]{1,100}";
    }
    if (options.everyProtocol) for (const sources of Object.values(field.elements)) for (const source of sources) delete source.protocols;
  }
  const registry = FieldRegistry.load(registryDocument);
  const serviceKey = await generateSigningKey(), agentKey = await generateSigningKey();
  const source = await synthetic(), readerCa = await testCa(), issuerCa = await testCa();
  const reader = await certificate(readerCa, "Reader");
  const signer = options.signer ?? webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]);
  const docTypes = options.docTypes ?? [ID_PASS, ...(options.mixed ? [MDL] : [])];
  const anchors = Object.fromEntries(docTypes.filter(docType => docType !== MDL).map(docType => [docType, [new Uint8Array(source.ca.certificate.rawData)]]));
  const gw = createOpenId4VpAdapter({
    signer, trustMode: options.direct ? "google-direct-rp" : "google-sandbox", rpMetadata: new Uint8Array([1, 2, 3]),
    ...(options.fallbackAnchors ? {} : { trustAnchors: options.untrusted ? {} : anchors }),
  });
  const annex = createAnnexCAdapter({ readerAuthSigner: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]) });
  const published = await publishOffer({
    spec: "no-identity/0.2", offer_id: "synthetic-openid-" + new URL(origin).hostname, version: 1, service: { id: origin, name: serviceName },
    title: "Synthetic OpenID ferry", terms: { summary: "Synthetic only", date: "2029-02-01", price: { amount: "29.00", currency: "USD" } },
    required_fields: options.fields ?? ["person.given_name", "person.family_name"], accepted_doc_types: docTypes,
    retention_days: 1, expires_at: clock.nowSeconds() + 3600,
  }, { key: serviceKey, registry, clock });
  const bookings: Reservation[] = [], received: string[] = [], logs: string[] = [];
  observations.push(received, logs);
  const config: BookingServiceConfig = {
    serviceId: origin, serviceName, origin, currentOffer: id => id === published.offer.offer_id ? published : undefined,
    catalogOffers: () => [published], registry, registryDocument, linkedAgentKeys: [agentKey.publicJwk],
    presentation: options.mixed ? [gw, annex] : [gw], environment: "test",
    // Deliberately include the Google issuer here: an explicit adapter override must not merge it.
    trustAnchors: { ...anchors, [MDL]: [new Uint8Array(issuerCa.certificate.rawData)] },
    store: new MemoryTransactionStore(),
    sink: { async reserve(r) { bookings.push(r); }, async lookup(key) { return bookings.some(b => b.reservation_key === key); } },
    clock, shareTtlSeconds: 900, continuationTtlSeconds: 900, log: event => { logs.push(JSON.stringify(event)); },
  };
  const app = createBookingService(config);
  const client = new AgentClient({
    serviceId: origin, serviceKeys: [serviceKey.publicJwk], registry: registryDocument, agentKey, clock,
    fetchImpl: async (input, init) => {
      const response = await app.request(String(input), init as RequestInit);
      received.push(await response.clone().text());
      return response;
    },
  });
  async function create() {
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "opaque-ref" });
    return { ...created, url: shareButton(created)!.url };
  }
  async function page(url: string) {
    const response = await app.request(url);
    expect(response.status).toBe(200);
    const markup = await response.text();
    const requests = JSON.parse(markup.match(/<script id="wallet-request" type="application\/json" nonce="[^"]+">(.*?)<\/script>/s)![1]!) as { protocol: string; data: { request: string } }[];
    assertSchema("openid4vp-request-object", decodeJwt(requests[0]!.data.request));
    return { markup, requests, jar: requests[0]!.data.request };
  }
  async function answer(jar: string, mutation: WalletMutation = {}) {
    const wallet = await googleWallet(source, jar, origin, mutation);
    return { protocol, data: wallet.data };
  }
  async function submit(url: string, body: unknown) {
    return app.request(url + "/response", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  async function rejected(url: string, body: unknown, txn: string, reason?: string) {
    const response = await submit(url, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_response" });
    if (reason) expect(JSON.parse(logs.at(-1)!)).toEqual({ event: "request_rejected", code: "invalid_response", reason });
    expect((await client.status(txn)).state).toBe("awaiting_approval");
    expect(bookings).toEqual([]);
  }
  return { origin, source, signer, config, gw, annex, app, client, bookings, received, logs, create, page, answer, submit, rejected, apple: await appleWallet(readerCa, issuerCa) };
}

describe("[SYN] OpenID4VP service adapter", () => {
  it("books through the unchanged agent SDK with the sandbox banner and only required fields", async () => {
    const h = await setup(), created = await h.create(), view = await h.page(created.url);
    expect(view.requests.map(r => r.protocol)).toEqual([protocol]);
    const notice = 'Test mode: Google Wallet will show &quot;TEST USE ONLY Sandbox RP&quot;, Google&#39;s shared test requester. It is not Synthetic &lt;Ferry&gt; &amp; Co and does not mean Synthetic &lt;Ferry&gt; &amp; Co is approved by Google.';
    expect(view.markup).toContain('<p role="note" class="presentation-notice">' + notice + "</p>");
    expect(view.markup.indexOf(notice)).toBeLessThan(view.markup.indexOf('<button id="continue">'));
    const submission = await h.answer(view.jar);
    assertSchema("share-response-submission", submission);
    expect((await h.submit(created.url, submission)).status).toBe(200);
    expect((await h.client.advance(created.txn_id)).state).toBe("completed");
    expect(h.bookings).toHaveLength(1);
    expect(h.bookings[0]!.passenger).toEqual({ "person.given_name": "SYNTHETIC given_name", "person.family_name": "SYNTHETIC family_name" });
    expect(h.config.store.transaction(t => t.identities.get(created.txn_id))).toEqual(h.bookings[0]!.passenger);
  });

  it.each([
    [MDL, "age_over_18", true],
    [PHOTO_ID, "age_over_21", true],
    [ID_PASS, "age_over_18", false],
  ] as const)("books with only an age answer from %s (%s)", async (docType, element, answer) => {
    const field = `person.${element}`;
    const h = await setup({ mixed: true, docTypes: [MDL, PHOTO_ID, ID_PASS], fields: [field] });
    const created = await h.create(), view = await h.page(created.url);
    expect(decodeJwt(view.jar).dcql_query).toMatchObject({
      credentials: [MDL, PHOTO_ID, ID_PASS].map(type => ({
        meta: { doctype_value: type },
        claims: [{ path: [type === PHOTO_ID ? "org.iso.23220.1" : "org.iso.18013.5.1", element] }],
      })),
    });
    const values = { [element]: answer };
    const submission = docType === MDL
      ? await h.apple(view.requests[1] as unknown as AppleWalletRequest["digital"], h.origin, { docType, values })
      : await h.answer(view.jar, { selectDocType: docType, holds: [element], values });
    expect((await h.submit(created.url, submission)).status).toBe(200);
    expect((await h.client.advance(created.txn_id)).state).toBe("completed");
    // The fixture records the answer, not an eligibility decision. Even false must survive as "false".
    expect(h.bookings).toHaveLength(1);
    expect(h.bookings[0]!.passenger).toEqual({ [field]: String(answer) });
    expect([...h.received, ...h.logs].join("\n")).not.toMatch(/birth_date|:\s*"?(true|false)"?[,}]/);
  });

  it("rejects an exact age in place of the requested threshold answer", async () => {
    const h = await setup({ fields: ["person.age_over_21"] });
    const created = await h.create(), view = await h.page(created.url);
    const reply = await h.answer(view.jar, { values: { age_over_21: 24 } });
    await h.rejected(created.url, reply, created.txn_id, "value_format:person.age_over_21");
  });

  // The default registry asks an OpenID4VP wallet for the plain photo ID names only; with every name
  // allowed for OpenID4VP, the request carries claim_sets and the wallet answers the first set it can satisfy.
  it.each([
    ["Google's photo ID pass", ["given_name", "family_name", "birth_date"], false, false],
    ["Multipaz", ["given_name", "family_name", "birth_date"], true, false],
    ["Apple's documentation, with claim_sets", ["given_name_unicode", "family_name_unicode", "birth_date"], true, true],
  ])("books a photo ID shaped as in %s", async (_, holds, nested, everyProtocol) => {
    const h = await setup({ docTypes: [PHOTO_ID], fields: ["person.given_name", "person.family_name", "person.birth_date"], everyProtocol });
    const created = await h.create(), view = await h.page(created.url);
    const birth = new Tag("1990-02-03", 1004);
    expect(Object.hasOwn((decodeJwt(view.jar).dcql_query as any).credentials[0], "claim_sets")).toBe(everyProtocol);
    const submission = await h.answer(view.jar, { selectDocType: PHOTO_ID, holds, values: { birth_date: nested ? new Map([["birth_date", birth]]) : birth } });
    assertSchema("share-response-submission", submission);
    expect((await h.submit(created.url, submission)).status).toBe(200);
    expect((await h.client.advance(created.txn_id)).state).toBe("completed");
    expect(h.bookings[0]!.passenger).toEqual({ "person.given_name": `SYNTHETIC ${holds[0]}`, "person.family_name": `SYNTHETIC ${holds[1]}`, "person.birth_date": "1990-02-03" });
  });

  it("rejects a photo ID response that satisfies no alternative of a required field", async () => {
    const h = await setup({ docTypes: [PHOTO_ID], fields: ["person.given_name", "person.family_name"] });
    const created = await h.create(), view = await h.page(created.url);
    const submission = await h.answer(view.jar, { selectDocType: PHOTO_ID, omitElements: ["given_name"] });
    await h.rejected(created.url, submission, created.txn_id, "verifier:malformed");
  });

  it("rejects a photo ID date of birth it cannot read in either shape", async () => {
    const h = await setup({ docTypes: [PHOTO_ID], fields: ["person.given_name", "person.birth_date"] });
    const created = await h.create(), view = await h.page(created.url);
    const submission = await h.answer(view.jar, { selectDocType: PHOTO_ID, values: { birth_date: new Map([["approximate_mask", "00001111"]]) } });
    await h.rejected(created.url, submission, created.txn_id, "value_type:person.birth_date");
  });

  it("keeps mixed request order and completes with the Apple fixture", async () => {
    const h = await setup({ mixed: true }), created = await h.create(), view = await h.page(created.url);
    expect(view.requests.map(r => r.protocol)).toEqual([protocol, "org-iso-mdoc"]);
    const submission = await h.apple(view.requests[1] as unknown as AppleWalletRequest["digital"], h.origin, {
      docType: MDL, values: { given_name: "SYNTHETIC given_name", family_name: "SYNTHETIC family_name" },
    });
    assertSchema("share-response-submission", submission);
    expect((await h.submit(created.url, submission)).status).toBe(200);
    expect((await h.client.advance(created.txn_id)).state).toBe("completed");
    expect(h.bookings).toHaveLength(1);
  });

  it("binds responses to separate services even with the same sandbox signer (A5)", async () => {
    const s1 = await setup(), s2 = await setup({ origin: "https://s2.synthetic.example", signer: s1.signer });
    const c1 = await s1.create(), c2 = await s2.create();
    const v1 = await s1.page(c1.url), v2 = await s2.page(c2.url);
    await s2.rejected(c2.url, await s1.answer(v1.jar), c2.txn_id);
    await s1.rejected(c1.url, await s2.answer(v2.jar), c1.txn_id);
    // Correct encryption key/nonce but wrong origin isolates transcript binding from decryption failure.
    await s2.rejected(c2.url, await s2.answer(v2.jar, { origin: s1.origin }), c2.txn_id, "verifier:device_signature_invalid");
    await s1.rejected(c1.url, await s1.answer(v1.jar, { origin: s2.origin }), c1.txn_id, "verifier:device_signature_invalid");
  });

  it("rejects an earlier view after a newer view", async () => {
    const h = await setup(), created = await h.create(), old = await h.page(created.url);
    const submission = await h.answer(old.jar);
    const latest = await h.page(created.url);
    await h.rejected(created.url, submission, created.txn_id);
    expect((await h.submit(created.url, await h.answer(latest.jar))).status).toBe(200);
  });

  it.each(["nonce", "thumbprint", "encryption key", "protocol", "issuer"] as const)("rejects wrong %s", async reason => {
    const h = await setup({ untrusted: reason === "issuer" }), created = await h.create(), view = await h.page(created.url);
    let submission = await h.answer(view.jar, reason === "nonce" ? { nonce: "wrong-nonce" } : reason === "thumbprint" ? { jwkThumbprint: new Uint8Array(32) } : {});
    if (reason === "encryption key") {
      const wallet = await googleWallet(h.source, view.jar, h.origin);
      const wrongKey = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      submission = { protocol, data: { response: await encryptJson(wallet.json, { ...await crypto.subtle.exportKey("jwk", wrongKey.publicKey), kid: wallet.jwk.kid }) } };
    }
    if (reason === "protocol") submission.protocol = "org-iso-mdoc";
    await h.rejected(created.url, submission, created.txn_id, reason === "issuer" ? "verifier:untrusted_issuer" : undefined);
  });

  it("uses shared anchors only when no adapter override is supplied", async () => {
    const h = await setup({ fallbackAnchors: true }), created = await h.create(), view = await h.page(created.url);
    expect((await h.submit(created.url, await h.answer(view.jar))).status).toBe(200);
  });

  it("refuses production sandbox and leaves direct-RP notices unset", async () => {
    const sandbox = await setup();
    expect(() => createBookingService({ ...sandbox.config, environment: "production" })).toThrow("invalid service configuration");
    expect(() => createBookingService({ ...sandbox.config, environment: undefined })).toThrow("invalid service configuration");
    const direct = await setup({ direct: true }), created = await direct.create(), view = await direct.page(created.url);
    expect(direct.gw.testOnly).toBeUndefined();
    expect(direct.gw.pageNotice).toBeUndefined();
    expect(view.markup).not.toContain('role="note"');
    expect(() => createBookingService({ ...direct.config, environment: "production" })).not.toThrow();
  });

  it("escapes and renders every adapter notice", async () => {
    const h = await setup();
    const extra: PresentationAdapter = { ...h.annex, pageNotice: () => "<script>not executable</script>" };
    const app = createBookingService({ ...h.config, presentation: [h.gw, extra] });
    const created = await h.create();
    const markup = await (await app.request(created.url)).text();
    expect(markup.match(/role="note"/g)).toHaveLength(2);
    expect(markup).toContain("&lt;script&gt;not executable&lt;/script&gt;");
  });
});

describe("[SYN] share-page script failure handling (no real browser)", () => {
  async function clickSharePage(view: { markup: string; requests: unknown[] }, url: string, navigator: object, window: object) {
    const script = [...view.markup.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)][0]![1]!;
    let click!: () => Promise<void>;
    const posts: unknown[] = [];
    const elements = {
      continue: { disabled: false, addEventListener: (_: string, handler: typeof click) => { click = handler; } },
      result: { textContent: "" }, "wallet-request": { textContent: JSON.stringify(view.requests) },
    };
    runInNewContext(script, {
      document: { getElementById: (id: keyof typeof elements) => elements[id] },
      navigator, window,
      location: { pathname: new URL(url).pathname },
      fetch: async (_: string, init: { body: string }) => { posts.push(JSON.parse(init.body)); return { ok: true }; },
    });
    await click();
    expect(elements.continue.disabled).toBe(false);
    return { message: elements.result.textContent, posts };
  }

  it.each(["no credentials", "no get", "no DigitalCredential", "NotSupportedError", "AbortError", "success"])("%s posts only on success", async reason => {
    const h = await setup(), created = await h.create(), view = await h.page(created.url);
    const data = await h.answer(view.jar);
    const get = vi.fn(async () => {
      if (reason !== "success") throw { name: reason };
      return data;
    });
    const navigator = reason === "no credentials" ? {} : { credentials: reason === "no get" ? {} : { get } };
    const window = reason === "no DigitalCredential" ? {} : { DigitalCredential: class {} };
    const { message, posts } = await clickSharePage(view, created.url, navigator, window);
    expect(posts).toEqual(reason === "success" ? [data] : []);
    expect(get).toHaveBeenCalledTimes(reason.startsWith("no ") ? 0 : 1);
    expect(message).toBe(reason === "success" ? "Identity accepted. Return to your agent." : reason === "AbortError" ? "Unable to accept identity." : "Not available in this browser.");
    expect(h.bookings).toEqual([]);
  });

  it.each([
    { name: "method missing", allowed: undefined, expected: [0, 1] },
    { name: "all allowed", allowed: [protocol, "org-iso-mdoc"], expected: [0, 1] },
    { name: "only Annex C allowed", allowed: ["org-iso-mdoc"], expected: [1] },
    { name: "none allowed", allowed: [], expected: [] },
  ])("filters mixed wallet requests: $name", async ({ allowed, expected }) => {
    const h = await setup({ mixed: true }), created = await h.create(), view = await h.page(created.url);
    const DigitalCredential = allowed ? { userAgentAllowsProtocol: (id: string) => allowed.includes(id) } : {};
    const requests = expected.map(i => view.requests[i]!);
    const reply = { protocol: requests[0]?.protocol, data: { response: "synthetic" } };
    const get = vi.fn(async () => reply);
    const { message, posts } = await clickSharePage(view, created.url, { credentials: { get } }, { DigitalCredential });
    if (!requests.length) {
      expect(get).not.toHaveBeenCalled();
      expect(posts).toEqual([]);
      expect(message).toBe("Not available in this browser.");
    } else {
      expect(get).toHaveBeenCalledExactlyOnceWith({ mediation: "required", digital: { requests } });
      expect(posts).toEqual([reply]);
      expect(message).toBe("Identity accepted. Return to your agent.");
    }
  });
});
