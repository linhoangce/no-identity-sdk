// The phone: the agent chat, an in-app browser on the provider's share page and the simulated
// wallet sheet. The share page is fetched and read as inert HTML, and the wallet sheet stands in
// for navigator.credentials.get; the result is posted to the provider as its own page does.

import { byId, el, icon, wait } from "./dom.js";

/** @typedef {{ service: { id: string, name: string }, title: string, summary: string, date: string, price: string, extra_terms: Record<string, string>, fields: string[], retention_days: number }} Offer */
/** @typedef {{ id: number, from: "you" | "agent", kind: "text" | "offer" | "share" | "booked", text: string, offer?: Offer, decision?: "pending" | "approved" | "declined" | "expired", share?: { label: string, url: string }, locator?: string }} Message */
/** @typedef {{ name: string, session: number, status: string, messages: Message[], booking: { txn_id: string, state: string } | null }} Agent */
/** @typedef {{ requestId: string, origin: string, docType: string, reader: string, elements: { namespace: string, element: string, retain: boolean }[], card: { holder: string } }} Review */
/** @typedef {{ protocol: string, data: unknown }} Credential */

/** @type {Record<string, string>} */
const DOCUMENTS = { "org.iso.18013.5.1.mDL": "Driver's License", "org.iso.23220.photoid.1": "Photo ID", "com.google.wallet.idcard.1": "ID pass" };
/** @type {Record<string, string>} */
const ELEMENTS = {
  given_name: "Given Name", family_name: "Family Name", given_name_unicode: "Given Name", family_name_unicode: "Family Name",
  birth_date: "Date of Birth", nationality: "Nationality", document_number: "Document Number",
  age_over_18: "Age 18 or Older", age_over_21: "Age 21 or Older",
};
const OUTCOMES = { approved: "Approved", declined: "Declined", expired: "No longer valid" };
/** @param {string} date */
const day = date => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** @param {string} text */
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

