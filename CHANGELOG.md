# Changelog

## Unreleased

- `@no-identity/agent` adds `AgentClient.waitForCompletion` to poll a transaction with a timeout and optional `AbortSignal`. The demo CLI uses it for the wallet step.
- `@no-identity/booking-provider` depends on hono 4.13.26, which fixes [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m). The advisory concerns hono's AWS Lambda adapters, which the SDK does not use.
- The package READMEs give the npm install command; they said the packages were not published.
- `CONTRIBUTING.md` says how AI-assisted contributions are handled.
- Breaking: `@no-identity/booking-provider` refuses a `testOnly` presentation adapter, such as the Google sandbox one, unless `environment` is `"test"`; before, only `environment: "production"` refused it, so a service that left `environment` unset accepted the shared sandbox requester. `serviceId` must equal `origin`, as the protocol documents.
- `@no-identity/booking-provider` deletes the identity values of a transaction that can no longer book: when it turns `authorization_required`, and once its continuation has expired. Before, they stayed in the store indefinitely, even for an offer with `retention_days: 0`.
- Breaking: `AgentClient` refuses a `serviceId` that is not an HTTPS origin, or `http://localhost` for local runs, so request proofs, continuations and share links never travel in cleartext.
- `pnpm demo:init` writes private keys readable by their owner only.
- Development dependencies: vitest runs on vite 8.3.8 and the documentation site on vite 6.4.6, which fix advisories including remote code execution through a network-exposed dev server. The release workflow no longer restores a dependency cache in the job that publishes.
- A `release` workflow publishes the five `@no-identity` packages to npm when a `v*` tag is pushed: it checks the tag matches every package version, runs the full check suite, publishes the verified tarballs in dependency order with provenance, and opens a GitHub Release.
- `pnpm demo:web`: a local web demo with a phone screen (agent chat, provider share page, simulated wallet consent sheet) next to a live view of every request between traveler, agent, provider and wallet. The wallet screen is a simulation backed by the synthetic wallet.
- A documentation site and landing page built with VitePress and published to GitHub Pages. The landing page plays a recorded run of the web demo step by step in a loop, and a full-screen version lets visitors take each step; `pnpm demo:record` makes the recording and `--check` keeps it in step with the demo; each deploy, and a weekly rebuild, replays a freshly recorded run so the flight date stays ahead.
- Documentation for coding agents: `llms.txt`, `llms-full.txt` and a Markdown copy of every page, linked from each page's `<head>`, and a page with rules to paste into a project's `AGENTS.md`.
- The demo offer is a domestic flight that asks for given name, family name and date of birth.
- `@no-identity/booking-provider`: the `log` event for a rejected wallet response carries a `reason`, such as `origin_mismatch`, `verifier:untrusted_issuer` or `value_format:person.given_name`. It holds fixed words, verifier error codes and registry field ids only, never an identity value or an error message. The HTTP response is unchanged: `{ "error": "invalid_response" }`. The demo provider prints the reason and the web demo shows it in the routing view.
- `pnpm demo:init` writes `.demo/multipaz-testapp-iaca.pem`, the public test issuer certificate of the Multipaz Test App, also when the other demo material already exists. `docs/wallet-testing.md` has the setup for running the demo provider against that app on an Android phone and a table of the rejection reasons.
- `pnpm demo:multipaz` and `pnpm demo:multipaz:e2e` run the demo provider against a headless wallet in `interop/multipaz`, built on the Multipaz library 0.102.0. Both profiles book with a Multipaz driving licence and with a Multipaz photo ID; no browser, phone or wallet app is involved. `docs/wallet-testing.md` has the results and what is still unconfirmed about photo ID element names. Needs a JDK, version 21 or later.
- Breaking: the elements a field registry lists for one document type are alternatives, most preferred first, instead of all being required. An entry may carry a `path` into a nested value and a `protocols` list that limits it to requests in those Digital Credentials protocols, and a list holds at most 8 entries. Default registry version 3 lists, for a photo ID, `given_name_unicode` then `given_name`, `family_name_unicode` then `family_name`, and `birth_date` as a date then the date nested inside it, covering what Apple, Google and Multipaz document. The `_unicode` names are requested over Annex C only, the profile through which Apple Wallet is reached, so a signed OpenID4VP photo ID request has one name per field and does not depend on a wallet reading `claim_sets`. An Annex C request asks for every alternative; a signed OpenID4VP request expresses them as DCQL `claim_sets` only when a field has more than one, so driving licence and Google ID pass requests are unchanged. The provider takes the first alternative that is disclosed, readable and in the field's format. Rejection reasons `missing_element`, `value_type` and `value_format` report the furthest any alternative got; `value_conflict` is gone. `requestedFields` in `@no-identity/protocol` replaces `requestedElements`. An offer whose alternatives give more than 64 element combinations for a document type is refused with `too_many_alternatives`.
- First real-wallet run on record: the Multipaz Test App on an Android 16 emulator presented a test mDL through Chrome's Digital Credentials API and Play services' Credential Manager, the Annex C verifier accepted the response and the agent completed a booking. `docs/emulator-testing.md` is a step-by-step reproduction with screenshots, including the non-obvious device requirements (a signed-in Google account, a lockscreen credential, Chrome 141+ and the IPv6 `adb reverse` workaround).

## 0.2.0-preview.0

First public preview, published to npm under `@no-identity`.

- Five packages under `@no-identity`: `agent`, `booking-provider`, `protocol`, `mdoc-request` and `mdoc-verifier`, built as ESM with type declarations.
- The `no-identity/0.2` protocol: signed offers, booking intents bound to one offer, agent request proofs, a provider share page for wallet consent and idempotent completion.
- Presentation adapters for ISO 18013-7 Annex C and signed OpenID4VP, tested against a synthetic wallet only.
- A demo with a provider server, an agent CLI and a synthetic wallet over HTTP.
- Checks that run on Windows, macOS and Linux.
- Apache-2.0 license.
