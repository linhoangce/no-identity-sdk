// A booking service that is not Example Travel. It defines its own offers, terms and
// required fields as data, and its own extra registry field and document type, and talks
// to the SDK only through the public service entry point.

import { randomBytes } from "node:crypto";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, PHOTO_ID, generateSigningKey, publishOffer, type Clock, type RegistryDocument } from "@no-identity/protocol";

const rand = (n = 6) => randomBytes(n).toString("hex");

/** A synthetic membership credential type and field that appear nowhere in the SDK. */
export const MEMBERSHIP_DOC = `org.example.membership.${rand(3)}`;
export const MEMBER_FIELD = `membership.tier_${rand(3)}`;

export function foreignRegistryDocument(): RegistryDocument {
  return {
    ...DEFAULT_FIELD_REGISTRY,
    version: DEFAULT_FIELD_REGISTRY.version + 1,
    fields: [
      ...DEFAULT_FIELD_REGISTRY.fields.map((f) =>
        f.id === "person.given_name" || f.id === "person.birth_date"
          ? { ...f, elements: { ...f.elements, [MEMBERSHIP_DOC]: [{ namespace: `${MEMBERSHIP_DOC}.ns`, element: f.id.split(".")[1]! }] } }
          : f,
      ),
      { id: MEMBER_FIELD, label: "membership tier", format: "[A-Z]{1,8}", elements: { [MEMBERSHIP_DOC]: [{ namespace: `${MEMBERSHIP_DOC}.ns`, element: "tier" }] } },
    ],
  };
}

export async function startForeignService(clock: Clock) {
  const id = `https://svc-${rand(4)}.example.test`;
  const key = await generateSigningKey();
  const registry = FieldRegistry.load(foreignRegistryDocument());
  const now = clock.nowSeconds();
  const catalog = [
    {
      spec: "no-identity/0.2",
      offer_id: `FX-${rand(4).toUpperCase()}`,
      version: 1,
      service: { id, name: `Foreign Rail ${rand(2)}` },
      title: `Night train ${rand(2)} to ${rand(2)}`,
      terms: {
        summary: `Sleeper berth, ${1 + (randomBytes(1)[0]! % 4)} nights, synthetic test offer`,
        date: "2031-03-14",
        price: { amount: `${100 + (randomBytes(1)[0]! % 200)}.50`, currency: "CHF" },
        cancellation: "Free until 48 hours before departure",
        berth_class: `class-${rand(1)}`,
      },
      required_fields: ["person.given_name", "person.birth_date", MEMBER_FIELD],
      accepted_doc_types: [MEMBERSHIP_DOC],
      retention_days: 30,
      expires_at: now + 3600,
    },
    {
      spec: "no-identity/0.2",
      offer_id: `FX-${rand(4).toUpperCase()}`,
      version: 3,
      service: { id, name: "Foreign Rail" },
      title: "Border crossing seat",
      terms: { summary: "Seat reservation with passport check", date: "2031-04-01", price: { amount: "42", currency: "EUR" } },
      required_fields: ["person.given_name", "person.family_name", "person.nationality", "document.passport_number"],
      accepted_doc_types: [PHOTO_ID],
      retention_days: 7,
      expires_at: now + 3600,
    },
  ];
  const published = new Map<string, Awaited<ReturnType<typeof publishOffer>>>();
  for (const o of catalog) published.set(o.offer_id, await publishOffer(o, { key, registry, clock }));
  return { id, key, registry, registryDocument: foreignRegistryDocument(), catalog, published, docTypes: { MEMBERSHIP_DOC, MDL, PHOTO_ID } };
}
