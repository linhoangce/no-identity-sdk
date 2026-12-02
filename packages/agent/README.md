# @no-identity/agent

The personal-agent side of the No Identity booking protocol. `AgentClient` verifies a provider's signed offers, signs a booking intent for the one offer the traveler approved, hands the traveler the provider's share link and completes the booking. It receives states and a booking locator, never identity values.

**Status: early preview, synthetic data only.** Not verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { AgentClient, describeOffer, shareButton } from "@no-identity/agent";
```

See [Agent quickstart](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/agent-quickstart.md).

## License

Apache-2.0
