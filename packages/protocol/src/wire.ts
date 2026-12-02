// Strict schemas for the JSON an agent and a booking service exchange in the no-identity/0.2 flow. They
// carry offer terms, field ids and labels, states, a share link, a continuation and a booking
// locator, never identity values.

import { z } from "zod";
import { FIELD_ID } from "./fields.ts";
import { SPEC } from "./offer.ts";

const Sha = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const Jws = z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).max(16384);
export const TxnIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const CatalogResponse = z.strictObject({
  spec: z.literal(SPEC),
  service: z.strictObject({ id: z.url(), name: z.string().min(1).max(120) }),
  registry: z.strictObject({ registry: z.literal("no-identity/0.2-fields"), version: z.number().int().min(1), sha256: Sha, url: z.url().optional() }),
  offers: z.array(z.strictObject({ offer_id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), version: z.number().int().min(1), offer_sha256: Sha, jws: Jws })).max(200),
});

export const AGENT_STATES = ["awaiting_approval", "identity_accepted", "completing", "completed", "declined", "expired", "cancelled", "failed", "outcome_unknown", "authorization_required"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const CreateTransactionRequest = z.strictObject({ booking_intent: Jws });

export const TransactionStatus = z.strictObject({
  txn_id: TxnIdSchema,
  state: z.enum(AGENT_STATES),
  offer_id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  offer_version: z.number().int().min(1),
  offer_sha256: Sha,
  fields: z.array(z.strictObject({ id: z.string().regex(FIELD_ID), label: z.string().min(1).max(80) })).max(32),
  share: z.strictObject({ url: z.url(), label: z.string().min(1).max(120), expires_at: z.number().int().positive() }).optional(),
  continuation: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional(),
  locator: z.string().regex(/^[A-Z0-9]{4,12}$/).optional(),
});
export type TransactionStatus = z.infer<typeof TransactionStatus>;

export const CompleteRequest = z.strictObject({ continuation: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/), idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) });
export const CompleteResponse = z.strictObject({
  txn_id: TxnIdSchema,
  state: z.literal("completed"),
  locator: z.string().regex(/^[A-Z0-9]{4,12}$/),
  identity_check: z.strictObject({ status: z.literal("accepted"), fields: z.array(z.string().regex(FIELD_ID)).max(32) }),
});
export const CompletePending = z.strictObject({ txn_id: TxnIdSchema, state: z.enum(["completing", "outcome_unknown"]) });

export const ERROR_CODES = ["agent_not_linked", "offer_unknown", "offer_changed", "offer_expired", "lifetime_too_long", "replayed", "intent_invalid", "not_found", "conflict", "invalid_request", "invalid_response", "rate_limited"] as const;
export const ErrorBody = z.strictObject({ error: z.enum(ERROR_CODES) });
export type ServiceErrorCode = (typeof ERROR_CODES)[number];
