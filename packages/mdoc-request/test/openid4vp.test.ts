import { beforeAll, describe, expect, it } from "vitest";
import { calculateJwkThumbprint } from "jose";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, PHOTO_ID, OfferDocument } from "@no-identity/protocol";
import { openId4VpSessionTranscript, verifyOpenId4VpResponse } from "@no-identity/mdoc-verifier";
import { buildOpenId4VpRequest, webCryptoReaderAuthSigner, type OpenId4VpRequestOptions, type OpenId4VpRequest } from "../src/index.ts";
import { crypto, synthetic, hash, enc } from "../../mdoc-verifier/test/synthetic.ts";
import { encryptJson, fixtureWallet, makeMdoc, type WalletMutation } from "../../mdoc-verifier/test/openid4vp-wallet.ts";

const origin = "https://synthetic.example", now = new Date("2026-06-01"), ID_CARD = "com.google.wallet.idcard.1";
const offer = OfferDocument.parse({
  spec: "no-identity/0.2", offer_id: "SYNTHETIC_OPENID4VP", version: 1, service: { id: origin, name: "Synthetic Service" },
  title: "Synthetic reservation", terms: { summary: "Synthetic only", date: "2026-07-01", price: { amount: "17.00", currency: "USD" } },
  required_fields: ["person.given_name"], accepted_doc_types: [MDL], retention_days: 0, expires_at: Date.parse("2026-07-01") / 1000,
});
const registry = FieldRegistry.load(DEFAULT_FIELD_REGISTRY);
const payload = (result: OpenId4VpRequest) => JSON.parse(Buffer.from(result.digital.data.request.split(".")[1], "base64url").toString());
const rejectCode = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ code });

