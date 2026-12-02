// Writes the JSON Schemas for the no-identity/0.2 documents the SDK itself enforces with zod
// test/schemas.test.ts fails if the committed files drift.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { RegistryDocument } from "../src/fields.ts";
import { OfferDocument } from "../src/offer.ts";
import { CatalogResponse, CompletePending, CompleteRequest, CompleteResponse, CreateTransactionRequest, ErrorBody, TransactionStatus } from "../src/wire.ts";

export const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
export const SCHEMA_DIR = join(PACKAGE_DIR, "..", "..", "docs", "schemas", "documents");
export const WIRE_DIR = join(SCHEMA_DIR, "..", "wire");

const P = "Implemented in the offline booking SDKs. Schema generated from the strict zod contract in @no-identity/protocol. ";

export function generatedWireSchemas(): Record<string, string> {
  const entries: [string, z.ZodType, string][] = [
    ["catalog-response", CatalogResponse, "GET {service}/no-identity/v1/offers: the service's current published offers. Agents trust only each entry's signed jws (readOffer against the pinned service key) and require registry.sha256 to equal their pinned registry."],
    ["create-transaction-request", CreateTransactionRequest, "POST {service}/no-identity/v1/transactions with an agent proof by the key that signed the intent. A business agent may relay it unchanged; the service derives offer, fields and recipient from the intent and its own catalog only."],
    ["transaction-status", TransactionStatus, "GET {service}/no-identity/v1/transactions/{txn_id} for the creating agent. Field ids and labels, never values. share only while awaiting_approval (same origin as the service); continuation only while identity_accepted; locator only when completed."],
    ["complete-request", CompleteRequest, "POST {service}/no-identity/v1/transactions/{txn_id}/complete with an agent proof. The service books only if the booking intent's offer hash still equals the current offer."],
    ["complete-response", CompleteResponse, "200 answer to complete-request: the booking locator and the registry ids of the fields the service accepted (never values)."],
    ["complete-pending", CompletePending, "202 answer to complete-request while the booking is in progress or its outcome is uncertain; retry with the same idempotency key."],
    ["error", ErrorBody, "Error body. Intent codes come from verifyBookingIntent. 409 offer_changed on complete means the user must authorize the new offer."],
  ];
  const out: Record<string, string> = {};
  for (const [name, schema, description] of entries) {
    const json = { $id: `urn:no-identity:0.2:${name}`, title: `no-identity/0.2 ${name}`, description: P + description, ...z.toJSONSchema(schema) };
    out[`${name}.schema.json`] = `${JSON.stringify(json, null, 2)}\n`;
  }
  return out;
}

export function generatedSchemas(): Record<string, string> {
  const out: Record<string, string> = {};
  const entries: [string, z.ZodType, string][] = [
    ["offer-document", OfferDocument, "Offer document signed by a booking service (enforced by publishOffer and readOffer)"],
    ["field-registry", RegistryDocument, "Field registry document (enforced by FieldRegistry.load)"],
  ];
  for (const [name, schema, description] of entries) {
    const json = { $id: `urn:no-identity:0.2:${name}`, title: `no-identity/0.2 ${name}`, description, ...z.toJSONSchema(schema) };
    out[`${name}.schema.json`] = `${JSON.stringify(json, null, 2)}\n`;
  }
  return out;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  mkdirSync(SCHEMA_DIR, { recursive: true });
  mkdirSync(WIRE_DIR, { recursive: true });
  for (const [file, text] of Object.entries(generatedSchemas())) writeFileSync(join(SCHEMA_DIR, file), text);
  for (const [file, text] of Object.entries(generatedWireSchemas())) writeFileSync(join(WIRE_DIR, file), text);
  console.log(`schemas written to ${SCHEMA_DIR}`);
}
