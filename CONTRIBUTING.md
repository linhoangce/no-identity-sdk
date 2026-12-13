# Contributing

Thank you for helping. The project is an early preview, and the most valuable contributions right now are reports from real wallets and work on the [roadmap](docs/roadmap.md).

## Ground rules

- Use synthetic or test identities only. Never commit or post real identity values, wallet responses, share links, credentials or private keys.
- For a change to the protocol or a public API, open an issue first so the design can be agreed.
- Report security problems privately, as described in [Security](SECURITY.md).
- Contributions are accepted under the [Apache-2.0 license](LICENSE), the same license as the project. There is no contributor license agreement to sign.

## Set up

You need Node.js 22.13 or later and pnpm 9.4.0. See [Run locally](README.md#run-locally).

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm build` | Compiles every package to `dist/`. Run it before `typecheck` or `example`. |
| `pnpm typecheck` | Type-checks sources, tests and the demo. |
| `pnpm test` | Builds, then runs every package's tests. |
| `pnpm example` | Runs one in-process booking with synthetic credentials. |
| `pnpm test:packages` | Packs the packages and runs the walkthrough from the tarballs. |
| `pnpm demo:e2e` | Runs the provider, agent and synthetic wallet over HTTP, then the web demo's flow. |
| `pnpm demo:web` | Serves the web demo: a phone screen and a live view of every request. Needs `pnpm demo:init` once. |
| `pnpm schemas` | Regenerates the JSON Schemas in `docs/schemas/`. |

## Where things are

| Path | Contents |
| --- | --- |
| `packages/protocol` | Signed offers, booking intents, field registry, request proofs, wire schemas. |
| `packages/agent` | The agent client. |
| `packages/booking-provider` | The provider service, presentation adapters and store interfaces. |
| `packages/mdoc-request`, `packages/mdoc-verifier` | Wallet request builders and response verification. |
| `examples/demo` | Provider server, agent CLI and synthetic wallet. |
| `examples/demo/web` | The page served by `pnpm demo:web`: plain HTML, CSS and ES modules, type-checked by `pnpm typecheck`. |
| `docs/schemas` | JSON Schemas. Files generated from the zod schemas are checked by a test; edit the zod schema and run `pnpm schemas`. |

Tests live in each package's `test/` folder. `packages/booking-provider/test/two-service.test.ts` runs the agent against two providers with both wallet profiles and is the best place to see the whole flow. Tests scan everything the agent receives for identity values; keep that property when you add a flow.

## Pull requests

- Keep each pull request to one change.
- Add or update tests for any change in behavior.
- Update the docs and the status tables in `README.md` and `docs/protocol.md` when behavior or support changes.
- Run `pnpm schemas` after changing a zod schema and commit the result.
- Pin new dependencies to an exact version that has been published for at least seven days.
- All of `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm example`, `pnpm test:packages` and `pnpm demo:e2e` must pass. CI runs them on Linux, Windows and macOS.

The packages are not published to npm yet, and the repository has no publishing or deployment jobs.
