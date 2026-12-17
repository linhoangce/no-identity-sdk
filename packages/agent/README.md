# @no-identity/agent

The personal-agent side of the No Identity booking protocol. `AgentClient` verifies a provider's signed offers, signs a booking intent for the one offer the traveler approved, hands the traveler the provider's share link and completes the booking. It receives states and a booking locator, never identity values.

**Early preview, synthetic data only.** The Annex C booking flow passed with the Multipaz Test App in Chrome on an Android emulator. Apple Wallet and Google Wallet remain unverified. Do not use real identities or make real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { AgentClient, describeOffer, shareButton } from "@no-identity/agent";
```

See [Agent quickstart](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/agent-quickstart.md).

## License

Apache-2.0
