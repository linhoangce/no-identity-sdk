# UCP checkout with a private wallet handoff

An experiment, not a feature: can an airline put the No Identity SDK's wallet verification behind an ordinary [UCP 2026-08-25](https://ucp.dev/2026-08-25/specification/shopping/checkout/) checkout, so that a UCP client that knows nothing about this SDK can start and refresh a flight purchase while the traveler shares identity details with the airline directly?

Everything here is synthetic: one fictional fare (Pacific Air PA 1427, LAX to SFO, USD 129.00), a synthetic issuer and reader authority created in memory for each run, and the synthetic mDL values the other demos use. Nothing is bought, paid for or booked.

## Commands

From the repository root, after `pnpm install --frozen-lockfile` and `pnpm build`:

```sh
pnpm demo:ucp       # one checkout, a short transcript, then the checks
pnpm demo:ucp:e2e   # the contract tests
```

Neither needs `pnpm demo:init`, a network connection or a browser. Both exit nonzero on a failed check and then print counts and fixed messages only, never a payload.

The UCP schemas the checks use are a pinned snapshot in `src/ucp/schemas/2026-08-25/`. To refresh it (this is the only step that uses the network): `pnpm --filter @no-identity/demo run ucp:schemas`, then review the diff.

## What happens

| Step | Role | What crosses which boundary |
| --- | --- | --- |
| 1. Initiate | Platform (UCP client) | `POST /checkout-sessions` with one item ID and quantity 1, `UCP-Agent`, `X-API-Key`, `Request-Id` and a fresh `Idempotency-Key`. No buyer data, no SDK header. |
| 2. Require identity | Airline | Prices the fare from its own catalog and records, privately, that this fare needs given name, family name, date of birth and driving licence number. |
| 3. Escalate | Airline → platform | HTTP 201, a complete checkout with `status: requires_escalation`, one `requires_buyer_input` message naming the fields (labels only) and an opaque, expiring HTTPS `continue_url`. The platform hands the link to the traveler; it never opens it. |
| 4. Disclose directly | Traveler ↔ airline | The traveler opens the airline's page, which shows the fare and the fields and embeds an Annex C wallet request. Opening it shares nothing. After the (simulated) wallet consent, the page posts the encrypted wallet response to the airline, which verifies it and stores the four values against this checkout only. |
| 5. Resume | Platform | `GET /checkout-sessions/{id}`: same checkout, fare and totals, the identity message gone, `status: incomplete` with the one remaining requirement, a payment method (`payment_required`, recoverable). |
| 6. Prove the boundary | Checks | Validate every serialized response, scan all agent-facing traffic and output for the synthetic values and for wallet or native protocol data, and confirm inside the airline that exactly the four expected values arrived. |

Sample output of `pnpm demo:ucp`:

```text
Synthetic flight checkout | UCP 2026-08-25 | in-process REST simulation, no purchase
Agent     POST /checkout-sessions        201 requires_escalation
Agent     Hand off to the traveler       buyer input requested; link withheld from this log
Traveler  Provider page and wallet       4 fields listed, 4 elements requested; simulated consent
Provider  Annex C presentation           verified, 4 of 4 required fields held privately
Agent     GET /checkout-sessions/{id}    200 incomplete (payment still needed)
Checks    Agent path                     2 of 2 responses valid (pinned UCP schemas), checkout calls only, 0 identity values
Stopped before purchase approval, payment and booking.
```

The escalated checkout the platform receives, with the ID and token elided:

```json
{
  "ucp": { "version": "2026-08-25", "status": "success",
           "capabilities": { "dev.ucp.shopping.checkout": [{ "version": "2026-08-25" }] },
           "payment_handlers": { "example.airline.sandbox_card": [{ "id": "sandbox_card", "version": "2026-08-25", "available_instruments": [{ "type": "card" }] }] } },
  "id": "chk_…",
  "currency": "USD",
  "line_items": [{ "id": "li_1", "item": { "id": "pa1427-lax-sfo", "title": "PA 1427 Los Angeles to San Francisco", "price": 12900 }, "quantity": 1,
                   "totals": [{ "type": "subtotal", "amount": 12900 }, { "type": "total", "amount": 12900 }] }],
  "totals": [{ "type": "subtotal", "amount": 12900 }, { "type": "total", "amount": 12900 }],
  "links": [{ "type": "terms_of_service", "url": "https://airline.example/legal/terms" }, { "type": "privacy_policy", "url": "https://airline.example/legal/privacy" }],
  "status": "requires_escalation",
  "messages": [{ "type": "error", "code": "identity_verification_required", "severity": "requires_buyer_input", "content_type": "plain",
                 "content": "Pacific Air needs to verify the traveler's given name, family name, date of birth and driving licence number with a digital ID. Continue on the Pacific Air website, where the traveler shares them with Pacific Air directly." }],
  "continue_url": "https://airline.example/checkout/continue/…",
  "expires_at": "2026-12-18T09:30:00Z"
}
```

