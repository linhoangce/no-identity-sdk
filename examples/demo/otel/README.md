# Check booking traces for identity values

This optional test runs the demo CLI, booking provider and synthetic wallet in separate processes over HTTP. It sends traces to a local OpenTelemetry Collector and scans its file export. It needs no account, credentials, Docker or running demo. Neither the SDK nor the normal workspace install, `pnpm test` or CI uses these OpenTelemetry dependencies.

## Run from the repository root

1. Download the **core** `otelcol` archive for your platform from the [Collector v0.167.0 release](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0), verify its checksum against the release and unpack it. Put `otelcol` on `PATH` or set `OTELCOL_BIN` to the absolute executable path, for example `$env:OTELCOL_BIN = 'C:\tools\otelcol.exe'` in PowerShell or `export OTELCOL_BIN=/opt/otelcol` in a POSIX shell. Do not start it yourself.
2. Install the workspace and the separate, pinned tracing dependencies:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --dir examples/demo/otel install --ignore-workspace --frozen-lockfile
```

3. Run the test:

```sh
pnpm demo:otel:e2e
```

The command generates its own temporary keys, collector configuration, export and synthetic names, date of birth and licence number. Only the wallet receives the full fixture as input. The collector listens on an ephemeral `127.0.0.1` port for OTLP/HTTP and writes newline-delimited JSON to a temporary file. There is no remote exporter. The runner strips inherited `OTEL_*` variables from children and removes the temporary directory on exit. A successful run reports separate agent and provider span counts (polling varies), no identity values and seven detected control leaks.

For changes to this optional harness, also run `pnpm exec tsc -p examples/demo/otel/tsconfig.json`.

## What is tested

- Two bookings complete. The second first submits a signed credential with an invalid given name, sees HTTP 400 and then shares a valid credential. Both agents also send a deliberately invalid catalog query to exercise a client-visible HTTP 400.
- The provider's in-memory reservation sink is **inside** the provider boundary. It must receive all four disclosed values (checked against a digest), but its telemetry must not contain them. After the second write, the test throws a backend error containing those values. The trace records a sanitized exception instead. The agent sees `outcome_unknown` (202), retries completion and gets a confirmation after the provider looks up the existing reservation. The test requires two writes, one reconciliation and two matching booking locators.
- The harness uses the OpenTelemetry JS tracing SDK with manual client and server spans, async context and W3C trace propagation. It captures HTTP methods, route templates, status codes and selected JSON response fields (`state`, `error`, `identity_check`, `locator`). It records provider events, rejection reasons, reservation writes, exception details and lookup outcomes. It does **not** export raw headers, URLs, proofs, request bodies, full responses, wallet contents or reservation arguments. The wallet itself is not instrumented.
- The scanner searches decoded keys and strings recursively, including resources, attributes, events, links, status messages, exception messages and stacks. A separate `control` service deliberately exports one of the synthetic values in all seven locations. The test requires detection in each location. It checks exported span IDs against ended spans, links HTTP client and server spans and requires evidence of each scenario. Missing, empty or incomplete telemetry fails. The runner also checks child output, including the CLI's verbose agent responses.

This checks literal canaries under **this instrumentation**, not arbitrary deployments. It does not detect every encoded, truncated or transformed value, or cover third-party auto-instrumentation, model/tool transcripts, metrics or external log exporters. If your deployment captures different payloads or adds processors, test that configuration separately with synthetic data.
