// The routing view: one row per request between the four parties, played back one at a time
// so that a burst stays readable. Consecutive status checks share one row with a counter.

import { byId, el, icon } from "./dom.js";

/** @typedef {"you" | "agent" | "provider" | "wallet"} Lane */
/** @typedef {{ method?: string, path?: string, status?: number, protocol?: string, bytes?: number, body?: string }} Detail */
/** @typedef {{ seq: number, at: number, from: Lane, to: Lane, carries: "public" | "identity", label: string, detail?: Detail, collapse?: string }} TraceEvent */
/** @typedef {{ key?: string, events: TraceEvent[], label: HTMLElement, count: HTMLElement, detail: HTMLElement }} Row */

/** @type {Lane[]} */
const LANES = ["you", "agent", "provider", "wallet"];
const NAMES = { you: "You", agent: "Personal agent", provider: "Booking provider", wallet: "Wallet" };
const STEP_MS = 350, CATCH_UP_MS = 90;

/** @param {string} body */
function readable(body) {
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
}

export function createTrace() {
  const scroll = byId("trace-scroll"), rows = byId("rows"), empty = byId("trace-empty"), check = byId("check");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  /** @type {TraceEvent[]} */
  let queue = [];
  /** @type {Row | undefined} */
  let last;
  let timer = 0, started = false;

  /** @param {Row} row */
  function fill(row) {
    const first = row.events[0], latest = row.events[row.events.length - 1];
    if (!first || !latest) return;
    // For repeated status checks the answer says more than the question.
    const shown = [...row.events].reverse().find(event => event.detail?.status !== undefined) ?? latest;
    const repeats = row.events.filter(event => event.from === first.from).length;
    row.label.textContent = shown.label;
    row.label.title = shown.label;
    row.count.textContent = repeats > 1 ? `×${repeats}` : "";
    row.count.hidden = repeats < 2;
    const detail = shown.detail ?? {};
    const facts = [
      ["Route", shown.from === shown.to ? NAMES[shown.from] : `${NAMES[shown.from]} → ${NAMES[shown.to]}`],
      ["Carries", shown.carries === "identity" ? "identity values" : "no identity values"],
      detail.method && ["Request", `${detail.method} ${detail.path ?? ""}`],
      detail.status !== undefined && ["Status", String(detail.status)],
      detail.protocol && ["Protocol", detail.protocol],
      detail.bytes !== undefined && ["Size", `${detail.bytes} bytes, encrypted for the provider`],
      repeats > 1 && ["Repeated", `${repeats} times; the last answer is shown`],
    ];
    row.detail.replaceChildren(
      el("dl", {}, ...facts.flatMap(fact => fact ? [el("dt", { text: fact[0] }), el("dd", { text: fact[1] })] : [])),
      detail.body ? el("pre", { text: readable(detail.body) }) : "",
    );
  }

  /**
   * @param {TraceEvent} event
   * @param {boolean} animate
   */
  function add(event, animate) {
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
    empty.hidden = true;
    for (const lane of new Set([event.from, event.to])) {
      const head = document.querySelector(`.lane[data-lane="${lane}"]`);
      head?.classList.remove("pulse", "identity");
      if (animate && head instanceof HTMLElement) {
        void head.offsetWidth;
        head.classList.add("pulse");
        head.classList.toggle("identity", event.carries === "identity");
      }
    }
    if (event.collapse && last?.key === event.collapse) {
      last.events.push(event);
      if (event.from !== last.events[0]?.from) last.label.closest(".row")?.classList.add("both");
      fill(last);
    } else {
      const from = LANES.indexOf(event.from), to = LANES.indexOf(event.to), note = from === to;
      // A note sits over its own lane; where the lane has a neighbour on both sides it may use their width.
      const start = note ? (from > 0 && from < 3 ? from - 1 : from) : Math.min(from, to);
      const span = note ? (from > 0 && from < 3 ? 3 : 1) : Math.abs(to - from) + 1;
      const label = el("span", { class: "flow-text" }), count = el("b", { class: "flow-count", hidden: true }), detail = el("div", { class: "row-detail" });
      const flow = el("span", { class: "flow" }, el("span", { class: "flow-label" }, label, count), el("span", { class: note ? "flow-dot" : "flow-arrow" }));
      flow.style.gridColumn = `${start + 1} / span ${span}`;
      flow.style.setProperty("--span", String(span));
      const node = el("details", { class: `row ${event.carries} ${note ? "note" : to > from ? "ltr" : "rtl"}${animate ? " enter" : ""}` },
        el("summary", {}, el("span", { class: "row-index", text: String(rows.querySelectorAll(".row").length + 1) }), flow, el("span", { class: "row-chevron" }, icon("chevron"))),
        detail,
      );
      last = { key: event.collapse, events: [event], label, count, detail };
      fill(last);
      rows.append(node);
    }
    if (follow) scroll.scrollTo({ top: scroll.scrollHeight, behavior: animate ? "smooth" : "auto" });
  }

  function play() {
    timer = 0;
    const event = queue.shift();
    if (!event) return;
    add(event, !still.matches);
    timer = setTimeout(play, still.matches ? 0 : queue.length > 8 ? CATCH_UP_MS : STEP_MS);
  }

  return {
    /** @param {TraceEvent[]} events */
    push(events) {
      // What happened before the page opened is shown at once.
      if (!started) for (const event of events) add(event, false);
      else queue.push(...events);
      started = true;
      if (!timer) play();
    },
    /** @param {{ agentResponses: number, identityValuesFound: number }} counts */
    check({ agentResponses, identityValuesFound }) {
      byId("check-text").textContent = `Agent received ${agentResponses} ${agentResponses === 1 ? "response" : "responses"} · identity values found: ${identityValuesFound}`;
      check.classList.toggle("bad", identityValuesFound > 0);
    },
    clear() {
      clearTimeout(timer);
      timer = 0;
      queue = [];
      last = undefined;
      rows.replaceChildren(empty);
      empty.hidden = false;
    },
  };
}
