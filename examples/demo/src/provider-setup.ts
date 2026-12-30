// The demo provider's options and setup, shared by the provider command and the web demo.
// It runs in the SDK's test environment: synthetic offer, in-memory state, no real bookings.

import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import type { parseArgs } from "node:util";
import {
  AdjustableClock, DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, MemoryTransactionStore,
  createAnnexCAdapter, createBookingService, createOpenId4VpAdapter, publishOffer, webCryptoReaderAuthSigner,
  type BookingSink, type PresentationAdapter, type Reservation,
} from "@no-identity/booking-provider";
import { DEFAULT_ORIGIN, SERVICE_NAME, derBlocks, fail, loadSigningKey, parseOrigin, readJson, statePath, userPath } from "./shared.ts";

const crypto = webcrypto as unknown as Crypto;
const PROFILES = ["synthetic", "annex-c", "openid4vp"];
const TRUST_MODES = ["google-sandbox", "google-direct-rp"];

export const providerOptions = {
  origin: { type: "string", default: DEFAULT_ORIGIN },
  port: { type: "string" },
  profile: { type: "string", default: "synthetic" },
  "reader-key": { type: "string" },
  "reader-chain": { type: "string" },
  "trust-anchor": { type: "string", multiple: true, default: [] as string[] },
  "trust-mode": { type: "string", default: "google-sandbox" },
  "rp-metadata": { type: "string" },
  "doc-type": { type: "string", multiple: true, default: [] as string[] },
  field: { type: "string", multiple: true, default: [] as string[] },
  "show-values": { type: "boolean", default: false },
  help: { type: "boolean", default: false },
} as const;

export const PROVIDER_HELP = `  --origin <url>        Public origin of this provider. Default ${DEFAULT_ORIGIN}.
                        Use the HTTPS origin of your tunnel or reverse proxy to test with a phone.
  --port <number>       Local port to listen on. Default: the port in --origin, or 8787.
  --profile <name>      synthetic (default): Annex C with the synthetic reader and issuer from "pnpm demo:init".
                        annex-c: Annex C (org-iso-mdoc) with your reader certificate and trusted issuers.
                        openid4vp: signed OpenID4VP (openid4vp-v1-signed) with your request signer.
  --reader-key <file>   PKCS#8 PEM private key (P-256) that signs wallet requests. annex-c and openid4vp.
  --reader-chain <file> PEM certificates for that key, leaf first. annex-c and openid4vp.
  --trust-anchor <docType>=<file>
                        Trusted issuer certificate (PEM or DER) for a document type. Repeatable.
  --trust-mode <mode>   openid4vp only: google-sandbox (default) or google-direct-rp.
  --rp-metadata <file>  openid4vp only: relying-party metadata bytes sent as gw_rp_metadata_bytes.
  --doc-type <type>     Document type the offer accepts. Repeatable. Default ${MDL}.
  --field <id>          Registry field the offer requires. Repeatable.
                        Default person.given_name, person.family_name and person.birth_date.
                        The synthetic driving licence demo also requests document.driving_licence_number.
  --show-values         Print disclosed identity values. Test identities only.`;

export type ProviderValues = ReturnType<typeof parseArgs<{ options: typeof providerOptions }>>["values"];
export interface ProviderHooks {
  log(line: string): void;
  wrapSink?(sink: BookingSink): BookingSink;
  onEvent?(event: { event: string; txn_id?: string; code?: string; reason?: string }): void;
  onReservation?(entry: { offer_id: string; fields: { id: string; length: number; value?: string }[] }): void;
}

