# @no-identity/booking-provider

The booking-provider side of the No Identity booking protocol. `createBookingService` returns a Hono app that publishes signed offers, accepts booking intents from linked agents, serves the share page where the traveler's wallet sends identity directly to the provider, and completes authorized bookings through your reservation sink.

**Early preview, synthetic data only.** The Annex C booking flow passed with the Multipaz Test App in Chrome on an Android emulator. Apple Wallet and Google Wallet remain unverified. Do not use real identities or make real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { createBookingService, MemoryTransactionStore, publishOffer } from "@no-identity/booking-provider";
```

See [Booking provider quickstart](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/provider-quickstart.md).

## License

Apache-2.0
