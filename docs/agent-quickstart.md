# Personal agent quickstart

Your agent uses `@no-identity/agent`. The [walkthrough](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) installs all five packages so you can try both sides of a booking without a wallet or a running server.

Use Node.js 22.13 or later, npm and curl. Start outside the SDK repository. In Windows PowerShell, use `curl.exe` instead of `curl`.

```sh
mkdir agent-example
cd agent-example
npm init -y
npm install @no-identity/agent @no-identity/booking-provider @no-identity/mdoc-request @no-identity/mdoc-verifier @no-identity/protocol
curl -fsSL https://raw.githubusercontent.com/linhoangce/no-identity-sdk/main/docs/examples/packed-booking.mjs -o booking.mjs
node booking.mjs
```

You'll see offers from Example Rail and Example Lodge, followed by:

```text
Packed SDK walkthrough: two bookings completed, one reservation each, no identity values reached the agent.
```

For an agent that talks to a provider over HTTP and asks for approval on the command line, see the [demo agent](https://github.com/linhoangce/no-identity-sdk/blob/main/examples/demo/src/agent.ts) and [Try the demo](getting-started.md#try-the-demo).

The [complete example](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) uses one agent key and the same `startBooking` function with a client per provider. It generates the agent key, pins each provider's public offer-signing key and registry document, and uses `fetchImpl` to dispatch requests to that provider's Hono app in process. Both bookings complete after simulated chat approval and a separate test-only wallet interaction. The agent never handles the wallet response.

1. Link the agent to a provider's HTTPS origin. Pin its offer-signing public keys and registry document from an authenticated source. Share the agent's public key with the provider through the same approved relationship. Keep the signing keys out of the chat or tool transcripts.
2. Call `listOffers()` and display the exact verified offer with `describeOffer(offer.view)`. Ask the traveler to approve its terms, price and requested fields.
3. After approval, call `authorizeAndCreate(offer, { passengerRef })`. Use an opaque passenger reference, not a name or ID. Send the service-owned URL from `shareButton(status)` as a **Verify with Wallet** link in chat. Opening the link is not wallet consent.
4. Keep the same client and [wait for completion](#wait-for-completion). Return the locator only once the transaction is `completed`. If the state is `authorization_required` or `expired`, or an `AgentClientError` has code `offer_changed` or `offer_expired`, fetch the current offer and ask the traveler again. Never silently reauthorize.

The example simulates approval; your application must prompt the traveler before authorizing. Use one client instance per linked service. This preview keeps in-flight agent state in memory: it does not recover continuation or retry state after agent restart. Do not log share URLs, proofs, or continuations.

## Wait for completion

In the repository version of `@no-identity/agent`, call `waitForCompletion` after handing the traveler the share link:

```ts
const { state, locator } = await agent.waitForCompletion(status.txn_id, {
  timeoutSeconds: 300,
  intervalSeconds: 2,
});
if (state === "completed" && locator) console.log(`Booking confirmed: ${locator}`);
```

The client calls `advance` immediately, then waits `intervalSeconds` between attempts. It returns on `completed`, `authorization_required`, `expired`, `declined`, `cancelled` or `failed`. Only a completed result can include a locator. Both durations must be positive and fit a Node timer; fractional seconds are supported.

The timeout covers requests as well as the intervals between them. It rejects with `AgentClientError` code `timeout`. To stop waiting early, pass an optional `signal` from an `AbortController`; the promise rejects with the signal's reason. Other errors from `advance` propagate without automatic retries.

**Stopping the wait does not cancel the booking.** A completion request may already have reached the provider. Check `agent.status(status.txn_id)` or resume waiting on the same client and transaction instead of creating a second booking. Use `advance(txnId)` directly if you need to control each poll or are using `0.2.0-preview.0`.