export async function createDemoProvider(values: ProviderValues, hooks: ProviderHooks) {
  const origin = parseOrigin(values.origin).origin;
  const port = Number(values.port ?? (new URL(origin).port || 8787));
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail("--port must be a port number.");
  const profile = values.profile;
  if (!PROFILES.includes(profile)) fail(`--profile must be one of: ${PROFILES.join(", ")}.`);
  const trustMode = values["trust-mode"] as "google-sandbox" | "google-direct-rp";
  if (!TRUST_MODES.includes(trustMode)) fail(`--trust-mode must be one of: ${TRUST_MODES.join(", ")}.`);
  const docTypes = values["doc-type"].length ? values["doc-type"] : [MDL];
  const synthetic = profile === "synthetic";
  const defaultFields = ["person.given_name", "person.family_name", "person.birth_date"];
  if (synthetic && docTypes.length === 1 && docTypes[0] === MDL) defaultFields.push("document.driving_licence_number");
  const fields = values.field.length ? values.field : defaultFields;
  const showValues = values["show-values"];

  const readerKeyFile = values["reader-key"] ? userPath(values["reader-key"]) : synthetic ? statePath("reader-key.pem") : fail("--reader-key is required for this profile.");
  const readerChainFile = values["reader-chain"] ? userPath(values["reader-chain"]) : synthetic ? statePath("reader-chain.pem") : fail("--reader-chain is required for this profile.");
  const anchorArgs = values["trust-anchor"].length || !synthetic ? values["trust-anchor"] : docTypes.map(docType => `${docType}=${statePath("issuer-ca.pem")}`);

  function read(file: string): Buffer {
    try { return readFileSync(file); } catch { return fail(`Cannot read ${file}.${synthetic ? ' Run "pnpm demo:init" first.' : ""}`); }
  }
  const trustAnchors: Record<string, Uint8Array[]> = {};
  for (const entry of anchorArgs) {
    const separator = entry.indexOf("=");
    if (separator < 1) fail('--trust-anchor takes <docType>=<file>, for example "org.iso.18013.5.1.mDL=issuer.pem".');
    const docType = entry.slice(0, separator), file = entry.slice(separator + 1);
    (trustAnchors[docType] ??= []).push(...derBlocks(read(userPath(file)), "CERTIFICATE"));
  }
  if (!anchorArgs.length) console.warn("No --trust-anchor given: every wallet response will be rejected as an untrusted issuer.");

  const readerKey = await crypto.subtle.importKey("pkcs8", Uint8Array.from(derBlocks(read(readerKeyFile), "PRIVATE KEY")[0]!).buffer, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
    .catch(() => fail(`${readerKeyFile} is not a PKCS#8 P-256 private key.`));
  const signer = webCryptoReaderAuthSigner(readerKey, derBlocks(read(readerChainFile), "CERTIFICATE"));
  const presentation: PresentationAdapter[] = [profile === "openid4vp"
    ? createOpenId4VpAdapter({ signer, trustMode, ...(values["rp-metadata"] ? { rpMetadata: new Uint8Array(read(userPath(values["rp-metadata"]))) } : {}) })
    : createAnnexCAdapter({ readerAuthSigner: signer })];

  const clock = new AdjustableClock();
  const registryDocument = DEFAULT_FIELD_REGISTRY;
  const registry = FieldRegistry.load(registryDocument);
  const offer = await publishOffer({
    spec: "no-identity/0.2", offer_id: "pa1427-lax-sfo", version: 1,
    service: { id: origin, name: SERVICE_NAME },
    title: "Los Angeles to San Francisco",
    terms: {
      summary: "Nonstop · Economy · 1 carry-on bag",
      date: new Date(clock.nowMs() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10),
      price: { amount: "129.00", currency: "USD" },
      flight: "PA 1427",
      departs: "07:30 LAX",
      arrives: "08:57 SFO",
    },
    required_fields: fields, accepted_doc_types: docTypes,
    retention_days: 0, expires_at: clock.nowSeconds() + 24 * 3600,
  }, { key: await loadSigningKey("provider-key.json"), registry, clock }).catch(error => fail(`The demo offer is not valid: ${error.message}`));

  const reservations = new Map<string, Reservation>();
  const sink: BookingSink = {
    async reserve(reservation) {
      if (reservations.has(reservation.reservation_key)) return;
      reservations.set(reservation.reservation_key, reservation);
      const passenger = Object.entries(reservation.passenger);
      hooks.log(`Reservation recorded (${reservations.size} in total) for ${reservation.offer_id}: ${passenger.map(([id, value]) => showValues ? `${id}=${JSON.stringify(value)}` : `${id} (${[...value].length} characters)`).join(", ")}`);
      hooks.onReservation?.({ offer_id: reservation.offer_id, fields: passenger.map(([id, value]) => ({ id, length: [...value].length, ...(showValues ? { value } : {}) })) });
    },
    async lookup(key) { return reservations.has(key); },
  };
  const app = createBookingService({
    serviceId: origin, serviceName: offer.offer.service.name, origin,
    currentOffer: id => id === offer.offer.offer_id ? offer : undefined, catalogOffers: () => [offer],
    registry, registryDocument, linkedAgentKeys: [readJson("agent-key.public.json")],
    presentation, trustAnchors, environment: "test",
    store: new MemoryTransactionStore(), clock, shareTtlSeconds: 600, continuationTtlSeconds: 600,
    sink: hooks.wrapSink?.(sink) ?? sink,
    log: event => {
      hooks.log(`[provider] ${[event.event, event.txn_id, event.code, event.reason && `(${event.reason})`].filter(Boolean).join(" ")}`);
      hooks.onEvent?.(event);
    },
  });

  return { app, origin, port, profile, protocol: presentation[0]!.protocol, fields, docTypes, offer, showValues };
}
