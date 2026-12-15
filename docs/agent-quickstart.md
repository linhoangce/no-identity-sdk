# Personal agent quickstart

Your agent uses `@no-identity/agent`, published on npm. To run the complete example below, create a project, install the five packages it imports and save [packed-booking.mjs](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) into it as `booking.mjs`:

```sh
npm install @no-identity/agent @no-identity/booking-provider @no-identity/mdoc-request @no-identity/mdoc-verifier @no-identity/protocol
node booking.mjs
```

For an agent that talks to a provider over HTTP and asks for approval on the command line, see the [demo agent](https://github.com/linhoangce/no-identity-sdk/blob/main/examples/demo/src/agent.ts) and [Try the demo](getting-started.md#try-the-demo).

The [complete example](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) uses one agent key and the same `startBooking` function with a client per provider. It generates the agent key, pins each provider's public offer-signing key and registry document, and uses `fetchImpl` to dispatch requests to that provider's Hono app in process. Both bookings complete after simulated chat approval and a separate test-only wallet interaction. The agent never handles the wallet response.

1. Link the agent to a provider's HTTPS origin. Pin its offer-signing public keys and registry document from an authenticated source. Share the agent's public key with the provider through the same approved relationship. Keep the signing keys out of the chat or tool transcripts.
2. Call `listOffers()` and display the exact verified offer with `describeOffer(offer.view)`. Ask the traveler to approve its terms, price and requested fields.
3. After approval, call `authorizeAndCreate(offer, { passengerRef })`. Use an opaque passenger reference, not a name or ID. Send the service-owned URL from `shareButton(status)` as a **Verify with Wallet** link in chat. Opening the link is not wallet consent.
4. Keep the same client and call `advance(txnId)` on a bounded schedule. Return the locator only once the transaction is `completed`. Stop polling if the state is `authorization_required` or `expired`. If the SDK throws an `AgentClientError` with service code `offer_changed` or `offer_expired`, also stop. In either case, fetch the current offer and ask the traveler again; never silently reauthorize.

The example simulates approval; your application must prompt the traveler before authorizing. Use one client instance per linked service. This preview keeps in-flight agent state in memory: it does not recover continuation or retry state after agent restart. Do not log share URLs, proofs, or continuations.
