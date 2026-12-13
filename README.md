# No Identity SDK

TypeScript SDKs that let a personal AI agent book on a traveler's behalf without the agent ever receiving the traveler's identity. The traveler approves one exact offer with their agent, then separately approves sharing identity from their digital wallet. The wallet sends that identity straight to the booking provider. The agent gets a status and a booking locator, never a name, birth date or document number.

**Status: early preview, synthetic data only.** The agent-to-provider flow is implemented and tested end to end with a synthetic wallet. It has not been verified against Apple Wallet, Google Wallet or any other real wallet, and that is where help is most wanted. Do not use it with real identities or real bookings.

## How it works

```mermaid
sequenceDiagram
    actor Traveler
    participant Agent as Personal agent
    participant Provider as Booking provider
    participant Wallet as Digital wallet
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
```

Two approvals stay separate: approving the offer authorizes the booking, and consenting in the wallet shares identity. If the offer changes after approval, nothing is booked and the agent has to ask again.

## What is verified

| Area | State |
| --- | --- |
| Agent and provider flow: signed offers, booking intents, request proofs, replay protection, idempotent completion | Tested with synthetic data, in process and over real HTTP. |
| ISO 18013-7 Annex C requests and responses (`org-iso-mdoc`) | Tested against a synthetic wallet only. Not verified with Apple Wallet or Safari. |
| Signed OpenID4VP requests and responses (`openid4vp-v1-signed`) | Tested against a synthetic wallet only. Not verified with Google Wallet, in its sandbox or in production. |
| Share page in a browser with a real wallet | Not verified. |
| Storage | In memory, single process. No durable store yet. |
| Issuer revocation checking | Not implemented. |
| npm packages | Not published yet. Use a clone of this repository. |

## Packages

| You are building | Use |
| --- | --- |
| A personal agent that books for a traveler | `@no-identity/agent` |
| A booking provider that accepts those bookings | `@no-identity/booking-provider` |

Both build on three lower-level packages that you only need directly for custom integrations: `@no-identity/protocol` (signed offers, booking intents, field registry, request proofs and wire schemas), `@no-identity/mdoc-request` (wallet request builders) and `@no-identity/mdoc-verifier` (wallet response verification).

## Run locally

You need Node.js 22.13 or later and pnpm 9.4.0, for example from `npm install --global pnpm@9.4.0`. If your Node.js includes Corepack, `corepack pnpm` works in place of `pnpm`. The commands are the same in cmd, PowerShell and POSIX shells.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm example
pnpm test:packages
pnpm demo:e2e
```

Run `pnpm build` first: the packages use each other's build output.

- `pnpm example` books once in process with the Annex C adapter and synthetic credentials.
- `pnpm test:packages` packs the five packages, installs the tarballs into a separate project and runs the [packed walkthrough](docs/examples/packed-booking.mjs) there.
- `pnpm demo:e2e` runs a provider server, an agent and a synthetic wallet as separate processes over HTTP, then the same booking through the web demo's server.

## Try the demo

```sh
pnpm demo:init        # once: writes synthetic keys and certificates to .demo/
pnpm demo:web         # prints a "Playground:" link to open in a browser
```

The page shows a phone where an agent chat hands off to an Apple Wallet style consent sheet, next to a live view of every request between traveler, agent, provider and wallet; the wallet screen is a simulation backed by the synthetic wallet, and no real wallet has been verified.

To run each party as its own command instead, so you can watch separate processes or put a real browser and wallet in the middle:

```sh
pnpm demo:provider    # terminal 1: provider on http://localhost:8787
pnpm demo:agent       # terminal 2: shows the offer, asks for approval, prints a share URL
pnpm demo:wallet <share-url>   # terminal 3: synthetic wallet
```

After the wallet step, the agent prints a booking locator and the provider prints one reservation. Instead of the last command you can open the share URL in a browser. Without a wallet the page reports that it cannot continue. To test with a phone and a real wallet, see [Testing with a real wallet](docs/wallet-testing.md). Every command accepts `--help`.

## Run the packed consumer

To keep the packed tarballs and the consumer project, pass an empty directory outside the checkout:

```sh
pnpm test:packages /path/to/empty-directory
```

It writes five tarballs to `artifacts/` and a consumer project to `consumer/`, where `node booking.mjs` reruns the walkthrough. Expected output: two completed bookings, one reservation per provider, and no identity values in agent responses. The walkthrough runs in process with a test-only adapter and needs no wallet, certificates or network access beyond installing dependencies.

## Help wanted

- **Wallet testing.** If you have an Android phone with Google Wallet, an iPhone with an ID in Apple Wallet, or relying-party access with either, [Testing with a real wallet](docs/wallet-testing.md) explains how to run the demo provider against it and what to report.
- **Roadmap items.** The [roadmap](docs/roadmap.md) lists what is missing, including a durable store, an agent linking flow and an MCP tool wrapper.
- **Everything else.** See [Contributing](CONTRIBUTING.md).
- **Funding.** You can support the project through [GitHub Sponsors](https://github.com/sponsors/linhoangce).

## Documentation

- [Agent quickstart](docs/agent-quickstart.md)
- [Booking provider quickstart](docs/provider-quickstart.md)
- [Protocol and wallet profile support](docs/protocol.md)
- [Testing with a real wallet](docs/wallet-testing.md)
- [Roadmap](docs/roadmap.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

[Apache-2.0](LICENSE)
