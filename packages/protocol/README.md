# @no-identity/protocol

The shared contract of the No Identity booking protocol: signed offers, booking intents bound to one offer, the identity field registry, agent request proofs and the wire schemas. Agents and booking providers normally use it through `@no-identity/agent` or `@no-identity/booking-provider`, which re-export what they need.

**Status: early preview, synthetic data only.** Not verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, generateSigningKey, publishOffer, verifyBookingIntent } from "@no-identity/protocol";
```

See [Protocol and wallet profile support](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/protocol.md).

## License

Apache-2.0
