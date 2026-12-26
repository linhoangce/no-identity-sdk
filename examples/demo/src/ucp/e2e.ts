// pnpm demo:ucp:e2e: the contract tests for the UCP experiment. Each case runs the same roles
// and routes as "pnpm demo:ucp" on a fresh in-memory provider. After every case, every platform
// exchange is validated against the pinned UCP schemas and scanned for the synthetic values and
// for wallet or native protocol data. Failures print a case name and a fixed message, never a
// payload or a value.

import { agentPathReport, checkoutProblems, countMarkers, createUcpValidators, type Exchange } from "./checks.ts";
import { UcpCheckoutClient, type Checkout, type Outcome } from "./client.ts";
import { BASE_PATH, CANARIES, ENDPOINT, EXPECTED, FIELDS, ORIGIN, PLATFORM, createScenario, fare, type Scenario } from "./flow.ts";

class CheckFailed extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CheckFailed(message);
}

const validators = createUcpValidators(BASE_PATH);
const totals = { cases: 0, failed: 0, exchanges: 0, responses: 0 };
const captured: { escalation?: Record<string, unknown>; incomplete?: Record<string, unknown>; createBody?: string } = {};

/** Every platform exchange of a scenario: schema-valid, semantically sound, nothing private on it. */
function verifyAgentPath(scenario: Scenario, clientMessages: string[]) {
  const exchanges: Exchange[] = scenario.agent.exchanges;
  check(exchanges.length > 0, "no platform requests were observed");
  for (const exchange of exchanges) {
    const body = JSON.parse(exchange.responseBody) as Record<string, unknown>;
    if (exchange.status === 409 || exchange.status === 401) {
      check(Object.keys(body).sort().join() === "code,content", "a protocol error carries more than code and content");
      continue;
    }
    check(validators.response(body).valid, `a ${exchange.method} response is not a valid checkout_response`);
    if ((body.ucp as { status?: string }).status === "success") {
      check(validators.checkout(body).valid, `a ${exchange.method} response is not a valid checkout`);
      const problems = checkoutProblems(body, { origin: ORIGIN, nowSeconds: exchange.at! });
      check(!problems.length, `a ${exchange.method} response breaks checkout rules: ${problems.join(", ")}`);
    }
    if (exchange.method === "POST") {
      const request = JSON.parse(exchange.requestBody) as Record<string, unknown>;
      check(validators.createRequest(request).valid, "a create request is not valid for the create operation");
      check(Object.keys(request).join() === "line_items", "a create request carries more than line_items");
    }
    totals.responses++;
  }
  totals.exchanges += exchanges.length;
  const report = agentPathReport(exchanges, { endpoint: ENDPOINT, canaries: CANARIES, clientMessages, printed: [], headerProblems: validators.headerProblems });
  check(report.nonCheckoutRequests === 0, "the platform made a request other than a checkout call");
  check(report.headerProblems === 0, "a platform request lacks a header the OpenAPI description requires");
  check(report.identityValueHits === 0, "an identity value appeared on the agent path");
  check(report.protocolMarkerHits === 0, "wallet or native protocol data appeared on the agent path");
  check(report.handoffOutsideResponses === 0, "a handoff link appeared outside a response body");
}

function asCheckout(outcome: Outcome, status: string): Checkout {
  check(outcome.kind === "checkout", `expected a checkout with status ${status}, got ${outcome.kind}`);
  check(outcome.checkout.status === status, `expected status ${status}, got ${outcome.checkout.status}`);
  return outcome.checkout;
}
function handoff(outcome: Outcome): { url: string; instructions: string[] } {
  check(outcome.kind === "checkout" && outcome.next.action === "hand_off", "the checkout does not ask for a handoff");
  return { url: outcome.next.continueUrl, instructions: outcome.next.instructions };
}
const total = (checkout: Checkout) => checkout.totals.find(entry => entry.type === "total")?.amount;
function holdsExactly(scenario: Scenario, id: string) {
  const held = scenario.provider.inspect.identity(id);
  return !!held && Object.keys(held).sort().join() === [...FIELDS].sort().join() && FIELDS.every(field => held[field] === EXPECTED[field]);
}
const rejected = (result: { status: number; body: string }) => result.status === 400 && result.body === '{"result":"not_accepted"}';
const verified = (result: { status: number; body: string }) => result.status === 200 && result.body === '{"result":"verified"}';
const reasons = (scenario: Scenario) => scenario.provider.inspect.events().filter(event => event.event === "identity_rejected").map(event => event.reason);

