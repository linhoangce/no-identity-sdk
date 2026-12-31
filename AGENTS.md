# Notes for coding agents

TypeScript pnpm workspace. Node.js 22.13 or later, pnpm 9.4.0. Packages are in `packages/`, the runnable demo in `examples/demo`.

## Commands

Run from the repository root. They work in cmd, PowerShell and POSIX shells.

```sh
pnpm install --frozen-lockfile
pnpm build          # required before typecheck, example and the demo
pnpm typecheck
pnpm test           # builds first
pnpm example
pnpm test:packages
pnpm demo:e2e
pnpm demo:otel:e2e  # optional: local trace privacy test; see examples/demo/otel/README.md for setup
pnpm demo:web       # local web demo; run pnpm demo:init once first
pnpm demo:record    # after changing what the web demo shows; commit examples/demo/web/recording.json
pnpm demo:ucp       # UCP checkout experiment with a private wallet handoff; see examples/demo/ucp.md
pnpm demo:ucp:e2e   # its contract tests; no network, no demo:init
pnpm docs:build     # build both sites after changing anything in docs/
pnpm exec wrangler deploy --dry-run  # zeropaz.com
pnpm exec wrangler deploy --config docs/wrangler.jsonc --dry-run  # docs.zeropaz.com
pnpm schemas        # after changing a zod schema; commit the regenerated files
pnpm demo:multipaz:e2e  # optional: both wallet profiles against the Multipaz library; needs a JDK 21 or later and downloads Gradle and Multipaz
```

A change is verified when all of build, typecheck, test, example, `test:packages` and `demo:e2e` pass.

## Conventions

- Dependencies are pinned to exact versions. Add one only if it has been published for at least seven days.
- Text files use LF line endings (`.gitattributes`).
- Commit messages carry no `Co-Authored-By` trailer for a bot and no "Generated with" line. Commits are authored by the person who submits them, never by a bot.
- Branches are named `feature/<short-description>`, `fix/<short-description>` or `chore/<short-description>` (documentation, CI, dependencies, releases), in lowercase words joined by hyphens. See `CONTRIBUTING.md`.
- Use synthetic identity values only. Tests assert that no identity value reaches the agent; keep that assertion in any new flow.
- Files in `docs/schemas` that are generated from zod schemas must not be edited by hand. Neither must `examples/demo/web/recording.json` or the generated `docs/public/demo/`.
- `examples/demo/src/ucp/schemas/` is a pinned snapshot of the published UCP schemas with a SHA-256 manifest. Do not edit it by hand; refresh it with `pnpm --filter @no-identity/demo run ucp:schemas`.
- The two VitePress sites share `docs/package.json` so VitePress and its Vite version stay out of the SDK's test setup. `wrangler.jsonc` serves the landing page from `docs/landing/.vitepress/dist`; `docs/wrangler.jsonc` serves the SDK docs from `docs/.vitepress/dist`.
- Packages import each other through their package names, never through another package's `src/`.
- `interop/multipaz` is a Gradle project outside the pnpm workspace: a headless wallet on the Multipaz library, used only by `pnpm demo:multipaz` and `pnpm demo:multipaz:e2e`. Its dependencies are pinned and follow the seven-day rule too. CI does not run it.
- The five packages publish to npm in lockstep: pushing a `v*` tag runs the `release` workflow, which requires the tag to match every package version.
