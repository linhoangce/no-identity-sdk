# Changelog

## 0.2.0-preview.0

First public preview. Not published to npm.

- Five packages under `@no-identity`: `agent`, `booking-provider`, `protocol`, `mdoc-request` and `mdoc-verifier`, built as ESM with type declarations.
- The `no-identity/0.2` protocol: signed offers, booking intents bound to one offer, agent request proofs, a provider share page for wallet consent and idempotent completion.
- Presentation adapters for ISO 18013-7 Annex C and signed OpenID4VP, tested against a synthetic wallet only.
- A demo with a provider server, an agent CLI and a synthetic wallet over HTTP.
- Checks that run on Windows, macOS and Linux.
- Apache-2.0 license.
