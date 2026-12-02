# @no-identity/booking-provider

The booking-provider side of the No Identity booking protocol. `createBookingService` returns a Hono app that publishes signed offers, accepts booking intents from linked agents, serves the share page where the traveler's wallet sends identity directly to the provider, and completes authorized bookings through your reservation sink.

**Status: early preview, synthetic data only.** Not verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { createBookingService, MemoryTransactionStore, publishOffer } from "@no-identity/booking-provider";
```

See [Booking provider quickstart](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/provider-quickstart.md).

## License

Apache-2.0
