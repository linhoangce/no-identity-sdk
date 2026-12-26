# Getting started

Try a flight booking with a simulated wallet. You don't need a phone, a real ID or an API key. To use the published npm packages instead, see the [agent](agent-quickstart.md) or [provider](provider-quickstart.md) quickstart.

## Run locally

You need Node.js 22.13 or later and pnpm 9.4.0 (`npm install --global pnpm@9.4.0`). If your Node.js includes Corepack, `corepack pnpm` works in place of `pnpm`.

### Try the demo

From the root of a [fresh clone](https://github.com/linhoangce/no-identity-sdk), run these four commands in cmd, PowerShell or a POSIX shell:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm demo:init
pnpm demo:web
```

Open the full **`Playground:`** link printed by the last command. Tap the suggestion on the phone, approve the fare, then consent to share the synthetic ID. Watch the requests beside the phone: the provider gets the details and the agent gets a booking locator. [The web demo](demo.md) explains what is real and what is simulated.

Press Ctrl+C to stop the server. The demo imports the built packages, and `demo:init` writes synthetic keys and certificates to `.demo/`. Next time, run just `pnpm demo:web`. If you created `.demo/` before the demo offer changed, run `pnpm demo:init --force` once to replace the old test material.

If port 8787 is busy, use another free port in **both** options:

```sh
pnpm demo:web --port 8788 --origin http://localhost:8788
```

### Run in three terminals

To watch the parties separately, stop the web demo and run one command per terminal. Approve the offer in the second terminal, then replace `SHARE_URL` with the link it prints.

```sh
pnpm demo:provider
pnpm demo:agent
pnpm demo:wallet SHARE_URL
```

After the wallet step, the agent prints a booking locator and the provider prints one reservation. Instead of the last command you can open the share URL in a browser. Without a wallet the page reports that it cannot continue. To test with a phone and a real wallet, see [Testing with a real wallet](wallet-testing.md). Every command accepts `--help`.

## Check a change

After installing and building, run these checks before submitting a change. You don't need them to try the demo.

```sh
pnpm typecheck
pnpm test
pnpm example
pnpm test:packages
pnpm demo:e2e
```

- `pnpm example` books once in process with the Annex C adapter and synthetic credentials.
- `pnpm test:packages` packs the five packages, installs the tarballs into a separate project and runs the [packed walkthrough](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/examples/packed-booking.mjs) there.
- `pnpm demo:e2e` runs a provider server, an agent and a synthetic wallet as separate processes over HTTP, then the same booking through the web demo's server.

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