async function start(scenario: Scenario) {
  const fareId = scenario.catalog.values().next().value!.itemId;
  const created = await scenario.client.createCheckout([{ item: { id: fareId }, quantity: 1 }]);
  check(created.outcome.httpStatus === 201, "create did not answer 201");
  const checkout = asCheckout(created.outcome, "requires_escalation");
  return { checkout, ...handoff(created.outcome), key: created.idempotencyKey, fareId };
}

async function test(name: string, body: () => Promise<void>) {
  totals.cases++;
  try {
    await body();
    console.log(`ok    ${name}`);
  } catch (error) {
    totals.failed++;
    // Only messages this file wrote; anything else could quote a payload.
    console.log(`FAIL  ${name}: ${error instanceof CheckFailed ? error.message : `unexpected ${error instanceof Error ? error.name : "error"}`}`);
  }
}

await test("create, pending get, wallet, refreshed get and repeated get", async () => {
  const scenario = await createScenario();
  const { checkout, url, instructions } = await start(scenario);
  captured.escalation = JSON.parse(scenario.agent.exchanges[0]!.responseBody);
  captured.createBody = scenario.agent.exchanges[0]!.requestBody;
  check(total(checkout) === 12900 && checkout.currency === "USD", "the fare is not USD 129.00");
  check(instructions.length === 1 && /digital ID/.test(instructions[0]!), "the escalation has no buyer instructions");

  const pending = asCheckout(await scenario.client.getCheckout(checkout.id), "requires_escalation");
  check(pending.id === checkout.id && pending.continue_url === url && total(pending) === 12900, "the pending checkout changed");

  const page = await scenario.traveler.open(url);
  check(page.ok, "the provider page did not open");
  check(page.fieldsListed === 4, "the page does not list four fields");
  check(page.review.elements.map(entry => entry.element).join() === "given_name,family_name,birth_date,document_number", "the wallet request does not ask for exactly the four elements");
  check(page.review.reader.includes("Pacific Air"), "the wallet request is not signed for Pacific Air");
  check(scenario.provider.inspect.identityCount() === 0 && scenario.provider.inspect.pendingRequests() === 1, "opening the page changed more than the pending request");

  check(verified(await scenario.traveler.submit(url, await scenario.traveler.answer(page.request))), "the provider did not verify the presentation");
  check(holdsExactly(scenario, checkout.id), "the provider does not hold exactly the four synthetic values");
  check(scenario.provider.inspect.pendingRequests() === 0, "pending wallet state survived acceptance");

  const refreshed = await scenario.client.getCheckout(checkout.id);
  const after = asCheckout(refreshed, "incomplete");
  captured.incomplete = JSON.parse(scenario.agent.exchanges.at(-1)!.responseBody);
  check(refreshed.kind === "checkout" && refreshed.next.action === "update" && refreshed.next.codes.join() === "payment_required", "the remaining requirement is not payment");
  check(after.id === checkout.id && total(after) === 12900 && after.line_items[0]!.item.id === checkout.line_items[0]!.item.id, "the refreshed checkout changed its fare");
  check(after.continue_url === undefined && !after.messages?.some(message => message.code === "identity_verification_required"), "the identity step was not cleared");
  const firstBody = scenario.agent.exchanges.at(-1)!.responseBody;
  asCheckout(await scenario.client.getCheckout(checkout.id), "incomplete");
  check(scenario.agent.exchanges.at(-1)!.responseBody === firstBody, "a repeated get returned a different checkout");
  check(scenario.provider.inspect.events().filter(event => event.event === "identity_verified").length === 1, "the identity step cleared more than once");

  // No purchase in this slice: the provider has no Complete Checkout.
  const complete = await scenario.provider.app.request(`${ENDPOINT}/checkout-sessions/${checkout.id}/complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  check(complete.status === 404, "Complete Checkout exists");
  verifyAgentPath(scenario, instructions);
});

await test("replayed create and idempotency conflict", async () => {
  const scenario = await createScenario();
  const { checkout, key, fareId, instructions } = await start(scenario);
  const replay = await scenario.client.createCheckout([{ item: { id: fareId }, quantity: 1 }], { idempotencyKey: key });
  check(asCheckout(replay.outcome, "requires_escalation").id === checkout.id, "a replayed create made another checkout");
  check(scenario.agent.exchanges[1]!.responseBody === scenario.agent.exchanges[0]!.responseBody, "a replayed create returned a different result");
  const conflict = await scenario.client.createCheckout([{ item: { id: fareId }, quantity: 2 }], { idempotencyKey: key });
  check(conflict.outcome.kind === "protocol_error" && conflict.outcome.httpStatus === 409, "a different body with the same key did not conflict");
  check(scenario.provider.inspect.checkouts() === 1, "the replays created checkouts");
  const unavailable = await scenario.client.createCheckout([{ item: { id: "no-such-fare" }, quantity: 1 }]);
  check(unavailable.outcome.kind === "error" && unavailable.outcome.codes.join() === "item_unavailable", "an unknown fare did not answer with an error response");
  verifyAgentPath(scenario, instructions);
});

await test("declined consent, then expiry", async () => {
  const scenario = await createScenario();
  const { checkout, url, instructions } = await start(scenario);
  const page = await scenario.traveler.open(url);
  check(page.ok, "the provider page did not open");
  // The traveler declines in the wallet: nothing is answered or posted.
  const still = asCheckout(await scenario.client.getCheckout(checkout.id), "requires_escalation");
  check(still.continue_url === url && scenario.provider.inspect.identityCount() === 0, "a declined consent changed the checkout");
  scenario.clock.advanceSeconds(31 * 60);
  const expired = await scenario.client.getCheckout(checkout.id);
  const canceled = asCheckout(expired, "canceled");
  check(canceled.continue_url === undefined && expired.kind === "checkout" && expired.next.action === "start_over", "the expired checkout still offers a handoff");
  check((await scenario.traveler.open(url)).status === 410, "the expired link still opens");
  check(scenario.provider.inspect.pendingRequests() === 0 && scenario.provider.inspect.identityCount() === 0, "expiry left private state behind");
  verifyAgentPath(scenario, instructions);
});

await test("bad, incomplete, misdirected and replayed presentations", async () => {
  const scenario = await createScenario();
  const { checkout, url, instructions } = await start(scenario);
  const { traveler } = scenario;
  const stale = await traveler.open(url);
  const page = await traveler.open(url);
  check(stale.ok && page.ok, "the provider page did not open");
  const good = await traveler.answer(page.request);
  // Each attempt must fail for its own reason, not for an earlier one.
  const attempts: [string, Promise<unknown>, string, { origin?: string }?][] = [
    ["an answer to a superseded page view", traveler.answer(stale.request), "verifier:decrypt_failed"],
    ["a corrupted device signature", traveler.answer(page.request, { corruptSignature: true }), "verifier:device_signature_invalid"],
    ["a presentation without the licence number", traveler.answer(page.request, { omit: ["document_number"] }), "missing_element:document.driving_licence_number"],
    ["an untrusted issuer", traveler.answer(page.request, { issuer: "untrusted" }), "verifier:untrusted_issuer"],
    ["an expired credential", traveler.answer(page.request, { validUntil: new Date(scenario.clock.nowMs() - 1000) }), "verifier:expired"],
    ["a malformed response", Promise.resolve({ protocol: "org-iso-mdoc", data: { response: "not-a-response" } }), "verifier:"],
    ["an unoffered protocol", Promise.resolve({ protocol: "openid4vp-v1-signed", data: {} }), "protocol_not_offered"],
    ["the right answer from another origin", Promise.resolve(good), "origin_mismatch", { origin: "https://elsewhere.example" }],
  ];
  for (const [what, answer, reason, options] of attempts) {
    check(rejected(await traveler.submit(url, await answer, options)), `${what} was not rejected with a generic error`);
    check(reasons(scenario).at(-1)?.startsWith(reason), `${what} was rejected for another reason`);
    check(scenario.provider.inspect.identityCount() === 0, `${what} stored identity values`);
  }
  const same = asCheckout(await scenario.client.getCheckout(checkout.id), "requires_escalation");
  check(same.continue_url === url, "a rejected presentation changed the handoff");
  check(verified(await traveler.submit(url, good)), "the valid answer was not accepted after the rejections");
  check(holdsExactly(scenario, checkout.id), "the provider does not hold exactly the four synthetic values");
  check(rejected(await traveler.submit(url, good)), "a replayed presentation was accepted");
  check((await traveler.open(url)).status === 410, "a used link still opens");
  check(holdsExactly(scenario, checkout.id) && scenario.provider.inspect.events().filter(event => event.event === "identity_verified").length === 1, "the replay changed the accepted identity");
  asCheckout(await scenario.client.getCheckout(checkout.id), "incomplete");
  verifyAgentPath(scenario, instructions);
});

await test("expired link needs a fresh handoff", async () => {
  const scenario = await createScenario();
  const { checkout, url, instructions } = await start(scenario);
  const page = await scenario.traveler.open(url);
  check(page.ok, "the provider page did not open");
  const answer = await scenario.traveler.answer(page.request);
  scenario.clock.advanceSeconds(11 * 60);
  check(rejected(await scenario.traveler.submit(url, answer)), "an answer on an expired link was accepted");
  check((await scenario.traveler.open(url)).status === 410, "an expired link still opens");
  const fresh = handoff(await scenario.client.getCheckout(checkout.id));
  check(fresh.url !== url, "the refreshed checkout reused the expired link");
  const next = await scenario.traveler.open(fresh.url);
  check(next.ok, "the fresh link did not open");
  check(verified(await scenario.traveler.submit(fresh.url, await scenario.traveler.answer(next.request))), "the fresh link did not verify");
  check(holdsExactly(scenario, checkout.id), "the provider does not hold exactly the four synthetic values");
  asCheckout(await scenario.client.getCheckout(checkout.id), "incomplete");
  verifyAgentPath(scenario, [...instructions, ...fresh.instructions]);
});

await test("a second checkout and another platform get nothing from the first", async () => {
  const scenario = await createScenario();
  const first = await start(scenario), second = await start(scenario);
  check(first.checkout.id !== second.checkout.id && first.url !== second.url, "two checkouts share an identity or a link");
  const pageA = await scenario.traveler.open(first.url), pageB = await scenario.traveler.open(second.url);
  check(pageA.ok && pageB.ok, "a provider page did not open");
  const answerA = await scenario.traveler.answer(pageA.request);
  check(rejected(await scenario.traveler.submit(second.url, answerA)), "an answer for one checkout was accepted for another");
  check(verified(await scenario.traveler.submit(first.url, answerA)), "the answer was not accepted for its own checkout");
  check(holdsExactly(scenario, first.checkout.id) && scenario.provider.inspect.identity(second.checkout.id) === undefined, "consent moved between checkouts");
  check(rejected(await scenario.traveler.submit(first.url, await scenario.traveler.answer(pageB.request))), "a used link accepted another checkout's answer");
  asCheckout(await scenario.client.getCheckout(second.checkout.id), "requires_escalation");
  asCheckout(await scenario.client.getCheckout(first.checkout.id), "incomplete");

  const foreign = await scenario.otherClient.getCheckout(first.checkout.id);
  check(foreign.kind === "error" && foreign.codes.join() === "not_found", "another platform could read the checkout");
  const impostor = new UcpCheckoutClient({ endpoint: ENDPOINT, profile: PLATFORM.profile, apiKey: "wrong-key", fetch: scenario.agent.wrap(async (url, init) => scenario.provider.app.request(url, init)) });
  const denied = await impostor.getCheckout(first.checkout.id);
  check(denied.kind === "protocol_error" && denied.httpStatus === 401, "a wrong platform key was accepted");
  verifyAgentPath(scenario, [...first.instructions, ...second.instructions]);
});

await test("changed fare while the page is open, and after verification", async () => {
  const scenario = await createScenario();
  const { checkout, url, fareId, instructions } = await start(scenario);
  const page = await scenario.traveler.open(url);
  check(page.ok, "the provider page did not open");
  scenario.catalog.set(fareId, fare(scenario.clock, { version: 2, price: 13900 }));
  check(rejected(await scenario.traveler.submit(url, await scenario.traveler.answer(page.request))), "consent to the old fare was accepted");
  check(scenario.provider.inspect.identityCount() === 0, "consent to the old fare stored values");
  const repriced = await scenario.client.getCheckout(checkout.id);
  check(total(asCheckout(repriced, "requires_escalation")) === 13900, "the checkout does not show the new fare");
  const fresh = handoff(repriced);
  check(fresh.url !== url && (await scenario.traveler.open(url)).status === 410, "the old terms' link still works");
  const next = await scenario.traveler.open(fresh.url);
  check(next.ok, "the new link did not open");
  check(verified(await scenario.traveler.submit(fresh.url, await scenario.traveler.answer(next.request))), "consent to the new fare was not accepted");
  check(total(asCheckout(await scenario.client.getCheckout(checkout.id), "incomplete")) === 13900, "the refreshed checkout lost the new fare");
  scenario.catalog.set(fareId, fare(scenario.clock, { version: 3, price: 12900 }));
  const again = await scenario.client.getCheckout(checkout.id);
  asCheckout(again, "requires_escalation");
  check(scenario.provider.inspect.identity(checkout.id) === undefined, "values consented under old terms were kept");
  check(scenario.provider.inspect.events().some(event => event.event === "identity_invalidated" && event.reason === "terms_changed"), "the provider did not record the invalidation");
  verifyAgentPath(scenario, [...instructions, ...fresh.instructions, ...handoff(again).instructions]);
});

await test("tests of the tests: schema-valid is not privacy-valid, and validation can fail", async () => {
  check(captured.escalation && captured.incomplete && captured.createBody, "the first case did not capture responses");
  const exchange = (body: unknown): Exchange => ({ method: "GET", url: `${ENDPOINT}/checkout-sessions/chk_control`, requestHeaders: [], requestBody: "", status: 200, responseHeaders: [], responseBody: JSON.stringify(body) });
  const scan = (body: unknown, printed: string[] = []) => agentPathReport([exchange(body)], { endpoint: ENDPOINT, canaries: CANARIES, clientMessages: [], printed, headerProblems: () => [] });
  for (const original of [captured.escalation, captured.incomplete]) {
    check(validators.response(original).valid && validators.checkout(original).valid && scan(original).identityValueHits === 0, "an unmodified response fails a check");

    const buyer = structuredClone(original) as Record<string, unknown>;
    buyer.buyer = { first_name: EXPECTED["person.given_name"] };
    check(validators.response(buyer).valid && validators.checkout(buyer).valid, "the buyer control is not schema-valid");
    check(scan(buyer).identityValueHits > 0, "the privacy scan missed a buyer name");

    const message = structuredClone(original) as { messages: { content: string }[] };
    message.messages[0]!.content += ` Reference ${EXPECTED["document.driving_licence_number"]}.`;
    check(validators.response(message).valid, "the message control is not schema-valid");
    check(scan(message).identityValueHits > 0, "the privacy scan missed a value in a message");

    const encoded = structuredClone(original) as { messages: { content: string }[] };
    encoded.messages[0]!.content += ` ${Buffer.from(EXPECTED["person.birth_date"]!).toString("base64url")}`;
    check(scan(encoded).identityValueHits > 0, "the privacy scan missed a base64url value");

    const wallet = structuredClone(original) as { messages: { content: string }[] };
    wallet.messages[0]!.content += " deviceRequest";
    check(validators.response(wallet).valid && countMarkers([JSON.stringify(wallet)]) > 0, "the marker scan missed wallet data");

    for (const field of ["payment_handlers", "version"]) {
      const broken = structuredClone(original) as { ucp: Record<string, unknown> };
      delete broken.ucp[field];
      check(!validators.response(broken).valid && !validators.checkout(broken).valid, `a response without ucp.${field} passed schema validation`);
    }
    const noTotals = structuredClone(original) as Record<string, unknown>;
    delete noTotals.totals;
    check(!validators.response(noTotals).valid, "a response without totals passed schema validation");
  }
  const url = String(captured.escalation.continue_url);
  check(scan(captured.escalation, [`Open ${url}`]).handoffOutsideResponses > 0, "the scan missed a handoff link in printed output");
  const escalation = structuredClone(captured.escalation) as Record<string, unknown>;
  delete escalation.continue_url;
  check(!validators.response(escalation).valid || checkoutProblems(escalation, { origin: ORIGIN, nowSeconds: 0 }).includes("continue_url"), "an escalation without continue_url passed");
  const total12900 = structuredClone(captured.escalation) as { totals: { type: string; amount: number }[] };
  total12900.totals.find(entry => entry.type === "total")!.amount = 12800;
  check(validators.response(total12900).valid && checkoutProblems(total12900, { origin: ORIGIN, nowSeconds: 0 }).includes("totals"), "inconsistent totals passed");
  const create = JSON.parse(captured.createBody) as { line_items: { quantity: number }[] };
  check(validators.createRequest(create).valid, "the observed create request is not valid");
  check(!validators.createRequest({}).valid, "a create request without line_items passed");
  create.line_items[0]!.quantity = 0;
  check(!validators.createRequest(create).valid, "a create request with quantity 0 passed");
});

if (totals.failed) {
  console.log(`UCP checkout end-to-end: ${totals.failed} of ${totals.cases} cases failed.`);
  process.exit(1);
}
console.log(`UCP checkout end-to-end: ${totals.cases} of ${totals.cases} cases passed; ${totals.responses} platform responses schema-valid and ${totals.exchanges} platform exchanges scanned, with 0 identity values and 0 wallet or protocol markers on the agent path.`);