/** @param {{ api(path: string, body?: unknown): Promise<any>, refresh(): void, load?: typeof fetch }} deps */
export function createPhone({ api, refresh, load = fetch }) {
  const screen = byId("screen"), agentApp = byId("agent-app"), chat = byId("chat"), chips = byId("chips"), status = byId("agent-status");
  const input = /** @type {HTMLInputElement} */ (byId("message")), send = /** @type {HTMLButtonElement} */ (byId("send"));
  const browser = byId("browser"), browserPage = byId("browser-page"), browserProgress = byId("browser-progress");
  const wallet = byId("wallet"), backdrop = byId("wallet-backdrop"), face = byId("wallet-face"), hint = byId("wallet-hint");
  const confirm = /** @type {HTMLButtonElement} */ (byId("wallet-confirm")), closeWallet = byId("wallet-close");

  /** @type {Map<number, { node: HTMLElement, version: string }>} */
  const shown = new Map();
  const typing = el("div", { class: "item agent typing", "data-from": "agent", hidden: true }, el("p", { class: "bubble", "aria-label": "Ari is working" }, el("i"), el("i"), el("i")));
  let simulated = true, shareUrl = "", cancelWallet = () => {};
  /** @type {Offer | undefined} */
  let approvedOffer;

  /**
   * @param {HTMLElement} sheet
   * @param {boolean} open
   */
  function show(sheet, open) {
    sheet.classList.toggle("open", open);
    sheet.inert = !open;
  }

  /** @param {string} text */
  async function say(text) {
    if (!text.trim()) return;
    await api("chat", { text }).catch(() => {});
    refresh();
  }

  /** @param {Message & { offer: Offer }} message */
  function offerCard({ offer, decision }) {
    const service = offer.service.name;
    const rows = [
      ["Date", day(offer.date)],
      ...Object.entries(offer.extra_terms).map(([name, value]) => [capital(name.replace(/_/g, " ")), String(value)]),
      ["Price", offer.price],
      ["ID check", capital(offer.fields.join(", "))],
      ...(offer.retention_days > 0 ? [["ID kept for", `${offer.retention_days} days`]] : []),
    ];
    const card = el("article", { class: "offer-card" },
      el("p", { class: "offer-eyebrow", text: decision === "pending" ? "Approval needed" : "Offer" }),
      el("div", { class: "offer-service" }, el("span", { class: "offer-logo" }, icon("plane")), el("div", {}, el("h3", { text: offer.title }), el("p", { text: service }))),
      el("p", { class: "offer-summary", text: offer.summary }),
      el("dl", { class: "offer-rows" }, ...rows.map(([name, value]) => el("div", {}, el("dt", { text: name }), el("dd", { text: value })))),
    );
    if (decision !== "pending") {
      card.append(el("p", { class: `offer-outcome ${decision}` }, decision === "approved" && icon("check"), OUTCOMES[decision ?? "expired"]));
      return card;
    }
    const approve = el("button", { type: "button", class: "button primary", text: "Approve" }), decline = el("button", { type: "button", class: "button quiet", text: "Decline" });
    /** @param {"approve" | "decline"} choice */
    const decide = choice => async () => {
      approve.disabled = decline.disabled = true;
      await api("decision", { decision: choice }).catch(() => { approve.disabled = decline.disabled = false; });
      refresh();
    };
    approve.addEventListener("click", decide("approve"));
    decline.addEventListener("click", decide("decline"));
    card.append(el("div", { class: "offer-actions" }, approve, decline));
    return card;
  }

  /**
   * @param {{ label: string, url: string }} share
   * @param {boolean} usable
   * @param {string} [state]
   */
  function shareAction(share, usable, state) {
    /** @type {HTMLElement} */
    let action;
    if (simulated) {
      action = el("button", { type: "button", class: "share-action", disabled: !usable }, icon("id"), el("span", { text: share.label }));
      action.addEventListener("click", () => openBrowser(share.url));
    } else {
      // A real wallet needs the provider's real page, so this profile leaves the phone.
      action = el("a", { class: "share-action", ...(usable ? { href: share.url, target: "_blank", rel: "noopener noreferrer" } : { "aria-disabled": "true" }) }, icon("id"), el("span", { text: share.label }));
    }
    if (usable) return [action];
    const used = state === "identity_accepted" || state === "completing" || state === "completed";
    return [action, el("p", { class: "share-note", text: used ? "ID shared. This link has been used." : "This link can no longer be used." })];
  }

  /**
   * @param {Message} message
   * @param {boolean} usable
   * @param {string} [state]
   */
  function build(message, usable, state) {
    const item = el("div", { class: `item ${message.from} ${message.kind}`, "data-from": message.from });
    if (message.kind === "offer" && message.offer) {
      item.append(offerCard({ ...message, offer: message.offer }));
      return item;
    }
    item.append(el("p", { class: "bubble", text: message.text }));
    if (message.kind === "share" && message.share) item.append(...shareAction(message.share, usable, state));
    if (message.kind === "booked" && message.locator) {
      item.append(el("div", { class: "receipt" }, el("span", { class: "receipt-icon" }, icon("check")), el("p", {}, el("span", { text: "Confirmation" }), el("strong", { text: message.locator }))));
    }
    return item;
  }

  function group() {
    const items = [...chat.querySelectorAll(".item:not([hidden])")];
    items.forEach((item, index) => {
      const from = item.getAttribute("data-from");
      item.classList.toggle("first", items[index - 1]?.getAttribute("data-from") !== from);
      item.classList.toggle("last", items[index + 1]?.getAttribute("data-from") !== from);
    });
  }

  function intro() {
    const time = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    chat.replaceChildren(
      el("div", { class: "chat-intro" },
        el("span", { class: "avatar large", "aria-hidden": "true" }, byId("agent-app").querySelector(".avatar svg")?.cloneNode(true) ?? ""),
        el("strong", { text: "Ari" }),
        el("p", { text: "Your personal agent" }),
      ),
      el("p", { class: "chat-day", text: `Today ${time}` }),
      typing,
    );
  }

  /** @param {Document} page */
  function readPage(page) {
    /** @type {unknown} */
    let requests = [];
    try { requests = JSON.parse(page.getElementById("wallet-request")?.textContent ?? "[]"); } catch { /* The page then has nothing to verify with. */ }
    // Everything shown comes from the provider's page; flight times and number come from the offer the traveler approved.
    const body = page.body, title = body.querySelector("h1")?.textContent ?? "";
    const lines = [...body.querySelectorAll(":scope > p:not([id]):not([role])")].map(node => node.textContent ?? "");
    const [date = "", price = ""] = lines;
    const retention = Number(lines.find(line => line.startsWith("Retention:"))?.match(/\d+/)?.[0] ?? 0);
    const fields = [...body.querySelectorAll(":scope > ul > li")].map(node => capital(node.textContent ?? ""));
    const notices = [...body.querySelectorAll('p[role="note"]')].map(node => node.textContent ?? "");
    const offer = approvedOffer?.title === title ? approvedOffer : undefined, terms = offer?.extra_terms ?? {};
    const [departs, arrives] = [terms.departs, terms.arrives].map(value => value?.split(" "));
    const facts = [["Date", /^\d{4}-\d{2}-\d{2}$/.test(date) ? day(date) : date], ["Flight", terms.flight], ["Passengers", "1 adult"], ["Total", price]].filter(([, value]) => value);

    const result = el("div", { class: "page-result", role: "status", hidden: true });
    const button = el("button", { type: "button", class: "page-verify" }, icon("id"), el("span", { text: body.querySelector("button")?.textContent ?? "Verify with digital ID" }));
    button.addEventListener("click", () => verify(button, result, requests));
    browserPage.append(
      el("header", { class: "page-brand" }, el("span", { class: "page-logo" }, icon("plane")), el("strong", { text: offer?.service.name ?? new URL(shareUrl).host }), el("span", { class: "page-step", text: "Checkout" })),
      el("div", { class: "page-body" },
        el("p", { class: "page-eyebrow", text: "Last step" }),
        el("h1", { text: "Verify your identity" }),
        el("p", { class: "page-lead", text: "Review the details below. Your wallet sends them directly to us, not to your agent." }),
        el("section", { class: "page-trip" },
          departs?.length === 2 && arrives?.length === 2
            ? el("div", { class: "page-route" },
              el("div", {}, el("strong", { text: departs[1] }), el("span", { text: departs[0] })),
              el("span", { class: "page-path" }, icon("plane")),
              el("div", {}, el("strong", { text: arrives[1] }), el("span", { text: arrives[0] })))
            : null,
          el("p", { class: "page-title", text: title }),
          el("dl", { class: "page-facts" }, ...facts.map(([name, value]) => el("div", {}, el("dt", { text: name }), el("dd", { text: value })))),
        ),
        el("section", { class: "page-details" },
          el("h2", { text: "We'll request from your ID" }),
          el("ul", {}, ...fields.map(field => el("li", {}, icon("check"), el("span", { text: field })))),
          el("p", { class: "page-note", text: retention === 0 ? "Used only to issue your ticket, then deleted." : `Kept for ${retention} days, then deleted.` }),
        ),
        ...notices.map(text => el("p", { class: "page-notice", text })),
        result,
        button,
        el("p", { class: "page-secure", text: "Your ID is shared directly from your wallet, encrypted end to end." }),
      ),
    );
  }

  /** @param {string} url */
  async function openBrowser(url) {
    shareUrl = url;
    byId("browser-host").textContent = new URL(url).host;
    browserPage.replaceChildren();
    show(browser, true);
    agentApp.inert = true;
    screen.classList.add("browsing");
    browserProgress.classList.add("loading");
    try {
      const response = await load(url);
      const html = await response.text();
      if (shareUrl !== url) return;
      if (response.ok) readPage(new DOMParser().parseFromString(html, "text/html"));
      else browserPage.append(el("pre", { text: html }));
    } catch {
      browserPage.append(el("p", { text: "This page could not be loaded." }));
    } finally {
      browserProgress.classList.remove("loading");
    }
  }

  function closeBrowser() {
    cancelWallet();
    shareUrl = "";
    show(browser, false);
    agentApp.inert = false;
    screen.classList.remove("browsing");
  }

  // The same steps as the script on the provider's share page, with the wallet sheet in place of the browser API.
  /**
   * @param {HTMLButtonElement} button
   * @param {HTMLElement} result
   * @param {unknown} requests
   */
  async function verify(button, result, requests) {
    const url = shareUrl;
    button.disabled = true;
    result.hidden = true;
    /**
     * @param {boolean} ok
     * @param {string} heading
     * @param {string} text
     */
    const report = (ok, heading, text) => {
      result.className = `page-result ${ok ? "ok" : "error"}`;
      result.replaceChildren(el("span", { class: "page-result-icon" }, ok ? icon("check") : "!"), el("p", {}, el("strong", { text: heading }), el("span", { text })));
      result.hidden = false;
    };
    let accepted = false;
    try {
      const credential = await consent(await api("wallet/request", { requests }));
      const response = await load(`${url}/response`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ protocol: credential.protocol, data: credential.data }) });
      accepted = response.ok;
      if (accepted) report(true, "You're verified", "You can close this page. Your booking will be confirmed in your assistant.");
      else report(false, "We couldn't verify your ID", "Please try again.");
    } catch (error) {
      if (!(error instanceof Error && error.message === "cancelled")) report(false, "We couldn't verify your ID", "Please try again.");
    } finally {
      button.disabled = accepted;
      button.hidden = accepted;
      if (!result.hidden) browserPage.scrollTo({ top: browserPage.scrollHeight, behavior: "smooth" });
      refresh();
    }
  }

  /**
   * @param {Review} review
   * @returns {Promise<Credential>}
   */
  function consent(review) {
    const host = new URL(review.origin).host, requester = review.reader.match(/(?:^|,\s*)CN=([^,]+)/)?.[1] ?? host;
    byId("wallet-origin").textContent = requester;
    byId("wallet-reader").textContent = host;
    byId("wallet-doc").textContent = DOCUMENTS[review.docType] ?? review.docType;
    byId("wallet-holder").textContent = review.card.holder;
    byId("wallet-elements").replaceChildren(...review.elements.map(({ element }) => {
      const text = review.docType === "org.iso.18013.5.1.mDL" && element === "document_number"
        ? "Driver's License Number" : ELEMENTS[element] ?? element;
      return el("li", {}, el("span", { text }));
    }));
    byId("wallet-storage").textContent = `${requester} ${review.elements.some(entry => entry.retain) ? "may store" : "will not store"} this information.`;
    face.className = "face";
    hint.textContent = "Confirm to share with Face ID";
    confirm.disabled = false;
    show(wallet, true);
    backdrop.classList.add("open");
    browser.inert = true;

    return new Promise((resolve, reject) => {
      let settled = false;
      const close = () => {
        show(wallet, false);
        backdrop.classList.remove("open");
        browser.inert = false;
        confirm.onclick = closeWallet.onclick = backdrop.onclick = null;
        cancelWallet = () => {};
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        api("wallet/consent", { requestId: review.requestId, decision: "decline" }).catch(() => {});
        close();
        reject(new Error("cancelled"));
      };
      cancelWallet = closeWallet.onclick = backdrop.onclick = cancel;
      confirm.onclick = async () => {
        if (settled) return;
        settled = true;
        confirm.disabled = true;
        face.classList.add("scanning");
        hint.textContent = "Face ID";
        try {
          const [credential] = await Promise.all([api("wallet/consent", { requestId: review.requestId, decision: "approve" }), wait(900)]);
          face.classList.replace("scanning", "done");
          hint.textContent = "Done";
          await wait(750);
          close();
          await wait(350);
          resolve(credential);
        } catch (error) {
          close();
          reject(error);
        }
      };
    });
  }

  input.addEventListener("input", () => { send.disabled = !input.value.trim(); });
  byId("composer").addEventListener("submit", event => {
    event.preventDefault();
    say(input.value);
    input.value = "";
    send.disabled = true;
  });
  byId("browser-done").addEventListener("click", () => {
    closeBrowser();
    refresh();
  });
  intro();

  return {
    /**
     * @param {Agent} agent
     * @param {{ serviceName: string, offerDate: string, simulatedWallet: boolean }} config
     */
    render(agent, config) {
      simulated = config.simulatedWallet;
      if (!chips.childElementCount) {
        const chip = el("button", { type: "button", class: "chip", text: `Book me a flight to San Francisco on ${day(config.offerDate).replace(/^[A-Za-z]+, /, "")}` });
        chip.addEventListener("click", () => say(chip.textContent ?? ""));
        chips.append(chip);
      }
      // Suggestions are for starting a conversation; they return after a restart.
      chips.hidden = agent.messages.some(message => message.from === "you");
      byId("agent-name").textContent = agent.name;
      if (status.textContent !== agent.status) {
        status.textContent = agent.status;
        status.classList.remove("changed");
        void status.offsetWidth;
        status.classList.add("changed");
      }
      const follow = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120;
      const working = agent.status.endsWith("…");
      const lastShare = [...agent.messages].reverse().find(message => message.kind === "share");
      let changed = typing.hidden === working;
      typing.hidden = !working;
      for (const message of agent.messages) {
        if (message.kind === "offer" && message.decision === "approved") approvedOffer = message.offer;
        const state = agent.booking?.state, usable = message === lastShare && state === "awaiting_approval";
        const version = message.kind === "share" ? `${usable} ${state}` : message.decision ?? "";
        const known = shown.get(message.id);
        if (known?.version === version) continue;
        const node = build(message, usable, state);
        if (known) {
          node.classList.add("settled");
          known.node.replaceWith(node);
        } else chat.insertBefore(node, typing);
        shown.set(message.id, { node, version });
        changed = true;
      }
      if (!changed) return;
      group();
      if (follow) chat.scrollTo({ top: chat.scrollHeight, behavior: "smooth" });
    },
    clear() {
      approvedOffer = undefined;
      closeBrowser();
      shown.clear();
      intro();
    },
  };
}
