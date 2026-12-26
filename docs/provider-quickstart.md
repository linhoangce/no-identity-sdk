# Booking provider quickstart

Your service uses `@no-identity/booking-provider`. The [walkthrough](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) installs all five packages so you can try two providers and their agent in one process, without a wallet or a running server.

Use Node.js 22.13 or later, npm and curl. Start outside the SDK repository. In Windows PowerShell, use `curl.exe` instead of `curl`.

```sh
mkdir provider-example
cd provider-example
npm init -y
npm install @no-identity/booking-provider @no-identity/agent @no-identity/mdoc-request @no-identity/mdoc-verifier @no-identity/protocol
curl -fsSL https://raw.githubusercontent.com/linhoangce/no-identity-sdk/main/docs/examples/packed-booking.mjs -o booking.mjs
node booking.mjs
```

You'll see offers from Example Rail and Example Lodge, followed by:

```text
Packed SDK walkthrough: two bookings completed, one reservation each, no identity values reached the agent.
```

For a provider on a real HTTP listener, see the [demo provider](https://github.com/linhoangce/no-identity-sdk/blob/main/examples/demo/src/provider.ts) and [Try the demo](getting-started.md#try-the-demo).

In the [complete example](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs), `createProvider` generates a provider signing key, loads the registry with `FieldRegistry.load(registryDocument)`, publishes an offer, links the agent's public key and mounts a Hono app. Give the agent the registry **document** and the provider's public signing key. Its per-origin `fetchImpl` calls the matching app without a network listener. The fixture separately reads the share page and submits to that provider's response route; the agent advances the transaction to completion and the sink records one reservation.

The packed example uses `environment: "test"`, a `testOnly` presentation adapter, and empty `trustAnchors`. It does not verify credentials or require any certificates. For an Annex C integration, use `createAnnexCAdapter({ readerAuthSigner })` in `presentation` (or pass `readerAuthSigner` directly for the default adapter), and provide trusted issuer certificates by document type. The reader signer uses its own key and leaf-first certificate chain. The [workspace example](https://github.com/linhoangce/no-identity-sdk/blob/main/packages/booking-provider/examples/local-booking.ts) shows that setup with generated synthetic credentials; it is not needed by the packed example.

1. Define your own offers, terms, currency and required fields. Load a field registry with `FieldRegistry.load`, then sign each current offer with `publishOffer`. Every required field must map to an element in every accepted document type. A registry may list several elements for one document type: they are alternatives, most preferred first, an entry's optional `path` reads a value nested inside the element, and its optional `protocols` limits it to requests in those Digital Credentials protocols, such as `org-iso-mdoc`. Increment the offer version when authorization-relevant terms change.
2. Configure `createBookingService` with your canonical HTTPS origin and service ID, the matching registry and registry document, the current signed catalog, explicitly linked agent public keys, a clock, token lifetimes, a presentation adapter, per-document-type issuer trust anchors, a `TransactionStore` and a `BookingSink`. Keep signing and token keys out of source and logs. The service ID must equal the origin. With `environment: "test"` the origin may be `http://localhost` with any port, for local runs only; `testOnly` presentation adapters, such as the Google sandbox one, are refused in any other environment.
3. Mount the returned Hono app on that origin. Serve the share page and accept the wallet reply directly there; don't forward the encrypted payload or decrypted values to the agent, a proxy service, or telemetry.
4. Reserve only after identity is accepted **and** the original authorization is valid. Your sink's `reserve` must be idempotent by `reservation_key`, including after timeouts. Its `lookup` must return true for an existing durable booking, false only when safe to reserve the same key again, and throw if uncertain.

`MemoryTransactionStore` is a single-process synthetic-test store. The store callback is synchronous and must be serializable and roll back on throw. Do not substitute an asynchronous or multi-instance store without adapting and testing those semantics. The service's public response must never contain data returned by the booking sink.

Before any real data or bookings, require durable encrypted state, expiry and retention deletion, managed keys and rotation, trusted issuers and revocation policy, wallet relying-party onboarding, idempotent reservation recovery, traffic controls and an independent security/privacy review. See the [support matrix](protocol.md#presentation-profiles).
