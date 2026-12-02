// The hand-written JWS payload schemas describe what the SDK signs.

import { readFileSync } from "node:fs";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, generateSigningKey, publishOffer } from "@no-identity/protocol";
import { authorizeBooking, readOffer } from "../src/agent.ts";
import { ext202Offer } from "./fixtures/ext202.ts";
import { clock as newClock } from "./helpers.ts";

const load = (file: string) => JSON.parse(readFileSync(new URL(`../../../docs/schemas/documents/${file}`, import.meta.url), "utf8")) as { required: string[]; properties: Record<string, { const?: unknown }> };

function conforms(payload: Record<string, unknown>, schema: ReturnType<typeof load>) {
  for (const key of schema.required) expect(payload, `missing ${key}`).toHaveProperty(key);
  for (const [key, prop] of Object.entries(schema.properties)) if ("const" in prop) expect(payload[key]).toBe(prop.const);
}

describe("no-identity/0.2 published schemas", () => {
  it("the signed offer and booking intent payloads match their schemas", async () => {
    const clock = newClock();
    const registry = FieldRegistry.load(DEFAULT_FIELD_REGISTRY);
    const serviceKey = await generateSigningKey();
    const pub = await publishOffer(ext202Offer(clock.nowSeconds()), { key: serviceKey, registry, clock });
    conforms(decodeJwt(pub.jws), load("offer-jws-payload.schema.json"));
    const read = await readOffer(pub.jws, { serviceId: pub.offer.service.id, serviceKeys: [serviceKey.publicJwk], registry, clock });
    if (!read.ok) throw new Error(read.code);
    const intent = await authorizeBooking(read.value, { agentKey: await generateSigningKey(), passengerRef: "P1", clock });
    conforms(decodeJwt(intent), load("booking-intent-payload.schema.json"));
  });
});
