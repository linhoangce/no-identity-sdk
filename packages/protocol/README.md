# @no-identity/protocol

The shared contract of the No Identity booking protocol: signed offers, booking intents bound to one offer, the identity field registry, agent request proofs and the wire schemas. Agents and booking providers normally use it through `@no-identity/agent` or `@no-identity/booking-provider`, which re-export what they need.

**Early preview, synthetic data only.** The Annex C booking flow passed with the Multipaz Test App in Chrome on an Android emulator. Apple Wallet and Google Wallet remain unverified. Do not use real identities or make real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { DEFAULT_FIELD_REGISTRY, FieldRegistry, generateSigningKey, publishOffer, verifyBookingIntent } from "@no-identity/protocol";
```

See [Protocol and wallet profile support](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/protocol.md).

## License

Apache-2.0
