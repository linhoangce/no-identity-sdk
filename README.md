# No Identity SDK

**Delegate the task, not your identity.**

If an airline needs your passport number, why should your AI agent see it?

No Identity SDK is an open-source TypeScript project that lets an AI agent coordinate a booking while the traveler's wallet shares identity details directly with the provider.

[Our vision](VISION.md) is for providers to define their identity requirements once and use the same integration across supported AI agents and digital wallets.

**When the agent fills in the form**, it receives the same personal details as the service.

```text
You ── ID details ──► AI agent ── completed form ──► Service
```

**With No Identity SDK**, you approve the transaction with your agent and separately consent to sharing identity details in your wallet.

```text
You ── approval ──► AI agent ── intent ────► Service
                                                ▲
Your wallet ─────────── identity ───────────────┘
```

Your wallet sends the requested details directly to the service. The agent sees **which fields are required** without seeing **their values**.

**Travel is our first implementation.** The same question applies to scheduling a medical appointment or proving your age at checkout: what does the service need to know that the agent doesn't? Those are possible applications, not supported integrations.

## See it in a flight booking

**Early preview.** Use synthetic data only. Do not use real identities or make real bookings.

In this scripted demo, you approve a specific flight with your agent, then approve sharing a **synthetic driving licence number** in the simulated wallet. Follow the green rows: Pacific Air gets the identity details. The agent gets a booking status and locator.

[![Play the 30-second demo: the wallet shares a licence number with Pacific Air and the agent receives a booking locator.](.github/demo-preview.jpg)](https://linhoangce.github.io/no-identity-sdk/booking-demo.mp4)

[Watch the video (30s)](https://linhoangce.github.io/no-identity-sdk/booking-demo.mp4) or [step through the requests](https://linhoangce.github.io/no-identity-sdk/demo/index.html).

## Tested with the Multipaz Test App

In a separate run on an Android emulator, Chrome opened the Android credential selector and Multipaz asked for consent. This test shared **name and date of birth** from a synthetic driving licence, not the licence number shown in the video.

<p>
  <img src="docs/public/emulator/credential-selector.png" width="220" alt="Android's credential selector offers a test driving licence to the local booking provider.">
  <img src="docs/public/emulator/wallet-consent.png" width="220" alt="Multipaz asks for consent to share the test holder's name and date of birth.">
</p>

The provider accepted the wallet response and the agent printed `Booking completed. Locator: 985E273465`. [Reproduce the test and see all seven screenshots](docs/emulator-testing.md).

## Start building

Choose the TypeScript SDK for your side of the booking:

| Quickstart | Install |
| --- | --- |
| [Build a personal agent](docs/agent-quickstart.md) | `npm install @no-identity/agent` |
| [Accept bookings as a provider](docs/provider-quickstart.md) | `npm install @no-identity/booking-provider` |

Both SDKs use `@no-identity/protocol`, `@no-identity/mdoc-request` and `@no-identity/mdoc-verifier`. You only need these packages directly for custom integrations.

### Run the demo locally

From a clone of this repository, with Node.js 22.13 or later and pnpm 9.4.0:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm demo:init
pnpm demo:web
```

Open the `Playground:` link it prints. [Getting started](docs/getting-started.md) also covers the three-terminal demo and the packed consumer.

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

Apple Wallet and Google Wallet remain unverified.

| Area | State |
| --- | --- |
| Agent and provider flow: signed offers, booking intents, request proofs, replay protection, [bounded polling](docs/agent-quickstart.md#wait-for-completion), idempotent completion | Tested with synthetic data, in process and over real HTTP. |
| [Age-only requests](docs/protocol.md#age-only-requests) (18 or older, 21 or older) | Tested with synthetic mDL, ISO Photo ID and Google ID pass credentials. No birth date required. |
| [OpenTelemetry privacy check](examples/demo/otel/README.md) | Optional local test of agent and provider traces for synthetic identity values during confirmation, validation errors and retries. |
| ISO 18013-7 Annex C requests and responses (`org-iso-mdoc`) | Verified end to end with the Multipaz Test App on an Android emulator ([reproduction recipe](docs/emulator-testing.md)), and tested against the wallet code of the Multipaz library without a browser or device. Not verified with Apple Wallet or Safari. |
| Signed OpenID4VP requests and responses (`openid4vp-v1-signed`) | Tested against a synthetic wallet, and against the wallet code of the Multipaz library without a browser or device. Not verified with Google Wallet, in its sandbox or in production. |
| Share page | Same-device flow verified in Chrome 159 on Android. [Browser protocol filtering](docs/protocol.md#presentation-profiles) tested with simulated browser APIs only. Not verified in Safari or cross-device. |
| Storage | In memory, single process. No durable store yet. |
| Issuer revocation checking | Not implemented. |
| npm packages | Published to npm under `@no-identity`. |

## Help wanted

Star this repo to find it again as we test more wallets, or [follow the wallet testing roadmap](docs/roadmap.md#real-wallet-verification).

- **First contribution.** Pick a [good first issue](https://github.com/linhoangce/no-identity-sdk/labels/good%20first%20issue). Each says what to change and when it is done.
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
