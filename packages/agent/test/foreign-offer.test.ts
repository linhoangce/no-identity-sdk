// Conformance: a booking service that is not in this repo publishes an offer from its own
// catalog, with its own terms, a registry field and a document type unknown to the SDK, and
// an agent completes the authorization. Neither SDK changes for it.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { requestedElements, verifyBookingIntent } from "@no-identity/protocol";
import { MemoryJtis, clock as newClock } from "./helpers.ts";
import { startForeignAgent } from "./foreign-service/agent.ts";
import { startForeignService } from "./foreign-service/catalog.ts";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const SDK_SOURCE_DIRS = [join(PACKAGE_DIR, "src"), join(PACKAGE_DIR, "..", "protocol", "src")];

describe("foreign offer (service-defined catalog, unchanged SDKs)", () => {
  it("an independent service's own offers are authorized by an independent agent", async () => {
    const clock = newClock();
    const svc = await startForeignService(clock);
    const agent = await startForeignAgent(clock);
    const jtis = new MemoryJtis();
    const sdkSource = SDK_SOURCE_DIRS.flatMap((dir) => readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"))).join("\n");

    for (const entry of svc.catalog) {
      const published = svc.published.get(entry.offer_id)!;
      expect(sdkSource).not.toContain(entry.offer_id);
      let shown: any;
      const res = await agent.book(published.jws, { id: svc.id, keys: [svc.key.publicJwk], registry: svc.registryDocument }, (v) => ((shown = v), true));
      if (!res.ok) throw new Error(res.code);
      expect(shown).toMatchObject({ offer_id: entry.offer_id, title: entry.title, summary: entry.terms.summary, date: entry.terms.date, price: `${entry.terms.price.amount} ${entry.terms.price.currency}` });
      expect(shown.fields).toEqual(entry.required_fields.map((f) => svc.registry.label(f)));
      const accepted = await verifyBookingIntent(res.intent, { serviceId: svc.id, linkedAgentKeys: [agent.key.publicJwk], currentOffer: (id) => svc.published.get(id), jtis, clock });
      expect(accepted).toMatchObject({ ok: true, intent: { offer_id: entry.offer_id, offer_version: entry.version, agent_kid: agent.key.kid } });
      for (const docType of entry.accepted_doc_types) expect(requestedElements(published.offer, svc.registry, docType)).toHaveLength(entry.required_fields.length);
    }
    expect(sdkSource).not.toContain(svc.docTypes.MEMBERSHIP_DOC);
  });

  it("extra service terms reach the user unchanged", async () => {
    const clock = newClock();
    const svc = await startForeignService(clock);
    const agent = await startForeignAgent(clock);
    const first = svc.catalog[0]!;
    let shown: any;
    await agent.book(svc.published.get(first.offer_id)!.jws, { id: svc.id, keys: [svc.key.publicJwk], registry: svc.registryDocument }, (v) => ((shown = v), false));
    expect(shown.extra_terms).toEqual({ cancellation: first.terms.cancellation, berth_class: first.terms.berth_class });
  });

  it("the integrations reach the SDK only through its public entry points", () => {
    for (const f of ["catalog.ts", "agent.ts"]) {
      const src = readFileSync(join(PACKAGE_DIR, "test", "foreign-service", f), "utf8");
      const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!).filter((p) => p.startsWith(".") || p.startsWith("@no-identity/"));
      expect(imports.length).toBeGreaterThan(0);
      expect(imports.every((p) => p === "@no-identity/protocol" || p === "@no-identity/agent")).toBe(true);
    }
  });
});
