// A flight offer expressed as catalog data. Regression fixture only.

import { MDL, PHOTO_ID } from "@no-identity/protocol";

export function ext202Offer(nowSeconds: number) {
  return {
    spec: "no-identity/0.2",
    offer_id: "EXT202",
    version: 1,
    service: { id: "https://example-travel.test", name: "Example Travel" },
    title: "Paris CDG to San Francisco",
    terms: { summary: "CDG-SFO (synthetic fixture)", date: "2030-06-01", price: { amount: "250.00", currency: "EUR" } },
    required_fields: ["person.given_name", "person.family_name", "person.birth_date"],
    accepted_doc_types: [MDL, PHOTO_ID],
    retention_days: 30,
    expires_at: nowSeconds + 3600,
  };
}
