// Entry point of the demo page: takes the access token from the link, polls the demo server
// and passes each state to the phone and the routing view. On the documentation site, or with
// ?replay, a recording of a real run stands in for the server.

import { byId } from "./dom.js";
import { createPhone } from "./phone.js";
import { createReplay } from "./replay.js";
import { createTrace } from "./trace.js";

/** @typedef {{ origin: string, profile: string, protocol: string, serviceName: string, offerDate: string, simulatedWallet: boolean, showValues: boolean }} Config */
/**
 * @typedef {object} State
 * @property {Config} config
 * @property {import("./phone.js").Agent} agent
 * @property {import("./trace.js").TraceEvent[]} trace
 * @property {{ agentResponses: number, identityValuesFound: number }} check
 */

const POLL_MS = 400;
const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
const banner = byId("banner"), fit = byId("phone-fit"), column = byId("phone-column"), caption = byId("phone-caption");

class Unauthorized extends Error {}

const replay = document.documentElement.dataset.mode === "replay" || new URLSearchParams(location.search).has("replay")
  ? await createReplay(new URL("./recording.json", import.meta.url))
  : undefined;

/**
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<any>}
 */
async function api(path, body) {
  if (replay) return replay.api(path, body);
  const response = await fetch(`/playground/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 401) throw new Unauthorized();
  if (!response.ok) throw new Error(`${path} answered HTTP ${response.status}`);
  return response.json();
}

const trace = createTrace();
const phone = createPhone({ api, refresh, ...(replay ? { load: replay.load } : {}) });
let after = 0, session = 0, timer = 0, busy = false, configured = false;

/** @param {Config} config */
function configure(config) {
  configured = true;
  byId("profile").textContent = `Profile ${config.profile} · ${config.protocol}`;
  byId("lane-provider").textContent = `${config.serviceName} · ${new URL(config.origin).host}`;
  byId("lane-wallet").textContent = config.simulatedWallet ? "Apple Wallet · simulated" : "the wallet on your device";
  caption.textContent = config.simulatedWallet
    ? "The wallet screen is a simulation. No real wallet has been verified."
    : "This profile has no simulated wallet. The share button opens the provider's page in a new tab.";
  if (replay) {
    byId("mode-tag").textContent = "Recorded run · synthetic data";
    byId("profile").textContent = `Replay of pnpm demo:web, recorded ${replay.recorded}`;
    byId("reset").textContent = "Restart";
    caption.textContent = "A real run of the SDK, replayed in your browser. The wallet screen is a simulation; no real wallet has been verified.";
    return;
  }
  if (location.origin !== config.origin) warn(`This page is open at ${location.origin}, but the provider's origin is ${config.origin}. Open the link printed by pnpm demo:web; the provider rejects wallet responses from any other origin.`);
}

/** @param {string} [message] */
function warn(message) {
  banner.textContent = message ?? "";
  banner.hidden = !message;
}

async function refresh() {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  let next = POLL_MS;
  try {
    /** @type {State} */
    const state = await api(`state?after=${after}`);
    if (!configured) configure(state.config);
    else if (replay || location.origin === state.config.origin) warn();
    if (state.agent.session !== session) {
      if (session) trace.clear();
      if (session) phone.clear();
      session = state.agent.session;
    }
    after = state.trace.at(-1)?.seq ?? after;
    trace.push(state.trace);
    trace.check(state.check);
    phone.render(state.agent, state.config);
  } catch (error) {
    if (error instanceof Unauthorized) {
      byId("stage").hidden = byId("reset").hidden = true;
      byId("gate").hidden = false;
      return;
    }
    warn("The demo server is not answering. Start it again with pnpm demo:web and open the link it prints.");
    next = 2000;
  } finally {
    busy = false;
  }
  timer = setTimeout(refresh, next);
}

byId("reset").addEventListener("click", async () => {
  await api("reset", {}).catch(() => {});
  refresh();
});

// The phone is drawn at 390 x 844 points and scaled to the space the window leaves.
new ResizeObserver(() => {
  const height = (column.clientHeight - caption.offsetHeight - 12) / 868, width = column.parentElement ? column.parentElement.clientWidth * 0.42 / 414 : 1;
  fit.style.setProperty("--phone-scale", String(Math.max(0.4, Math.min(1, height, width))));
}).observe(column);

const clock = byId("clock");
const tick = () => { clock.textContent = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/, ""); };
tick();
setInterval(tick, 15000);

refresh();
