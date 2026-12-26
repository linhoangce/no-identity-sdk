// The personal-agent client against a synthetic service at the documented no-identity/0.2 interface:
// chat-started flow from a signed catalog offer through status and authorized completion, with
// every byte the agent receives scanned for the synthetic identity values.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSigningKey } from "@no-identity/protocol";
import { AgentClientError, DEFAULT_FIELD_REGISTRY, AgentClient, describeOffer, shareButton } from "../src/agent.ts";
import { clock as newClock } from "./helpers.ts";
import { startSyntheticService, type Faults } from "./synthetic-service/service.ts";

const IDENTITY = { "person.given_name": "Quorvandel", "person.family_name": "Vexmirtha", "person.birth_date": "1987-02-29" };
const CANARIES = [...Object.values(IDENTITY), "19870229"];

async function setup(faults: Faults = {}) {
  const clock = newClock();
  const svc = await startSyntheticService(clock, faults);
  await svc.publish("SLEEPER-7", 1, "189.00");
  const agentKey = await generateSigningKey();
  svc.link(agentKey.publicJwk);
  const received: string[] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    const res = await svc.fetchImpl(input, init);
    received.push(await res.clone().text());
    return res;
  };
  const client = new AgentClient({ serviceId: svc.id, serviceKeys: [svc.key.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey, clock, fetchImpl: recordingFetch });
  return { clock, svc, client, agentKey, received };
}

const expectNoIdentity = (received: string[], ...held: unknown[]) => {
  const all = [...received, ...held.map((h) => JSON.stringify(h))].join("\n");
  for (const c of CANARIES) expect(all).not.toContain(c);
};

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AgentClientError) return e.code;
    throw e;
  }
  return "no_error";
}

