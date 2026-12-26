// pnpm demo:ucp: one synthetic flight checkout through UCP Create and Get Checkout, with the
// traveler sharing identity details with the airline directly. Prints a short transcript, then
// checks the real serialized responses and everything on the agent path. Exits nonzero, printing
// counts only, if a check fails.

import { agentPathReport, checkoutProblems, createUcpValidators } from "./checks.ts";
import { type Outcome } from "./client.ts";
import { BASE_PATH, CANARIES, ENDPOINT, EXPECTED, FIELDS, ORIGIN, createScenario } from "./flow.ts";

const scenario = await createScenario();
const { client, traveler, provider, clock } = scenario;
const lines: string[] = [], clientMessages: string[] = [], failures: string[] = [];
const row = (role: string, step: string, result: string) => lines.push(`${role.padEnd(10)}${step.padEnd(31)}${result}`);
const fail = (code: string) => { if (!failures.includes(code)) failures.push(code); };
const describe = (outcome: Outcome) => outcome.kind === "checkout" ? `${outcome.httpStatus} ${outcome.checkout.status}` : `${outcome.httpStatus} ${outcome.kind}`;

lines.push("Synthetic flight checkout | UCP 2026-08-25 | in-process REST simulation, no purchase");
const fare = scenario.catalog.values().next().value!;
const { outcome: created } = await client.createCheckout([{ item: { id: fare.itemId }, quantity: 1 }]);
row("Agent", "POST /checkout-sessions", describe(created));
if (created.kind !== "checkout" || created.next.action !== "hand_off") {
  fail("no_handoff");
} else {
  const checkout = created.checkout, handoff = created.next;
  clientMessages.push(...handoff.instructions);
  row("Agent", "Hand off to the traveler", `${handoff.context === "buyer_input" ? "buyer input" : "buyer review"} requested; link withheld from this log`);

  // The platform shows continue_url to the traveler in its own UI. The traveler opens it in a browser.
  const page = await traveler.open(handoff.continueUrl);
  if (!page.ok) fail("page_unavailable");
  else {
    row("Traveler", "Provider page and wallet", `${page.fieldsListed} fields listed, ${page.review.elements.length} elements requested; simulated consent`);
    const submitted = await traveler.submit(handoff.continueUrl, await traveler.answer(page.request));
    const held = provider.inspect.identity(checkout.id) ?? {};
    const exact = Object.keys(held).length === FIELDS.length && FIELDS.every(field => held[field] === EXPECTED[field]);
    if (submitted.status !== 200 || !exact) fail("provider_identity");
    row("Provider", "Annex C presentation", `${submitted.status === 200 ? "verified" : "rejected"}, ${FIELDS.filter(field => held[field] === EXPECTED[field]).length} of ${FIELDS.length} required fields held privately`);
  }

  const refreshed = await client.getCheckout(checkout.id);
  const remaining = refreshed.kind === "checkout" && refreshed.next.action === "update" && refreshed.next.codes.includes("payment_required") ? " (payment still needed)" : "";
  row("Agent", "GET /checkout-sessions/{id}", `${describe(refreshed)}${remaining}`);
  if (refreshed.kind !== "checkout" || refreshed.checkout.status !== "incomplete" || refreshed.checkout.id !== checkout.id || refreshed.checkout.totals.find(total => total.type === "total")?.amount !== fare.price) fail("refresh");
  if (refreshed.kind === "checkout" && refreshed.checkout.messages?.some(message => message.code === "identity_verification_required")) fail("identity_step_not_cleared");
}

// Checks on what actually crossed the agent's transport.
const validators = createUcpValidators(BASE_PATH);
const exchanges = scenario.agent.exchanges;
let valid = 0;
for (const exchange of exchanges) {
  const body = JSON.parse(exchange.responseBody) as unknown;
  if (validators.response(body).valid && validators.checkout(body).valid && !checkoutProblems(body, { origin: ORIGIN, nowSeconds: clock.nowSeconds() }).length) valid++;
  if (exchange.method === "POST" && !validators.createRequest(JSON.parse(exchange.requestBody)).valid) fail("create_request_schema");
}
if (!exchanges.length || valid !== exchanges.length) fail("responses");
const outputLines = [...lines, "Stopped before purchase approval, payment and booking."];
const report = agentPathReport(exchanges, { endpoint: ENDPOINT, canaries: CANARIES, clientMessages, printed: outputLines, headerProblems: validators.headerProblems });
if (report.nonCheckoutRequests || report.headerProblems) fail("agent_requests");
if (report.identityValueHits || report.protocolMarkerHits || report.handoffOutsideResponses) fail("agent_path_disclosure");

if (failures.length) {
  console.error(`UCP checkout demo failed: ${failures.join(", ")}. ${valid} of ${exchanges.length} checkout responses valid; ${report.identityValueHits} identity value, ${report.protocolMarkerHits} protocol marker and ${report.handoffOutsideResponses} handoff link findings on the agent path.`);
  process.exit(1);
}
for (const line of outputLines.slice(0, -1)) console.log(line);
console.log(`${"Checks".padEnd(10)}${"Agent path".padEnd(31)}${valid} of ${exchanges.length} responses valid (pinned UCP schemas), checkout calls only, 0 identity values`);
console.log(outputLines.at(-1));
