# Getting started

To build with the SDK, install its packages from npm (`npm install @no-identity/agent` or `npm install @no-identity/booking-provider`) and see the [agent](agent-quickstart.md) and [provider](provider-quickstart.md) quickstarts. This page runs the repository itself.

## Run locally

You need Node.js 22.13 or later and pnpm 9.4.0, for example from `npm install --global pnpm@9.4.0`. If your Node.js includes Corepack, `corepack pnpm` works in place of `pnpm`. Run each command on its own line; they are the same in cmd, PowerShell and POSIX shells.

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
- `pnpm test:packages` packs the five packages, installs the tarballs into a separate project and runs the [packed walkthrough](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) there.
- `pnpm demo:e2e` runs a provider server, an agent and a synthetic wallet as separate processes over HTTP, then the same booking through the web demo's server.

## Try the demo

```sh
pnpm demo:init        # once: writes synthetic keys and certificates to .demo/
pnpm demo:web         # prints a "Playground:" link to open in a browser
```

The page shows a phone where an agent chat hands off to the provider's page and an Apple Wallet style consent sheet, next to a live view of every request between traveler, agent, provider and wallet. The wallet screen is a simulation backed by the synthetic wallet, and no real wallet has been verified. [The web demo](demo.md) explains what each part shows. If you created `.demo/` before the demo offer changed, run `pnpm demo:init --force` once.

To run each party as its own command instead, so you can watch separate processes or put a real browser and wallet in the middle:

```sh
pnpm demo:provider    # terminal 1: provider on http://localhost:8787
pnpm demo:agent       # terminal 2: shows the offer, asks for approval, prints a share URL
pnpm demo:wallet <share-url>   # terminal 3: synthetic wallet
```

After the wallet step, the agent prints a booking locator and the provider prints one reservation. Instead of the last command you can open the share URL in a browser. Without a wallet the page reports that it cannot continue. To test with a phone and a real wallet, see [Testing with a real wallet](wallet-testing.md). Every command accepts `--help`.

## Run the packed consumer

To keep the packed tarballs and the consumer project, pass an empty directory outside the checkout:

```sh
pnpm test:packages /path/to/empty-directory
```

It writes five tarballs to `artifacts/` and a consumer project to `consumer/`, where `node booking.mjs` reruns the walkthrough. Expected output: two completed bookings, one reservation per provider, and no identity values in agent responses. The walkthrough runs in process with a test-only adapter and needs no wallet, certificates or network access beyond installing dependencies.

## Next steps

- Building an agent: [Personal agent quickstart](agent-quickstart.md)
- Building a provider: [Booking provider quickstart](provider-quickstart.md)
- The wire format and wallet profiles: [Protocol](protocol.md)