describe("no-identity/0.2 personal-agent client", () => {
  describe("waitForCompletion", () => {
    const options = { timeoutSeconds: 5, intervalSeconds: 2 };
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("polls after the wallet step and returns only the completed state and locator", async () => {
      const { svc, client, received } = await setup();
      const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
      const advance = vi.spyOn(client, "advance");
      const waiting = client.waitForCompletion(created.txn_id, { ...options, intervalSeconds: 0.5 });
      expect(await advance.mock.results[0]!.value).toMatchObject({ state: "awaiting_approval" });
      svc.acceptIdentity(created.txn_id, IDENTITY);
      await vi.advanceTimersByTimeAsync(499);
      expect(advance).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(advance).toHaveBeenCalledTimes(2);
      const result = await waiting;
      expect(result).toEqual({ state: "completed", locator: expect.stringMatching(/^[A-Z0-9]{6}$/) });
      expect(svc.bookings).toHaveLength(1);
      expectNoIdentity(received, created, result);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(["authorization_required", "expired", "declined", "cancelled", "failed"] as const)("stops immediately on %s", async state => {
      const { client } = await setup();
      const advance = vi.spyOn(client, "advance").mockResolvedValue({ state });
      expect(await client.waitForCompletion("txn_test", options)).toEqual({ state });
      expect(advance).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("times out between polls without starting another attempt or reporting a cancellation", async () => {
      const { client } = await setup();
      const advance = vi.spyOn(client, "advance").mockResolvedValueOnce({ state: "completing" }).mockResolvedValue({ state: "outcome_unknown" });
      const waiting = code(client.waitForCompletion("txn_test", options));
      await vi.advanceTimersByTimeAsync(5000);
      expect(await waiting).toBe("timeout");
      expect(advance).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("counts time spent in advance against the client's deadline", async () => {
      const { client, clock } = await setup();
      vi.spyOn(client, "advance").mockImplementation(async () => {
        clock.advanceSeconds(options.timeoutSeconds);
        return { state: "awaiting_approval" };
      });
      expect(await code(client.waitForCompletion("txn_test", options))).toBe("timeout");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("times out a stalled status request and never completes from its late reply", async () => {
      const { svc, client, received } = await setup();
      const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
      svc.acceptIdentity(created.txn_id, IDENTITY);
      const fetch = svc.fetchImpl;
      let release!: () => void;
      const stalled = new Promise<void>(resolve => { release = resolve; });
      const started = new Promise<AbortSignal>(resolve => {
        vi.spyOn(svc, "fetchImpl").mockImplementationOnce(async (input, init) => {
          resolve(init!.signal!);
          await stalled;
          return fetch(input, init);
        });
      });
      const advance = vi.spyOn(client, "advance");
      const waiting = code(client.waitForCompletion(created.txn_id, options));
      const signal = await started;
      await vi.advanceTimersByTimeAsync(5000);
      expect(await waiting).toBe("timeout");
      expect(signal.aborted).toBe(true);
      release();
      expect(await code(advance.mock.results[0]!.value)).toBe("timeout");
      expect(svc.bookings).toEqual([]);
      expectNoIdentity(received);
    });

    it("rejects invalid timing options before contacting the provider", async () => {
      const { client, received } = await setup();
      for (const seconds of [0, -1, NaN, Infinity, 2_147_484]) {
        await expect(client.waitForCompletion("txn_test", { ...options, intervalSeconds: seconds })).rejects.toThrow(RangeError);
        await expect(client.waitForCompletion("txn_test", { ...options, timeoutSeconds: seconds })).rejects.toThrow(RangeError);
      }
      expect(received).toEqual([]);
    });

    it("honors cancellation before polling and while waiting between attempts", async () => {
      const { client } = await setup();
      const advance = vi.spyOn(client, "advance").mockResolvedValue({ state: "awaiting_approval" });
      const controller = new AbortController();
      const wait = () => client.waitForCompletion("txn_test", { ...options, signal: controller.signal });
      const waiting = wait();
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await expect(waiting).rejects.toBe(controller.signal.reason);
      await expect(wait()).rejects.toBe(controller.signal.reason);
      expect(advance).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("books a signed catalog offer from chat approval to completion without receiving identity values", async () => {
    const { svc, client, received } = await setup();
    const catalog = await client.listOffers();
    expect(catalog.rejected).toEqual([]);
    const offer = catalog.offers[0]!;
    const chat = describeOffer(offer.view);
    expect(chat).toContain("Overnight sleeper, synthetic");
    expect(chat).toContain("189.00 EUR");
    expect(chat).toContain("given name, family name, date of birth");

    const created = await client.authorizeAndCreate(offer, { passengerRef: "P1" });
    expect(created.state).toBe("awaiting_approval");
    expect(shareButton(created)).toEqual({ label: "Share ID with Synthetic Rail", url: `${svc.id}/no-identity/share/${created.txn_id}` });
    expect(await client.advance(created.txn_id)).toMatchObject({ state: "awaiting_approval" });
    expect(await code(client.complete(created.txn_id))).toBe("not_ready");

    svc.acceptIdentity(created.txn_id, IDENTITY);
    const done = await client.advance(created.txn_id);
    expect(done.state).toBe("completed");
    expect(done.locator).toMatch(/^[A-Z0-9]{6}$/);
    expect(await client.advance(created.txn_id)).toEqual({ state: "completed", locator: done.locator });
    expect(svc.bookings).toEqual([{ txn: created.txn_id, passenger: IDENTITY }]);
    expectNoIdentity(received, catalog, created, done);
  });

  it("does not book when the offer changed after the user approved it", async () => {
    const { svc, client, received } = await setup();
    const offer = (await client.listOffers()).offers[0]!;
    const created = await client.authorizeAndCreate(offer, { passengerRef: "P1" });
    svc.acceptIdentity(created.txn_id, IDENTITY);
    expect((await client.status(created.txn_id)).state).toBe("identity_accepted");
    await svc.publish("SLEEPER-7", 2, "249.00");
    expect(await code(client.complete(created.txn_id))).toBe("offer_changed");
    expect(await client.advance(created.txn_id)).toEqual({ state: "authorization_required" });
    expect(svc.bookings).toEqual([]);
    const fresh = (await client.listOffers()).offers[0]!;
    expect(fresh.view.price).toBe("249.00 EUR");
    expect((await client.authorizeAndCreate(fresh, { passengerRef: "P1" })).offer_version).toBe(2);
    expectNoIdentity(received);
  });

  it("reports authorization_required when the offer changed before the agent saw the identity accepted", async () => {
    const { svc, client } = await setup();
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    svc.acceptIdentity(created.txn_id, IDENTITY);
    await svc.publish("SLEEPER-7", 2, "249.00");
    expect(await client.advance(created.txn_id)).toEqual({ state: "authorization_required" });
    expect(svc.bookings).toEqual([]);
  });

  it("refuses to create a transaction from an offer authorized before it changed", async () => {
    const { svc, client } = await setup();
    const offer = (await client.listOffers()).offers[0]!;
    await svc.publish("SLEEPER-7", 2, "249.00");
    expect(await code(client.authorizeAndCreate(offer, { passengerRef: "P1" }))).toBe("offer_changed");
  });

  it("retries a completion whose reply was lost with the same key, producing one booking", async () => {
    const { svc, client, received } = await setup({ loseFirstCompletionReply: true });
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    svc.acceptIdentity(created.txn_id, IDENTITY);
    expect(await code(client.advance(created.txn_id))).toBe("network_error");
    expect((await client.advance(created.txn_id)).state).toBe("completed");
    expect(svc.bookings).toHaveLength(1);
    expectNoIdentity(received);
  });

  it("an unlinked agent cannot create transactions", async () => {
    const { svc, clock } = await setup();
    const stranger = new AgentClient({ serviceId: svc.id, serviceKeys: [svc.key.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey: await generateSigningKey(), clock, fetchImpl: svc.fetchImpl });
    expect(await code(stranger.authorizeAndCreate((await stranger.listOffers()).offers[0]!, { passengerRef: "P1" }))).toBe("agent_not_linked");
  });

  it("only contacts an HTTPS origin, or http://localhost", async () => {
    const { svc, clock, agentKey } = await setup();
    const client = (serviceId: string) => new AgentClient({ serviceId, serviceKeys: [svc.key.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey, clock, fetchImpl: svc.fetchImpl });
    for (const serviceId of ["http://rail.synthetic.test", "http://127.0.0.1:8787", "https://rail.synthetic.test/path", "ftp://rail.synthetic.test"]) expect(() => client(serviceId)).toThrow("origin_not_allowed");
    for (const serviceId of ["https://rail.synthetic.test", "http://localhost:8787"]) expect(() => client(serviceId)).not.toThrow();
  });

  it("rejects catalogs and offers it cannot verify", async () => {
    const { svc, client, clock, agentKey } = await setup();
    const otherKey = await generateSigningKey();
    const wrongKey = new AgentClient({ serviceId: svc.id, serviceKeys: [otherKey.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey, clock, fetchImpl: svc.fetchImpl });
    expect((await wrongKey.listOffers()).rejected).toEqual([{ offer_id: "SLEEPER-7", code: "offer_invalid" }]);
    const otherRegistry = { ...DEFAULT_FIELD_REGISTRY, version: DEFAULT_FIELD_REGISTRY.version + 1 };
    const wrongRegistry = new AgentClient({ serviceId: svc.id, serviceKeys: [svc.key.publicJwk], registry: otherRegistry, agentKey, clock, fetchImpl: svc.fetchImpl });
    expect(await code(wrongRegistry.listOffers())).toBe("registry_mismatch");
    expect((await client.listOffers()).offers).toHaveLength(1);
  });
  it("verifies a valid catalog larger than the transaction body limit", async () => {
    const { svc, client, received } = await setup();
    await Promise.all(Array.from({ length: 99 }, (_, index) => svc.publish(`SLEEPER-LARGE-${index}`, 1, "189.00")));
    const result = await client.listOffers();
    expect(Buffer.byteLength(received[0]!)).toBeGreaterThan(64 * 1024);
    expect(result.rejected).toEqual([]);
    expect(result.offers).toHaveLength(100);
  });

  it("does not follow redirects", async () => {
    const { client } = await setup({ redirectCatalog: true });
    expect(await code(client.listOffers())).toBe("unexpected_response");
  });

  it.each([
    ["an identity value under an extra key", { leakExtraKey: true }, "unexpected_response"],
    ["an identity value in place of a field label", { leakInLabel: true }, "protocol_violation"],
  ] as const)("refuses a status carrying %s", async (_name, faults, expected) => {
    const { svc, client } = await setup(faults);
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    svc.acceptIdentity(created.txn_id, IDENTITY);
    expect(await code(client.status(created.txn_id))).toBe(expected);
    expect(svc.bookings).toEqual([]);
  });

  it("refuses a share link on another origin", async () => {
    const { client } = await setup({ foreignShareOrigin: true });
    expect(await code(client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" }))).toBe("protocol_violation");
  });

  it("reports a reply cut off after its headers as a network error, then completes once on retry", async () => {
    const { svc, client: _c, clock, agentKey } = await setup();
    let cutNext = false;
    const cutting: typeof fetch = async (input, init) => {
      const res = await svc.fetchImpl(input, init);
      if (!cutNext) return res;
      cutNext = false;
      const body = new ReadableStream({ pull: (c) => c.error(new Error("socket hang up")) });
      return new Response(body, { status: res.status, headers: res.headers });
    };
    const client = new AgentClient({ serviceId: svc.id, serviceKeys: [svc.key.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey, clock, fetchImpl: cutting });
    const created = await client.authorizeAndCreate((await client.listOffers()).offers[0]!, { passengerRef: "P1" });
    svc.acceptIdentity(created.txn_id, IDENTITY);
    await client.status(created.txn_id);
    cutNext = true;
    expect(await code(client.complete(created.txn_id))).toBe("network_error");
    expect((await client.advance(created.txn_id)).state).toBe("completed");
    expect(svc.bookings).toHaveLength(1);
  });

  it("refuses a status reply that names another transaction", async () => {
    const { svc, clock, agentKey } = await setup();
    let swapTo: string | undefined;
    const swapping: typeof fetch = async (input, init) => {
      const res = await svc.fetchImpl(input, init);
      if (!swapTo || !String(input).includes("/no-identity/v1/transactions/")) return res;
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, txn_id: swapTo }), { status: res.status, headers: res.headers });
    };
    const client = new AgentClient({ serviceId: svc.id, serviceKeys: [svc.key.publicJwk], registry: DEFAULT_FIELD_REGISTRY, agentKey, clock, fetchImpl: swapping });
    const offer = (await client.listOffers()).offers[0]!;
    const a = await client.authorizeAndCreate(offer, { passengerRef: "P1" });
    const b = await client.authorizeAndCreate(offer, { passengerRef: "P2" });
    swapTo = b.txn_id;
    expect(await code(client.status(a.txn_id))).toBe("protocol_violation");
  });

  it("only talks about transactions it created", async () => {
    const { client } = await setup();
    expect(await code(client.status("txn_not_mine_123"))).toBe("unknown_transaction");
  });
});
