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
pnpm demo:web       # local web demo; run pnpm demo:init once first
pnpm demo:record    # after changing what the web demo shows; commit examples/demo/web/recording.json
pnpm docs:build     # the documentation site; after changing anything in docs/
pnpm schemas        # after changing a zod schema; commit the regenerated files
```

A change is verified when all of build, typecheck, test, example, `test:packages` and `demo:e2e` pass.

## Conventions

- Dependencies are pinned to exact versions. Add one only if it has been published for at least seven days.
- Text files use LF line endings (`.gitattributes`).
- Use synthetic identity values only. Tests assert that no identity value reaches the agent; keep that assertion in any new flow.
- Files in `docs/schemas` that are generated from zod schemas must not be edited by hand. Neither must `examples/demo/web/recording.json` or the generated `docs/public/demo/`.
- The documentation site is its own workspace package (`docs/package.json`) so that VitePress and its Vite version stay out of the SDK's test setup.
- Packages import each other through their package names, never through another package's `src/`.
- The five packages publish to npm in lockstep: pushing a `v*` tag runs the `release` workflow, which requires the tag to match every package version.
