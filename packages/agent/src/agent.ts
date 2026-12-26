// Agent side of the no-identity/0.2 catalog and booking-authorization contract (EXPERIMENTAL).
//
// The agent verifies a service-signed offer, renders it generically for the user (terms
// and field labels, never values), and, after the user approves in chat, signs a booking
// intent bound to that exact offer hash. It has no identity types and needs no code for a
// new offer or a new registered field.

import type { JWK } from "jose";
import { FieldRegistry, INTENT_TYP, MAX_INTENT_LIFETIME_SECONDS, OFFER_TYP, OfferDocument, SPEC, checkOfferFields, offerHash, randomId, signJws, verifyJws, type Clock, type SigningKey } from "@no-identity/protocol";

export { AdjustableClock, FieldRegistry, generateSigningKey, importSigningKey, type Clock, type RegistryDocument, type SigningKey } from "@no-identity/protocol";
export { OfferDocument, SPEC, OFFER_TYP, INTENT_TYP, MAX_INTENT_LIFETIME_SECONDS } from "@no-identity/protocol";

export interface OfferView {
  offer_id: string;
  version: number;
  service: { id: string; name: string };
  title: string;
  summary: string;
  date: string;
  price: string;
  /** Other service-defined terms, shown as-is. */
  extra_terms: Record<string, string>;
  /** Labels of the identity fields the user will be asked to share in their wallet. */
  fields: string[];
  retention_days: number;
  expires_at: number;
}

export interface VerifiedOffer {
  offer: OfferDocument;
  offer_sha256: string;
  view: OfferView;
}

export type OfferFailure = "offer_invalid" | "service_mismatch" | "hash_mismatch" | "unknown_field" | "offer_expired";

/** Verifies a `no-identity-offer+jwt` against the service's pinned keys and builds what the chat shows. */
export async function readOffer(
  jws: string,
  opts: { serviceId: string; serviceKeys: readonly JWK[]; registry: FieldRegistry; clock: Clock },
): Promise<{ ok: true; value: VerifiedOffer } | { ok: false; code: OfferFailure }> {
  const v = await verifyJws(jws, { typ: OFFER_TYP, clock: opts.clock, pinned: opts.serviceKeys, issuer: opts.serviceId });
  if (!v.ok) return { ok: false, code: v.code === "expired" ? "offer_expired" : "offer_invalid" };
  const p = v.payload as Record<string, unknown>;
  const parsed = OfferDocument.safeParse(p.offer);
  if (p.spec !== SPEC || !parsed.success) return { ok: false, code: "offer_invalid" };
  const offer = parsed.data;
  if (offer.service.id !== opts.serviceId) return { ok: false, code: "service_mismatch" };
  if (offer.expires_at <= opts.clock.nowSeconds()) return { ok: false, code: "offer_expired" };
  const hash = offerHash(offer);
  if (hash !== p.offer_sha256) return { ok: false, code: "hash_mismatch" };
  if (checkOfferFields(offer, opts.registry).some((x) => x.code === "unknown_field" || x.code === "duplicate_field")) return { ok: false, code: "unknown_field" };
  const { summary, date, price, ...extra } = offer.terms;
  return {
    ok: true,
    value: {
      offer,
      offer_sha256: hash,
      view: {
        offer_id: offer.offer_id,
        version: offer.version,
        service: offer.service,
        title: offer.title,
        summary,
        date,
        price: `${price.amount} ${price.currency}`,
        extra_terms: extra as Record<string, string>,
        fields: offer.required_fields.map((f) => opts.registry.label(f) as string),
        retention_days: offer.retention_days,
        expires_at: offer.expires_at,
      },
    },
  };
}

/**
 * Signs the user's chat approval of one exact offer as a booking intent. The intent is the
 * booking authorization; sharing identity in the wallet is a separate consent.
 */
export async function authorizeBooking(
  offer: VerifiedOffer,
  opts: { agentKey: SigningKey; passengerRef: string; clock: Clock; lifetimeSeconds?: number },
): Promise<string> {
  const lifetime = opts.lifetimeSeconds ?? 300;
  if (lifetime <= 0 || lifetime > MAX_INTENT_LIFETIME_SECONDS) throw new Error(`intent lifetime must be 1..${MAX_INTENT_LIFETIME_SECONDS} seconds`);
  const now = opts.clock.nowSeconds();
  const exp = Math.min(now + lifetime, offer.offer.expires_at);
  if (exp <= now) throw new Error("offer expired");
  const jti = randomId("bi");
  return signJws(
    { spec: SPEC, offer_id: offer.offer.offer_id, offer_sha256: offer.offer_sha256, passenger_ref: opts.passengerRef },
    opts.agentKey,
    { typ: INTENT_TYP, issuedAtSeconds: now, expiresAtSeconds: exp, audience: offer.offer.service.id, jti },
  );
}

export { DEFAULT_FIELD_REGISTRY } from "@no-identity/protocol";
export {
  AgentClient,
  AgentClientError,
  describeOffer,
  shareButton,
  CatalogResponse,
  TransactionStatus,
  CreateTransactionRequest,
  CompleteRequest,
  CompleteResponse,
  CompletePending,
  ErrorBody,
  AGENT_STATES,
  type AgentState,
  type AgentClientErrorCode,
  type CatalogResult,
  type ClientOptions,
  type WaitForCompletionOptions,
} from "./agent-client.ts";
