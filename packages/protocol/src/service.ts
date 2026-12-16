// Service side of the no-identity/0.2 catalog and booking-authorization contract (EXPERIMENTAL).
//
// A booking service publishes offers from its own catalog, signs each one, and accepts a
// booking intent only when it names the current version of an offer, comes from a linked
// agent key, is short-lived and is used once. Consent to share identity is a separate
// approval (the wallet's); nothing here reads or stores identity values.

import type { JWK } from "jose";
import type { Clock } from "./clock.ts";
import { signJws, verifyJws } from "./jws.ts";
import type { SigningKey } from "./keys.ts";
import type { JtiStore } from "./proof.ts";
import { FieldRegistry, distinctElements, sourcesFor, type ElementSource, type MdocElement } from "./fields.ts";
import { INTENT_TYP, MAX_INTENT_LIFETIME_SECONDS, OFFER_TYP, OfferDocument, SPEC, checkOfferFields, offerHash, type OfferProblem } from "./offer.ts";

export { FieldRegistry, MAX_ELEMENT_SOURCES, distinctElements, sourcesFor, type ElementSource, type FieldEntry, type MdocElement, type RegistryDocument } from "./fields.ts";
export { OfferDocument, SPEC, OFFER_TYP, INTENT_TYP, MAX_ELEMENT_COMBINATIONS, MAX_INTENT_LIFETIME_SECONDS, offerHash, checkOfferFields, type OfferProblem } from "./offer.ts";
export { canonicalJson } from "./canonical.ts";

/** Matches the JWS verifier's tolerance; an intent may not claim to be issued later than this. */
const CLOCK_SKEW_SECONDS = 5;

export class OfferRejected extends Error {
  constructor(readonly problems: OfferProblem[] | string) {
    super(typeof problems === "string" ? problems : `offer rejected: ${problems.map((p) => `${p.code}:${p.field}`).join(", ")}`);
  }
}

export interface PublishedOffer {
  offer: OfferDocument;
  offer_sha256: string;
  /** The `no-identity-offer+jwt` an agent verifies against the service's pinned key. */
  jws: string;
}

/** Validates an offer from the service's own catalog against the registry and signs it. */
export async function publishOffer(input: unknown, opts: { key: SigningKey; registry: FieldRegistry; clock: Clock }): Promise<PublishedOffer> {
  const parsed = OfferDocument.safeParse(input);
  if (!parsed.success) throw new OfferRejected(`invalid offer document: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const offer = parsed.data;
  const now = opts.clock.nowSeconds();
  if (offer.expires_at <= now) throw new OfferRejected("offer already expired");
  const problems = checkOfferFields(offer, opts.registry);
  if (problems.length) throw new OfferRejected(problems);
  const offer_sha256 = offerHash(offer);
  const jws = await signJws({ spec: SPEC, offer, offer_sha256 }, opts.key, {
    typ: OFFER_TYP,
    issuedAtSeconds: now,
    expiresAtSeconds: offer.expires_at,
    issuer: offer.service.id,
  });
  return { offer, offer_sha256, jws };
}

export interface RequestedField {
  field: string;
  /** Registry entries that can supply the field, most preferred first. */
  sources: readonly ElementSource[];
  /** The distinct elements of `sources`, in the same order. */
  elements: readonly MdocElement[];
}

/**
 * What to request for an accepted offer and the document type the user presents: one entry per
 * required field. Any one of a field's sources supplies it. With `protocol`, only the sources a
 * request in that Digital Credentials protocol uses.
 */
export function requestedFields(offer: OfferDocument, registry: FieldRegistry, docType: string, protocol?: string): RequestedField[] {
  if (!offer.accepted_doc_types.includes(docType)) throw new OfferRejected(`document type ${docType} is not accepted for this offer`);
  return offer.required_fields.map((field) => {
    const sources = sourcesFor(registry.elementsFor(field, docType) ?? [], protocol);
    if (!sources.length) throw new OfferRejected([{ code: "unmapped_field", field, doc_type: docType }]);
    return { field, sources: [...sources], elements: distinctElements(sources) };
  });
}

export type IntentFailure =
  | "intent_invalid"
  | "agent_not_linked"
  | "offer_unknown"
  | "offer_changed"
  | "offer_expired"
  | "lifetime_too_long"
  | "replayed";

export interface AcceptedIntent {
  offer_id: string;
  offer_version: number;
  offer_sha256: string;
  passenger_ref: string;
  agent_kid: string;
  jti: string;
  expires_at: number;
}

export interface VerifyIntentOptions {
  /** This service's id; the intent's audience. */
  serviceId: string;
  /** Public keys of agents the user linked to this service. Anything else is a stranger. */
  linkedAgentKeys: readonly JWK[];
  /** The service's current published offer for an id, or undefined. */
  currentOffer: (offerId: string) => PublishedOffer | undefined;
  jtis: JtiStore;
  clock: Clock;
}

/**
 * Accepts a booking authorization only for the current, unexpired version of the offer it names.
 * A changed offer (new terms, fields, price or version) yields `offer_changed`: ask the user again.
 */
export async function verifyBookingIntent(token: string, opts: VerifyIntentOptions): Promise<{ ok: true; intent: AcceptedIntent } | { ok: false; code: IntentFailure }> {
  const v = await verifyJws(token, { typ: INTENT_TYP, clock: opts.clock, pinned: opts.linkedAgentKeys, audience: opts.serviceId });
  if (!v.ok) return { ok: false, code: v.code === "unknown_kid" ? "agent_not_linked" : "intent_invalid" };
  const p = v.payload as Record<string, unknown>;
  const iat = p.iat as number;
  const exp = p.exp as number;
  if (p.spec !== SPEC || typeof p.offer_id !== "string" || typeof p.offer_sha256 !== "string" || typeof p.passenger_ref !== "string" || typeof p.jti !== "string" || typeof iat !== "number" || typeof exp !== "number") {
    return { ok: false, code: "intent_invalid" };
  }
  const now = opts.clock.nowSeconds();
  if (iat > now + CLOCK_SKEW_SECONDS) return { ok: false, code: "intent_invalid" };
  if (exp - iat > MAX_INTENT_LIFETIME_SECONDS || exp - now > MAX_INTENT_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) return { ok: false, code: "lifetime_too_long" };
  const current = opts.currentOffer(p.offer_id);
  if (!current) return { ok: false, code: "offer_unknown" };
  if (current.offer_sha256 !== p.offer_sha256) return { ok: false, code: "offer_changed" };
  if (current.offer.expires_at <= now) return { ok: false, code: "offer_expired" };
  const replayKey = `${v.kid}:${p.jti}`;
  if (opts.jtis.seen(replayKey)) return { ok: false, code: "replayed" };
  opts.jtis.record(replayKey, exp);
  return {
    ok: true,
    intent: {
      offer_id: p.offer_id,
      offer_version: current.offer.version,
      offer_sha256: p.offer_sha256,
      passenger_ref: p.passenger_ref,
      agent_kid: v.kid,
      jti: p.jti,
      expires_at: exp,
    },
  };
}

export { DEFAULT_FIELD_REGISTRY, GOOGLE_ID_PASS, MDL, PHOTO_ID } from "./registry.ts";