## Files

| File | Responsibility |
| --- | --- |
| `src/ucp/client.ts` | UCP-only client: Create and Get Checkout and the specification's escalation handling. Imports nothing from the SDK, the provider or the wallet. Returns a handoff to its caller. |
| `src/ucp/provider.ts` | The airline: a Hono app with the two checkout routes, in-memory checkouts, the traveler's page and its response route. Public responses are built from an allowlist; verified values live in a separate provider-only map. |
| `src/ucp/flow.ts` | Wires the roles in memory: the platform on an observed transport, the traveler and wallet on a separate one, a controlled clock and an ephemeral synthetic PKI. |
| `src/ucp/run.ts`, `src/ucp/e2e.ts` | The demo and the contract tests, on the same flow. |
| `src/ucp/checks.ts` | Schema validation, rules the schemas cannot express, and the agent-path scan. |
| `src/ucp/schemas/2026-08-25/` | The pinned schema snapshot and its manifest. |

## How the responses are checked

- **Schemas.** Every response body is validated against `checkout_response` from the published REST OpenAPI description (`oneOf` checkout or error response) and success bodies also against `checkout.json`, with the full JSON Schema 2020-12 graph (`$ref`, `allOf`, `if`/`then`, `contains`) in Ajv 8 (`ajv` 8.20.0 and `ajv-formats` 3.0.1, demo dev dependencies only). Unknown keywords are rejected except UCP's annotations (`ucp_request`, `ucp_response`, `name`, `version`); Ajv's `strictRequired` and `strictTypes` authoring lints are off because UCP's `allOf` composition trips them.
- **Create request.** The observed request body is validated against the create view of `checkout.json`, derived with UCP's documented `ucp_request` visibility rules (omit, required, optional). That derivation is reimplemented in `checks.ts`; it is not the official `ucp-schema` resolver. Required request headers come from the OpenAPI operation parameters.
- **Snapshot.** The 42 schema files and the OpenAPI description were fetched from `https://ucp.dev/2026-08-25/` and compared with `source/` on the `release/2026-08-25` branch of [Universal-Commerce-Protocol/ucp](https://github.com/Universal-Commerce-Protocol/ucp) at `cfba1e7`: identical apart from the publisher's transform (versioned `$id`, absolute `$ref`, the release version stamped on `checkout.json` and the OpenAPI `info`). The `v2026-08-25` tag predates three additive changes the published files carry, so the snapshot names the branch commit. Apache-2.0. `manifest.json` records each file's URL and SHA-256, and the checks refuse a file that does not match.
- **Rules beyond the schemas.** Totals add up; `requires_escalation` has an HTTPS `continue_url` on the airline's origin and a buyer-input message, and no recoverable error left over; a terminal checkout has no `continue_url`; open checkouts are unexpired; and the body, envelope, line items and messages contain only the fields this slice returns, so no `buyer`, `payment`, `order` or anything else.
- **Agent path.** Every URL, request header and body, status, response header and raw response body on the platform's transport, captured before the client parses it, plus the client's buyer instructions and the printed output, are searched for every synthetic wallet value (as is, URL-encoded, base64, base64url and without separators) and for wallet or native protocol data (Annex C and OpenID4VP fields, `booking_intent`, `agent-proof`, continuations, registry field IDs, JWS). The continue URL may appear in response bodies only. Every platform request must be a checkout call.
- **Provider side.** The harness reads the airline's private map directly and requires exactly the four expected fields and values. It reports only whether they match.

## Contract tests

| Case | What `pnpm demo:ucp:e2e` requires |
| --- | --- |
| Create, pending Get, wallet, refreshed Get, repeated Get | Stable ID, fare and link while pending; the page lists four fields and the wallet request asks for exactly four elements; opening the page stores nothing; the airline holds exactly the four values; the refreshed checkout is `incomplete` with only `payment_required`; a repeated Get is byte-identical; the identity step clears once; there is no Complete Checkout route. |
| Replayed create | Same key and body return the identical response and no new checkout; a different body with the same key is `409`; an unknown fare is a UCP error response. |
| Declined consent, then expiry | Nothing is submitted, the checkout still requires escalation with the same link; after expiry it is `canceled` without a link, the link is dead and no private state is left. |
| Bad presentations | An answer to a superseded page view, a corrupted device signature, a missing licence number, an untrusted issuer, an expired credential, a malformed response, an unoffered protocol and a valid answer from another origin are each rejected for their own reason with the same generic body, and change nothing: the valid answer is accepted afterwards, and replaying it is rejected. |
| Expired link | An answer after the 10-minute handoff expires is rejected; the next Get issues a different link, which works. |
| Second checkout, other platforms | An answer for one checkout is rejected on another; consent never moves between checkouts; another registered platform gets `not_found`; a wrong key gets `401`. |
| Changed fare | A fare change while the page is open voids the open request and requires a new link that shows the new price; a fare change after verification discards the values and asks again. |
| Tests of the tests | On copies of captured responses, never sent to the client: a buyer `first_name` or a message containing a synthetic value stays schema-valid but fails the scan; base64url values, wallet fields and a printed link are found; removing `ucp.payment_handlers`, `ucp.version` or `totals` fails validation; inconsistent totals and an escalation without `continue_url` are caught; invalid create requests fail. |

During development, four deliberate provider faults were each caught without printing a value: a synthetic name in a message, ignoring changed terms, keeping the link after success, and skipping the origin check.

## Findings

**The client needed no SDK-specific behavior.** It sends standard Create and Get Checkout requests and follows the specification's `requires_escalation` handling. Its only fixture-specific inputs are an endpoint, a profile URL and an API key, the same inputs any UCP platform has.

**What the SDK saved the airline**, compared with a hosted form that asks the traveler to type the details: building a signed Annex C request for exactly the registry fields of this document type (`createAnnexCAdapter`, `webCryptoReaderAuthSigner`, `FieldRegistry`, `requestedFields`); HPKE decryption, issuer and device signature, validity and requested-element checks (`verify`); and a typed mapping from mdoc elements to fields with value formats. A typed-in form gets none of that verification.

**What remained custom:** the UCP resources and routes, the checkout state machine, the link token and its binding to checkout, platform, terms and expiry, single use, idempotency, the page itself and the public response allowlist. About 40 lines mirror code the SDK's booking service already has but does not export: reading values out of a verified presentation (`textValue`, `atPath`, the per-field source loop). Exporting a `selectFields`-style helper from `@no-identity/booking-provider` would remove that duplication; that is a public API addition and is not made here. The native `/no-identity/v1/transactions` route could not be reused: it requires a signed booking intent from a linked agent key, which a UCP platform does not have.

**Compared with the native flow:** the agent sees a checkout resource instead of a transaction status, labels instead of field IDs, and no share link, continuation or booking intent; the airline, not an agent signature, binds terms to the identity step. What the native flow has and this slice does not: the agent's signed approval of exact terms and the completion with a reservation sink.

## Limits

- An in-process REST simulation through `app.request()` with synthetic HTTPS URLs: no TLS, no real network, no profile discovery. The client was written for this experiment and is not independent interoperability evidence, and none of this is a claim of UCP conformance.
- Create and Get Checkout only. No Update, Complete or Cancel Checkout, payment handler, buyer review in a trusted UI, order, confirmation email or webhook. The airline surfaces payment only after the identity step; a full implementation should consider surfacing it earlier.
- `incomplete` carries no `continue_url` (the specification says SHOULD) because this slice has no page for the payment step.
- `UCP-Agent` plus an API key is the fixture's caller check. A profile URL is not proof of identity, and request signatures were not tested.
- Idempotency, checkouts and private values are in memory: nothing survives a restart, so this is not the 24-hour key storage the REST binding asks for. Retention after a booking is not modelled.
- The scan knows the fixture's values and a few encodings. It shows their absence from the observed traffic and output, not process isolation or the absence of every encoding.
- The wallet is the repository's synthetic fixture wallet. No real wallet, browser or device was used in this experiment.
