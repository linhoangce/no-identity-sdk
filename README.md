# No Identity SDK

TypeScript SDKs that let a personal AI agent book on a traveler's behalf without the agent ever receiving the traveler's identity. The traveler approves one exact offer with their agent, then separately approves sharing identity from their digital wallet. The wallet sends that identity straight to the booking provider. The agent gets a status and a booking locator, never a name, birth date or document number.

**Status: early preview, synthetic data only.** The agent-to-provider flow is implemented and tested end to end with a synthetic wallet. It has not been verified against Apple Wallet, Google Wallet or any other real wallet, and that is where help is most wanted. Do not use it with real identities or real bookings.

## How it works

<!-- #region flow -->
```mermaid
sequenceDiagram
    actor Traveler
    participant Agent as Personal agent
    participant Provider as Booking provider
    participant Wallet as Digital wallet
    Traveler->>Agent: Ask to book a trip
    Agent->>Provider: Fetch signed offers
    Agent->>Traveler: Show the exact offer and the fields it needs
    Traveler->>Agent: Approve this offer
    Agent->>Provider: Signed booking intent for that offer
    Provider-->>Agent: Share link on the provider's own origin
    Agent->>Traveler: "Verify with Wallet" link
    Traveler->>Provider: Open the share page
    Provider->>Wallet: Signed request for the required fields
    Traveler->>Wallet: Consent to share
    Wallet->>Provider: Encrypted identity, directly
    Agent->>Provider: Complete the booking
    Provider-->>Agent: Booking locator, no identity values
    Agent->>Traveler: Booking confirmed
```
<!-- #endregion flow -->

## What is verified

| Area | State |
| --- | --- |
| Agent and provider flow: signed offers, booking intents, request proofs, replay protection, idempotent completion | Tested with synthetic data, in process and over real HTTP. |
| ISO 18013-7 Annex C requests and responses (`org-iso-mdoc`) | Verified end to end with the Multipaz Test App on an Android emulator ([reproduction recipe](docs/emulator-testing.md)), and tested against the wallet code of the Multipaz library without a browser or device. Not verified with Apple Wallet or Safari. |
| Signed OpenID4VP requests and responses (`openid4vp-v1-signed`) | Tested against a synthetic wallet, and against the wallet code of the Multipaz library without a browser or device. Not verified with Google Wallet, in its sandbox or in production. |
| Share page in a browser with a real wallet | Verified in Chrome 159 on Android, same device. Not verified in Safari or cross-device. |
| Storage | In memory, single process. No durable store yet. |
| Issuer revocation checking | Not implemented. |
| npm packages | Published to npm under `@no-identity`. |

## Packages

| You are building | Use |
| --- | --- |
| A personal agent that books for a traveler | `@no-identity/agent` |
| A booking provider that accepts those bookings | `@no-identity/booking-provider` |

Both build on three lower-level packages that you only need directly for custom integrations: `@no-identity/protocol` (signed offers, booking intents, field registry, request proofs and wire schemas), `@no-identity/mdoc-request` (wallet request builders) and `@no-identity/mdoc-verifier` (wallet response verification).

```sh
npm install @no-identity/agent            # personal agent
npm install @no-identity/booking-provider # booking provider
```

## Try it

Watch a recorded run on the [project site](https://linhoangce.github.io/no-identity-sdk/#demo): a phone where an agent chat hands off to the provider's page and a simulated wallet, next to every request between traveler, agent, provider and wallet. To run it yourself you need Node.js 22.13 or later and pnpm 9.4.0:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm demo:init
pnpm demo:web
```

Then open the `Playground:` link it prints. [Getting started](docs/getting-started.md) covers every command, the checks a change has to pass, the three-terminal demo and the packed consumer.

## Help wanted

- **Wallet testing.** If you have an Android phone with Google Wallet, an iPhone with an ID in Apple Wallet, or relying-party access with either, [Testing with a real wallet](docs/wallet-testing.md) explains how to run the demo provider against it and what to report.
- **Roadmap items.** The [roadmap](docs/roadmap.md) lists what is missing, including a durable store, an agent linking flow and an MCP tool wrapper.
- **Everything else.** See [Contributing](CONTRIBUTING.md).
- **Funding.** You can support the project through [GitHub Sponsors](https://github.com/sponsors/linhoangce).

## Documentation

The documentation is published at [linhoangce.github.io/no-identity-sdk](https://linhoangce.github.io/no-identity-sdk/).

- [Getting started](docs/getting-started.md)
- [The web demo](docs/demo.md)
- [Agent quickstart](docs/agent-quickstart.md)
- [Booking provider quickstart](docs/provider-quickstart.md)
- [Building with coding agents](docs/coding-agents.md): [llms.txt](https://linhoangce.github.io/no-identity-sdk/llms.txt), [llms-full.txt](https://linhoangce.github.io/no-identity-sdk/llms-full.txt) and rules for a project's `AGENTS.md`
- [Protocol and wallet profile support](docs/protocol.md)
- [Testing with a real wallet](docs/wallet-testing.md)
- [Roadmap](docs/roadmap.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

[Apache-2.0](LICENSE)
