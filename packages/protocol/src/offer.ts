// Offer document: a booking service publishes each offer from its own catalog as a
// signed, versioned document. The offer hash binds the user's booking authorization
// to exactly these terms and fields.

import { z } from "zod";
import { contentHash } from "./canonical.ts";
import { FIELD_ID, distinctElements, type FieldRegistry } from "./fields.ts";

export const SPEC = "no-identity/0.2";
export const OFFER_TYP = "no-identity-offer+jwt";
export const INTENT_TYP = "no-identity-booking-intent+jwt";
export const MAX_INTENT_LIFETIME_SECONDS = 600;
/** Per document type, the most combinations of alternative elements an offer's fields may have. */
export const MAX_ELEMENT_COMBINATIONS = 64;

export const OfferDocument = z
  .object({
    spec: z.literal(SPEC),
    offer_id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    version: z.number().int().min(1),
    service: z.object({ id: z.url(), name: z.string().min(1).max(120) }).strict(),
    title: z.string().min(1).max(200),
    terms: z
      .object({
        summary: z.string().min(1).max(2000),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        price: z.object({ amount: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/), currency: z.string().regex(/^[A-Z]{3}$/) }).strict(),
      })
      .catchall(z.string().max(2000)),
    required_fields: z.array(z.string().regex(FIELD_ID)).min(1).max(32),
    accepted_doc_types: z.array(z.string().min(1)).min(1).max(8)
      .refine(types => new Set(types).size === types.length, "Document types must be unique")
      .meta({ uniqueItems: true }),
    retention_days: z.number().int().min(0).max(3650),
    expires_at: z.number().int().positive(),
  })
  .strict();
export type OfferDocument = z.infer<typeof OfferDocument>;

export const offerHash = (offer: OfferDocument): string => contentHash(offer);

export type OfferProblem =
  | { code: "duplicate_field"; field: string }
  | { code: "unknown_field"; field: string }
  | { code: "unmapped_field"; field: string; doc_type: string }
  | { code: "too_many_alternatives"; field: string; doc_type: string };

/**
 * Every required field must be known, every accepted document type must be able to supply it, and
 * the combinations of alternative elements per document type must stay within MAX_ELEMENT_COMBINATIONS.
 */
export function checkOfferFields(offer: OfferDocument, registry: FieldRegistry): OfferProblem[] {
  const problems: OfferProblem[] = [];
  const seen = new Set<string>();
  const combinations = new Map<string, number>();
  for (const field of offer.required_fields) {
    if (seen.has(field)) problems.push({ code: "duplicate_field", field });
    seen.add(field);
    if (!registry.get(field)) {
      problems.push({ code: "unknown_field", field });
      continue;
    }
    for (const docType of offer.accepted_doc_types) {
      const sources = registry.elementsFor(field, docType);
      if (!sources) { problems.push({ code: "unmapped_field", field, doc_type: docType }); continue; }
      const before = combinations.get(docType) ?? 1, after = before * distinctElements(sources).length;
      combinations.set(docType, after);
      if (before <= MAX_ELEMENT_COMBINATIONS && after > MAX_ELEMENT_COMBINATIONS) problems.push({ code: "too_many_alternatives", field, doc_type: docType });
    }
  }
  return problems;
}
