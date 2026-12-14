// Stands in for the demo server on a static site. Each step the visitor takes plays what was
// recorded after the same step in a real run of the web demo (pnpm demo:record): the agent's
// state and every request, at the recorded times. Nothing here creates a response of its own.

/** @typedef {{ t: number, agent?: any, check?: any, reservations?: any, events?: any[] }} Frame */
/**
 * @typedef {object} Recording
 * @property {string} recorded
 * @property {string} chat
 * @property {any} config
 * @property {any} initial
 * @property {{ url: string, page: string, response: string }} share
 * @property {any} review
 * @property {any} credential
 * @property {Record<string, Frame[]>} segments
 */

/** @param {URL} url */
export async function createReplay(url) {
  /** @type {Recording} */
  const recording = await (await fetch(url)).json();
  /** @type {any} */
  let agent;
  /** @type {any} */
  let check;
  /** @type {any[]} */
  let reservations = [];
  /** @type {any[]} */
  let events = [];
  /** @type {ReturnType<typeof setTimeout>[]} */
  let timers = [];
  let session = 1, seq = 0, phase = "start", text = recording.chat;

  function restart() {
    timers.forEach(clearTimeout);
    timers = [];
    agent = { ...recording.initial, session };
    check = { agentResponses: 0, identityValuesFound: 0 };
    reservations = [];
    events = [];
    phase = "start";
  }

  /** @param {string} name */
  function play(name) {
    const own = (/** @type {any} */ message) => message.from === "you" ? { ...message, text } : message;
    for (const frame of recording.segments[name] ?? []) timers.push(setTimeout(() => {
      if (frame.agent) agent = { ...frame.agent, session, messages: frame.agent.messages.map(own) };
      if (frame.check) check = frame.check;
      if (frame.reservations) reservations = frame.reservations;
      for (const event of frame.events ?? []) {
        events.push({ ...event, seq: ++seq, at: Date.now(), ...(event.label === "Chat message" ? { detail: { ...event.detail, body: text } } : {}) });
      }
    }, frame.t));
  }

  restart();
  return {
    recorded: recording.recorded,
    /**
     * @param {string} path
     * @param {any} [body]
     * @returns {Promise<any>}
     */
    async api(path, body = {}) {
      if (path.startsWith("state")) {
        const after = Number(new URLSearchParams(path.split("?")[1]).get("after") ?? 0);
        return { config: recording.config, agent, trace: events.filter(event => event.seq > after), check, provider: { reservations } };
      }
      if (path === "reset") {
        session++;
        restart();
        return { ok: true };
      }
      if (path === "chat") {
        // The recording holds one conversation, so a message after it has ended starts a new one.
        if (phase === "declined" || phase === "booked") {
          session++;
          restart();
        }
        if (phase !== "start") return { ok: true };
        text = String(body.text ?? "").slice(0, 200) || recording.chat;
        phase = "offer";
        play("chat");
        return { ok: true };
      }
      if (path === "decision" && phase === "offer") {
        const approve = body.decision === "approve";
        phase = approve ? "share" : "declined";
        play(approve ? "approve" : "decline");
        return { ok: true };
      }
      if (path === "wallet/request") {
        play("walletRequest");
        return { requestId: "recorded", ...recording.review };
      }
      if (path === "wallet/consent") {
        const approve = body.decision === "approve";
        play(approve ? "walletApprove" : "walletCancel");
        return approve ? recording.credential : { declined: true };
      }
      throw new Error(`${path} is not part of the recording`);
    },
    /**
     * The provider's share page and its response route, as the browser loaded them in the recorded run.
     * @param {RequestInfo | URL} input
     * @param {RequestInit} [init]
     */
    async load(input, init) {
      const url = String(input), method = init?.method ?? "GET";
      if (url === recording.share.url && method === "GET") {
        play("open");
        return new Response(recording.share.page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
      if (url === `${recording.share.url}/response` && method === "POST") {
        phase = "booked";
        play("respond");
        return new Response(recording.share.response, { headers: { "Content-Type": "application/json" } });
      }
      return new Response("This page is not part of the recording.", { status: 404 });
    },
  };
}
