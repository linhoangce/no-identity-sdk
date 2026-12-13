// The scripted agent of the web demo: fixed wording around the real AgentClient calls. Every
// response it receives and every message it writes is scanned for the synthetic wallet's values.

import { setTimeout as sleep } from "node:timers/promises";
import { AdjustableClock, AgentClient, AgentClientError, DEFAULT_FIELD_REGISTRY, describeOffer, shareButton } from "@no-identity/agent";
import { WALLET_VALUES, loadSigningKey, readJson } from "./shared.ts";
import type { Trace } from "./trace.ts";

type VerifiedOffer = Awaited<ReturnType<AgentClient["listOffers"]>>["offers"][number];
export interface ChatMessage {
  id: number;
  from: "you" | "agent";
  kind: "text" | "offer" | "share" | "booked";
  text: string;
  offer?: VerifiedOffer["view"];
  decision?: "pending" | "approved" | "declined" | "expired";
  share?: { label: string; url: string };
  locator?: string;
}
interface Session {
  id: number;
  messages: ChatMessage[];
  status: string;
  pending?: VerifiedOffer;
  booking?: { txn_id: string; state: string };
  working: boolean;
  following: boolean;
}

const STOPPED = ["authorization_required", "expired", "declined", "cancelled", "failed"];
const ASK_AGAIN = "Nothing was booked; ask me again and I'll show you the current offer for approval.";
// A value counts when it stands alone, so the nationality "CA" does not match the currency "CAD".
const IDENTITY_VALUES = [...new Set(Object.values(WALLET_VALUES))].map(value => new RegExp(`(?<![\\w-])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`));
const identityHits = (text: string) => IDENTITY_VALUES.filter(pattern => pattern.test(text)).length;
const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const pace = () => sleep(600);

