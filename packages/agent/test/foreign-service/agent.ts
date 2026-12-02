// A personal agent that is not this repo's reference agent. It talks to the SDK only through
// the public agent entry point and knows nothing about the service's catalog in advance.

import type { JWK } from "jose";
import { FieldRegistry, authorizeBooking, generateSigningKey, readOffer, type Clock, type RegistryDocument } from "@no-identity/agent";

export async function startForeignAgent(clock: Clock) {
  const key = await generateSigningKey();
  return {
    key,
    async book(offerJws: string, service: { id: string; keys: JWK[]; registry: RegistryDocument }, userApproves: (view: unknown) => boolean) {
      const read = await readOffer(offerJws, { serviceId: service.id, serviceKeys: service.keys, registry: FieldRegistry.load(service.registry), clock });
      if (!read.ok) return { ok: false as const, code: read.code };
      if (!userApproves(read.value.view)) return { ok: false as const, code: "user_declined" };
      return { ok: true as const, view: read.value.view, intent: await authorizeBooking(read.value, { agentKey: key, passengerRef: "P1", clock }) };
    },
  };
}
