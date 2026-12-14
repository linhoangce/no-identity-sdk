// Plays the replay by itself for the landing page: types the request, presses each button the
// traveler would press, waits so every step can be read, then starts over.

import { wait } from "./dom.js";

/** @param {string} selector */
function find(selector) {
  const node = document.querySelector(selector);
  return node instanceof HTMLElement && !(node instanceof HTMLButtonElement && node.disabled) && node.offsetParent !== null ? node : undefined;
}

/**
 * @param {string} selector
 * @param {number} [timeout]
 * @returns {Promise<HTMLElement>}
 */
async function ready(selector, timeout = 20000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await wait(150)) {
    const node = find(selector);
    if (node) return node;
  }
  throw new Error(`${selector} did not appear`);
}

// Scrolls only the phone's own scrolling area, so the page that embeds the demo stays where it is.
/** @param {HTMLElement} node */
function reveal(node) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight <= parent.clientHeight || !/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
    const top = node.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop - parent.clientHeight / 2;
    parent.scrollTo({ top, behavior: "smooth" });
    return;
  }
}

/** @param {HTMLElement} node */
async function press(node) {
  reveal(node);
  await wait(500);
  node.classList.add("autotap");
  await wait(260);
  node.classList.remove("autotap");
  node.click();
}

/** @param {string} text */
async function type(text) {
  const input = /** @type {HTMLInputElement} */ (await ready("#message"));
  for (const character of text) {
    input.value += character;
    input.dispatchEvent(new Event("input"));
    await wait(45);
  }
  await wait(400);
  await press(await ready("#send"));
}

/** @param {{ text: string, restart(): Promise<void> }} options */
export async function autoplay({ text, restart }) {
  document.documentElement.classList.add("autoplay");
  for (;;) {
    try {
      await wait(1200);
      await type(document.querySelector(".chip")?.textContent || text);
      await ready(".offer-actions .button.primary");
      await wait(3200);
      await press(await ready(".offer-actions .button.primary"));
      await wait(2400);
      await press(await ready(".share-action"));
      await ready(".page-verify");
      await wait(2600);
      await press(await ready(".page-verify"));
      await ready("#wallet.open #wallet-confirm");
      await wait(3000);
      await press(await ready("#wallet-confirm"));
      await ready(".page-result.ok");
      await wait(2600);
      await press(await ready("#browser-done"));
      await ready(".item.booked");
      await wait(7000);
    } catch {
      // A step that did not appear in time starts the loop again.
    }
    await restart();
  }
}