describe("[SYN] OpenID4VP signed request and offline wallet", () => {
  let source: Awaited<ReturnType<typeof synthetic>>, options: OpenId4VpRequestOptions;
  beforeAll(async () => {
    source = await synthetic();
    const leaf = (source.document.get("issuerSigned") as Map<string, any>).get("issuerAuth")[1].get(33);
    options = { offer, registry, origin, now, signer: webCryptoReaderAuthSigner(source.signer.privateKey, [leaf, new Uint8Array(source.ca.certificate.rawData)]) };
  });
  const verify = (data: unknown, state: OpenId4VpRequest, extra = {}) => verifyOpenId4VpResponse(data, { ...state, origin, trustAnchors: Object.fromEntries(Object.values(state.credentialIds).map(dt => [dt, [new Uint8Array(source.ca.certificate.rawData)]])), now, ...extra });
  it("round trips mDL with a fresh non-extractable encryption private key", async () => {
    const state = await buildOpenId4VpRequest(options);
    expect(state.digital.protocol).toBe("openid4vp-v1-signed");
    expect(state.encryptionKeyPair.privateKey.extractable).toBe(false);
    const wallet = await fixtureWallet(source, state.digital.data.request, origin);
    const result = await verify(wallet.data, state);
    expect(result.namespaces["org.iso.18013.5.1"].given_name).toBe("SYNTHETIC given_name");
    expect(wallet.jar.dcql_query.credential_sets).toBeUndefined();
    expect(wallet.jar.client_metadata.gw_rp_metadata_bytes).toBeUndefined();
    expect(wallet.jar.iat).toBe(now.getTime() / 1000);
    expect(wallet.jar.client_metadata.vp_formats_supported).toEqual({ mso_mdoc: { issuerauth_alg_values: [-7], deviceauth_alg_values: [-7] } });
    expect(wallet.jar.client_metadata.encrypted_response_enc_values_supported).toEqual(["A128GCM"]);
  });
  it("pins our interpretation by rejecting the string transcript variant, not proving Google interop", async () => {
    const state = await buildOpenId4VpRequest(options);
    const wallet = await fixtureWallet(source, state.digital.data.request, origin);
    await verify(wallet.data, state);
    const stringTranscript = enc([null, null, ["OpenID4VPDCAPIHandover", await hash(enc([origin, state.nonce, Buffer.from(state.jwkThumbprint).toString("base64url")]))]]);
    expect(stringTranscript).not.toEqual(await openId4VpSessionTranscript({ origin, ...state }));
    const credential = wallet.jar.dcql_query.credentials[0];
    const response = await makeMdoc(source, credential.meta.doctype_value, credential.claims.map((claim: any) => claim.path), stringTranscript);
    const data = { response: await encryptJson({ vp_token: { [credential.id]: [Buffer.from(response).toString("base64url")] } }, wallet.jwk) };
    await rejectCode(verify(data, state), "device_signature_invalid");
  });
  it("uses correct client_id, x5c, nonce, public JWK and RFC 7638 thumbprint encodings", async () => {
    const state = await buildOpenId4VpRequest({ ...options, rpMetadata: new Uint8Array([255, 254, 253]) });
    const jar = payload(state), header = JSON.parse(Buffer.from(state.digital.data.request.split(".")[0], "base64url").toString());
    expect(header).toEqual({ alg: "ES256", typ: "oauth-authz-req+jwt", x5c: options.signer.x5chain.map(c => Buffer.from(c).toString("base64")) });
    for (const cert of header.x5c) { expect(cert.length % 4).toBe(0); expect(cert).toMatch(/^[A-Za-z0-9+/]+={0,2}$/); }
    expect(jar.client_id).toBe(`x509_hash:${Buffer.from(await hash(options.signer.x5chain[0])).toString("base64url")}`);
    expect(jar.client_id).not.toContain("="); expect(jar.nonce).toBe(state.nonce); expect(Buffer.from(state.nonce, "base64url")).toHaveLength(32);
    const jwk = jar.client_metadata.jwks.keys[0];
    expect(jwk).toMatchObject({ use: "enc", alg: "ECDH-ES", kid: state.kid }); expect(jwk.d).toBeUndefined();
    const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
    expect(state.jwkThumbprint).toEqual(await hash(new TextEncoder().encode(canonical)));
    expect(state.kid).toBe(await calculateJwkThumbprint(jwk));
    expect(jar.client_metadata.gw_rp_metadata_bytes).toBe("__79");
  });
  it.each([0, 4])("offers foreign ID pass alternatives through credential_sets with retention %i", async retention => {
    const foreignRegistry = FieldRegistry.load({ registry: "no-identity/0.2-fields", version: 2, fields: [{ id: "visitor.member_code", label: "member code", format: ".+", elements: {
      [ID_CARD]: [{ namespace: "org.iso.18013.5.1", element: "member_code" }], [PHOTO_ID]: [{ namespace: "org.iso.23220.1", element: "member_code" }],
    } }] });
    const state = await buildOpenId4VpRequest({ ...options, registry: foreignRegistry, offer: { ...offer, required_fields: ["visitor.member_code"], accepted_doc_types: [ID_CARD, PHOTO_ID], retention_days: retention } });
    const jar = payload(state);
    expect(jar.dcql_query.credential_sets).toEqual([{ options: [["credential_0"], ["credential_1"]] }]);
    for (const credential of jar.dcql_query.credentials) {
      expect(credential.claims[0].intent_to_retain).toBe(retention > 0);
      const wallet = await fixtureWallet(source, state.digital.data.request, origin, { credentialId: credential.id });
      expect((await verify(wallet.data, state)).docType).toBe(credential.meta.doctype_value);
    }
  });
  const photoOffer = { ...offer, required_fields: ["person.given_name", "person.family_name", "person.birth_date"], accepted_doc_types: [PHOTO_ID] };
  const ns = (element: string) => ({ namespace: "org.iso.23220.1", element });
  it("leaves the Annex C-only photo ID names out of the default OpenID4VP request", async () => {
    const state = await buildOpenId4VpRequest({ ...options, offer: photoOffer });
    const credential = payload(state).dcql_query.credentials[0];
    expect(credential.claims).toEqual(["given_name", "family_name", "birth_date"].map(element => ({ path: ["org.iso.23220.1", element], intent_to_retain: false })));
    expect(credential.claim_sets).toBeUndefined();
    expect(state.requiredElements[PHOTO_ID]).toEqual([[ns("given_name")], [ns("family_name")], [ns("birth_date")]]);
    const wallet = await fixtureWallet(source, state.digital.data.request, origin, { holds: ["given_name", "family_name", "birth_date"] });
    expect(Object.keys((await verify(wallet.data, state)).namespaces["org.iso.23220.1"])).toEqual(["given_name", "family_name", "birth_date"]);
  });
  it("expresses alternatives as claim_sets, in order of preference", async () => {
    const everyProtocol = FieldRegistry.load({ ...DEFAULT_FIELD_REGISTRY, fields: DEFAULT_FIELD_REGISTRY.fields.map(f => ({ ...f, elements: Object.fromEntries(Object.entries(f.elements).map(([docType, sources]) => [docType, sources.map(({ protocols: _, ...rest }) => rest)])) })) });
    const state = await buildOpenId4VpRequest({ ...options, registry: everyProtocol, offer: photoOffer });
    const credential = payload(state).dcql_query.credentials[0];
    const names = ["given_name_unicode", "given_name", "family_name_unicode", "family_name", "birth_date"];
    expect(credential.claims).toEqual(names.map((element, i) => ({ id: `claim_${i}`, path: ["org.iso.23220.1", element], intent_to_retain: false })));
    expect(credential.claim_sets).toEqual([["claim_0", "claim_2", "claim_4"], ["claim_0", "claim_3", "claim_4"], ["claim_1", "claim_2", "claim_4"], ["claim_1", "claim_3", "claim_4"]]);
    expect(state.requiredElements[PHOTO_ID]).toEqual([[ns("given_name_unicode"), ns("given_name")], [ns("family_name_unicode"), ns("family_name")], [ns("birth_date")]]);
    expect(state.requestedElements[PHOTO_ID]).toEqual({ "org.iso.23220.1": names });
    const disclosed = async (holds?: string[]) => {
      const wallet = await fixtureWallet(source, state.digital.data.request, origin, holds ? { holds } : {});
      return Object.keys((await verify(wallet.data, state)).namespaces["org.iso.23220.1"]);
    };
    expect(await disclosed(["given_name", "family_name", "birth_date"])).toEqual(["given_name", "family_name", "birth_date"]);
    expect(await disclosed(["given_name_unicode", "family_name_unicode", "birth_date"])).toEqual(["given_name_unicode", "family_name_unicode", "birth_date"]);
    expect(await disclosed()).toEqual(["given_name_unicode", "family_name_unicode", "birth_date"]);
    await expect(fixtureWallet(source, state.digital.data.request, origin, { holds: ["family_name", "birth_date"] })).rejects.toThrow("no satisfiable claim set");
    const incomplete = await fixtureWallet(source, state.digital.data.request, origin, { omitElements: ["given_name_unicode"] });
    await rejectCode(verify(incomplete.data, state), "malformed");
  });
  it("keeps a query without alternatives free of claim ids and claim_sets", async () => {
    const jar = payload(await buildOpenId4VpRequest({ ...options, offer: { ...offer, required_fields: ["person.given_name", "person.family_name", "person.birth_date"], accepted_doc_types: [MDL, ID_CARD] } }));
    for (const credential of jar.dcql_query.credentials) {
      expect(credential.claims).toEqual(["given_name", "family_name", "birth_date"].map(element => ({ path: ["org.iso.18013.5.1", element], intent_to_retain: false })));
      expect(credential.claim_sets).toBeUndefined();
    }
  });
  it("refuses alternatives that multiply beyond the limit", async () => {
    const fields = ["a", "b", "c"].map(id => ({ id: `club.${id}`, label: id, format: ".+", elements: { [MDL]: Array.from({ length: 5 }, (_, i) => ({ namespace: "test.synthetic", element: `${id}_${i}` })) } }));
    const wide = FieldRegistry.load({ ...DEFAULT_FIELD_REGISTRY, fields });
    await rejectCode(buildOpenId4VpRequest({ ...options, registry: wide, offer: { ...offer, required_fields: fields.map(f => f.id) } }), "too_many_alternatives");
  });
  it("filters unmapped defaults but rejects explicit unmapped or unaccepted profiles", async () => {
    const unmapped = { ...offer, required_fields: ["document.driving_licence_number"], accepted_doc_types: [MDL, ID_CARD] };
    expect(Object.values((await buildOpenId4VpRequest({ ...options, offer: unmapped })).credentialIds)).toEqual([MDL]);
    await rejectCode(buildOpenId4VpRequest({ ...options, offer: unmapped, docTypes: [ID_CARD] }), "unmapped_field");
    await rejectCode(buildOpenId4VpRequest({ ...options, offer: { ...unmapped, accepted_doc_types: [ID_CARD] } }), "unmapped_field");
    await rejectCode(buildOpenId4VpRequest({ ...options, docTypes: [PHOTO_ID] }), "doc_type_not_accepted");
    await rejectCode(buildOpenId4VpRequest({ ...options, docTypes: [MDL, MDL] }), "doc_type_not_accepted");
    await rejectCode(buildOpenId4VpRequest({ ...options, docTypes: [] }), "doc_type_not_accepted");
  });
  it.each(["https://EXAMPLE.com", "HTTPS://example.com", "https://example.com/", "https://example.com/path", "https://example.com?x=1", "https://example.com#x", "http://example.com", "https://user@example.com", "https://example.com:443", "not an origin"])("rejects non-normalized origin %s", async badOrigin => {
    await rejectCode(buildOpenId4VpRequest({ ...options, origin: badOrigin }), "invalid_origin");
  });
  it("permits normalized localhost for tests and a supplied nonce/key pair", async () => {
    const encryptionKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const nonce = Buffer.from(new Uint8Array(16).fill(7)).toString("base64url");
    const state = await buildOpenId4VpRequest({ ...options, origin: "http://localhost:8080", encryptionKeyPair, nonce });
    expect(state.nonce).toBe(nonce); expect(state.encryptionKeyPair).toBe(encryptionKeyPair);
    const wallet = await fixtureWallet(source, state.digital.data.request, "http://localhost:8080");
    expect((await verify(wallet.data, state, { origin: "http://localhost:8080" })).docType).toBe(MDL);
  });
  it.each(["", "abc", "====", Buffer.from(new Uint8Array(16)).toString("base64")])("rejects invalid nonce %s", async nonce => {
    await rejectCode(buildOpenId4VpRequest({ ...options, nonce }), "invalid_nonce");
  });
  it("rejects expired/invalid offers and invalid signers", async () => {
    await rejectCode(buildOpenId4VpRequest({ ...options, now: new Date("2027-01-01") }), "offer_expired");
    await rejectCode(buildOpenId4VpRequest({ ...options, now: new Date("invalid") }), "offer_invalid");
    for (const signature of [new Uint8Array(64), new Uint8Array(63).fill(1)]) await rejectCode(buildOpenId4VpRequest({ ...options, signer: { x5chain: options.signer.x5chain, sign: async () => signature } }), "signer_invalid");
    await rejectCode(buildOpenId4VpRequest({ ...options, signer: { x5chain: [], sign: options.signer.sign } }), "signer_invalid");
  });
  it("rejects mismatched encryption key pairs", async () => {
    const first = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const second = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    await rejectCode(buildOpenId4VpRequest({ ...options, encryptionKeyPair: { privateKey: first.privateKey, publicKey: second.publicKey } }), "invalid_key");
  });
  it.each(["origin", "nonce", "jwkThumbprint"] as const)("rejects wrong transcript %s", async property => {
    const state = await buildOpenId4VpRequest(options);
    const mutation: WalletMutation = property === "jwkThumbprint" ? { jwkThumbprint: new Uint8Array(32) } : { [property]: property === "origin" ? "https://other.example" : "other-nonce" };
    const wallet = await fixtureWallet(source, state.digital.data.request, origin, mutation);
    await rejectCode(verify(wallet.data, state), "device_signature_invalid");
  });
  it.each(["extra", "missing", "twoDocuments", "docType", "validUntil"] as const)("rejects mdoc mutation %s", async property => {
    const state = await buildOpenId4VpRequest(options);
    const mutation: WalletMutation = property === "docType" ? { docType: "not.offered" } : property === "validUntil" ? { validUntil: new Date("2026-05-31") } : { [property]: true };
    const wallet = await fixtureWallet(source, state.digital.data.request, origin, mutation);
    const codes = { extra: "unrequested_element", missing: "malformed", twoDocuments: "malformed", docType: "doctype_mismatch", validUntil: "expired" };
    await rejectCode(verify(wallet.data, state), codes[property]);
  });
  it("rejects an untrusted issuer and expiry on the supplied service clock", async () => {
    const state = await buildOpenId4VpRequest(options), wallet = await fixtureWallet(source, state.digital.data.request, origin);
    await rejectCode(verify(wallet.data, state, { trustAnchors: { [MDL]: [] } }), "untrusted_issuer");
    await rejectCode(verify(wallet.data, state, { now: new Date("2031-01-01") }), "expired");
  });
  it.each(["two_ids", "unknown_id", "two_presentations", "empty_presentations", "not_an_array", "no_token", "bad_base64"])("rejects vp_token shape %s", async mutation => {
    const state = await buildOpenId4VpRequest(options), wallet = await fixtureWallet(source, state.digital.data.request, origin);
    const presentations = wallet.json.vp_token.credential_0;
    const tokens: Record<string, unknown> = { credential_0: presentations };
    if (mutation === "two_ids") tokens.credential_1 = presentations;
    if (mutation === "unknown_id") { delete tokens.credential_0; tokens.unknown = presentations; }
    if (mutation === "two_presentations") tokens.credential_0 = [...presentations, ...presentations];
    if (mutation === "empty_presentations") tokens.credential_0 = [];
    if (mutation === "not_an_array") tokens.credential_0 = presentations[0];
    if (mutation === "bad_base64") tokens.credential_0 = ["not-base64==="];
    const response = await encryptJson(mutation === "no_token" ? {} : { vp_token: tokens }, wallet.jwk);
    await rejectCode(verify({ response }, state), "malformed");
  });
  it("rejects older requests and ciphertext encrypted to a different recipient", async () => {
    const old = await buildOpenId4VpRequest(options), wallet = await fixtureWallet(source, old.digital.data.request, origin);
    const current = await buildOpenId4VpRequest(options);
    await rejectCode(verify(wallet.data, current), "decrypt_failed");
    const different = payload(current).client_metadata.jwks.keys[0];
    const response = await encryptJson(wallet.json, different, { kid: old.kid });
    await rejectCode(verify({ response }, old), "decrypt_failed");
  });
  it("the synthetic wallet rejects a tampered JAR or unexpected page origin", async () => {
    const state = await buildOpenId4VpRequest(options);
    await expect(fixtureWallet(source, state.digital.data.request, "https://other.example")).rejects.toThrow("unexpected origin");
    const segments = state.digital.data.request.split("."); segments[2] = (segments[2][0] === "A" ? "B" : "A") + segments[2].slice(1);
    await expect(fixtureWallet(source, segments.join("."), origin)).rejects.toThrow();
  });
});