export async function createWebAgent(options: { origin: string; port: number; serviceName: string; passengerRef: string; interval: number; timeout: number; trace: Trace }) {
  const { origin, port, serviceName, trace } = options;
  const check = { agentResponses: 0, identityValuesFound: 0 };
  let messageId = 0;
  const open = (id: number): Session => ({ id, messages: [], status: "Ready", working: false, following: false });
  let current = open(1);

  const client = new AgentClient({
    serviceId: origin, serviceKeys: [readJson("provider-key.public.json")], registry: DEFAULT_FIELD_REGISTRY,
    agentKey: await loadSigningKey("agent-key.json"), clock: new AdjustableClock(),
    fetchImpl: async (input, init) => {
      const session = current, method = init?.method ?? "GET", path = new URL(String(input)).pathname;
      const poll = method === "GET" && path.startsWith("/no-identity/v1/transactions/");
      const sent = path === "/no-identity/v1/offers" ? "Fetch signed offers" : poll ? "Status check" : path.endsWith("/complete") ? "Complete the booking" : "Signed booking intent";
      trace.record({
        from: "agent", to: "provider", carries: "public", label: sent,
        detail: { method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) },
        ...(poll ? { collapse: `status:${session.booking?.state}` } : {}),
      });
      const response = await fetch(`http://localhost:${port}${path}`, init);
      const body = await response.clone().text();
      if (session !== current) return response;
      check.agentResponses++;
      check.identityValuesFound += identityHits(body);
      let json: { state?: string; error?: string; locator?: string; offers?: unknown[] } = {};
      try { json = JSON.parse(body); } catch { /* The agent client rejects it. */ }
      if (poll && json.state && session.booking) session.booking.state = json.state;
      if (poll && json.state === "identity_accepted") session.status = "Finishing your booking…";
      const received = !response.ok ? `HTTP ${response.status} · ${json.error ?? "error"}`
        : poll ? `Status: ${json.state}`
        : Array.isArray(json.offers) ? `Signed offers (${json.offers.length})`
        : json.state === "completed" ? `completed · locator ${json.locator} · field ids only`
        : json.state === "awaiting_approval" ? "awaiting_approval · share link"
        : String(json.state);
      trace.record({
        from: "provider", to: "agent", carries: "public", label: received,
        detail: { method, path, status: response.status, body },
        ...(poll ? { collapse: `status:${json.state}` } : {}),
      });
      return response;
    },
  });

  function post(session: Session, message: Omit<ChatMessage, "id">): ChatMessage {
    if (message.from === "agent") check.identityValuesFound += identityHits(JSON.stringify(message));
    const posted = { id: ++messageId, ...message };
    session.messages.push(posted);
    return posted;
  }
  function reply(session: Session, text: string): void {
    post(session, { from: "agent", kind: "text", text });
    trace.record({ from: "agent", to: "you", carries: "public", label: "Chat reply", detail: { body: text } });
  }
  function problem(session: Session, error: unknown): void {
    if (session !== current) return;
    if (!(error instanceof AgentClientError)) {
      console.error(error);
      return reply(session, "Something went wrong on my side. Nothing was booked.");
    }
    reply(session, error.code === "network_error" ? `I can't reach ${serviceName}. Nothing was booked.` : `${serviceName} answered with ${error.code}${error.status ? ` (HTTP ${error.status})` : ""}. ${ASK_AGAIN}`);
  }

  async function respond(session: Session, text: string): Promise<void> {
    if (session.working || session.following) {
      await pace();
      if (session === current) reply(session, "Still on it. I'll let you know as soon as your booking is through.");
      return;
    }
    if (!/book|ticket|flight|fly|trip|travel|san francisco|(^|[^a-z])sfo?([^a-z]|$)/i.test(text)) {
      await pace();
      if (session === current) reply(session, "I can take care of that later. Want me to book your flight to San Francisco first?");
      return;
    }
    session.working = true;
    session.status = "Searching flights…";
    try {
      await pace();
      const { offers } = await client.listOffers();
      if (session !== current) return;
      const offer = offers[0];
      if (!offer) return reply(session, `${serviceName} has no offer I can verify right now.`);
      for (const message of session.messages) if (message.decision === "pending") message.decision = "expired";
      session.pending = offer;
      post(session, { from: "agent", kind: "text", text: `Found a nonstop on ${serviceName} for ${day(offer.view.date)}. Want me to book it?` });
      post(session, { from: "agent", kind: "offer", text: describeOffer(offer.view), offer: offer.view, decision: "pending" });
      trace.record({ from: "agent", to: "you", carries: "public", label: "Offer shown for approval", detail: { body: describeOffer(offer.view) } });
    } catch (error) {
      problem(session, error);
    } finally {
      session.working = false;
      session.status = "Ready";
    }
  }

  async function approve(session: Session, offer: VerifiedOffer): Promise<void> {
    session.working = true;
    session.status = `Booking with ${serviceName}…`;
    try {
      await pace();
      const created = await client.authorizeAndCreate(offer, { passengerRef: options.passengerRef });
      if (session !== current) return;
      const share = shareButton(created);
      if (!share) return reply(session, `${serviceName} returned no share link. Nothing was booked.`);
      session.booking = { txn_id: created.txn_id, state: created.state };
      post(session, { from: "agent", kind: "share", text: `${serviceName} needs to verify your ID before they can issue your ticket. Tap below to share it from your wallet.`, share });
      trace.record({ from: "agent", to: "you", carries: "public", label: "Share link", detail: { body: `${share.label}\n${share.url}` } });
      void follow(session, created.txn_id, offer);
    } catch (error) {
      problem(session, error);
    } finally {
      session.working = false;
      if (!session.following) session.status = "Ready";
    }
  }

  async function follow(session: Session, txnId: string, offer: VerifiedOffer): Promise<void> {
    session.following = true;
    session.status = "Waiting for your ID";
    try {
      for (const deadline = Date.now() + options.timeout * 1000; Date.now() < deadline; await sleep(options.interval * 1000)) {
        if (session !== current) return;
        const step = await client.advance(txnId);
        if (session !== current) return;
        session.booking = { txn_id: txnId, state: step.state };
        if (step.state === "completed") {
          await pace();
          if (session !== current) return;
          const { title, date, extra_terms } = offer.view;
          post(session, { from: "agent", kind: "booked", text: `You're booked${extra_terms.flight ? ` on ${extra_terms.flight}` : ""}, ${title} on ${day(date)}.`, ...(step.locator ? { locator: step.locator } : {}) });
          trace.record({ from: "agent", to: "you", carries: "public", label: `Booked · confirmation ${step.locator}` });
          return;
        }
        if (STOPPED.includes(step.state)) return reply(session, `The booking stopped in state ${step.state}. ${ASK_AGAIN}`);
      }
      reply(session, `No completion within ${options.timeout} seconds. ${ASK_AGAIN}`);
    } catch (error) {
      problem(session, error);
    } finally {
      session.following = false;
      session.status = "Ready";
      if (session.booking?.state === "awaiting_approval") session.booking.state = "stopped";
    }
  }

  return {
    check,
    state: () => ({ name: "Ari", session: current.id, status: current.status, messages: current.messages, booking: current.booking ?? null }),
    say(text: string): void {
      post(current, { from: "you", kind: "text", text });
      trace.record({ from: "you", to: "agent", carries: "public", label: "Chat message", detail: { body: text } });
      void respond(current, text);
    },
    /** Returns false when no offer is waiting for a decision. */
    decide(decision: "approve" | "decline"): boolean {
      const session = current, offer = session.pending, card = session.messages.find(message => message.decision === "pending");
      if (!offer || !card || session.working) return false;
      delete session.pending;
      card.decision = decision === "approve" ? "approved" : "declined";
      const { offer_id, version } = offer.offer;
      trace.record({
        from: "you", to: "agent", carries: "public", label: decision === "approve" ? "Approve this exact offer" : "Decline the offer",
        detail: { body: JSON.stringify({ offer_id, version, offer_sha256: offer.offer_sha256 }, null, 2) },
      });
      if (decision === "approve") void approve(session, offer);
      else void pace().then(() => { if (session === current) reply(session, "No problem, I won't book it."); });
      return true;
    },
    reset(): void {
      current = open(current.id + 1);
      check.agentResponses = check.identityValuesFound = 0;
      trace.clear();
    },
  };
}
