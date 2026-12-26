# Building with coding agents

This documentation is published in forms a coding agent can read directly, and the block below gives an agent the rules for writing code against the SDK.

## Point your agent at the docs

| File | Contents |
| --- | --- |
| [`llms.txt`](https://linhoangce.github.io/no-identity-sdk/llms.txt) | An index of every page, with a one-line summary each, in the [llms.txt](https://llmstxt.org) format. |
| [`llms-full.txt`](https://linhoangce.github.io/no-identity-sdk/llms-full.txt) | Every page in one Markdown file. |
| `<page>.md` | Any page as Markdown at the same path, for example [`getting-started.md`](https://linhoangce.github.io/no-identity-sdk/getting-started.md). |

Each HTML page also links its Markdown copy with `<link rel="alternate" type="text/markdown">` and the index with `<link rel="describedby">`.

## Rules for your project's agent instructions

Paste this into the `AGENTS.md` (or `CLAUDE.md`, `.cursor/rules`, or similar) of a project that uses the SDK. It repeats the requirements from the [agent quickstart](agent-quickstart.md) and the [provider quickstart](provider-quickstart.md) as rules an agent can follow.

```md
## No Identity SDK

This project uses the No Identity SDK. Documentation for agents: https://linhoangce.github.io/no-identity-sdk/llms.txt

### Always
- The SDK is an early preview. Apple Wallet and Google Wallet are unverified. Use synthetic identity values; never real identities or real bookings.
- The personal agent never receives identity values. Do not add agent-side code, prompts, tools or logs that ask for, store or forward a traveler's name, birth date or document number.
- The packages are on npm under `@no-identity`: install `@no-identity/agent` for a personal agent, `@no-identity/booking-provider` for a booking provider.

### Personal agent (@no-identity/agent)
- Use one `AgentClient` per linked provider. Pin the provider's offer-signing public keys and registry document from an authenticated source. Keep signing keys out of chat and tool transcripts.
- Show the offer with `describeOffer(offer.view)` and get the traveler's explicit approval of that exact offer before calling `authorizeAndCreate(offer, { passengerRef })`. Never authorize on the traveler's behalf.
- Use an opaque `passengerRef`, never a name or an ID number.
- Send the URL from `shareButton(status)` to the traveler as a link. Opening it is not consent; the wallet asks separately.
- With the same client, use `waitForCompletion(txnId, { timeoutSeconds, intervalSeconds })` when available, or call `advance(txnId)` on a bounded schedule. Report the locator only when the state is `completed`. A timeout does not cancel a booking; check the same transaction before retrying.
- If the state is `authorization_required` or `expired`, or an `AgentClientError` has the code `offer_changed` or `offer_expired`, stop, fetch the current offer and ask the traveler again. Never reauthorize silently.
- Do not log share URLs, request proofs or continuations. In-flight state is kept in memory and does not survive a restart.

### Booking provider (@no-identity/booking-provider)
- Configure `createBookingService` with the provider's canonical HTTPS origin. `environment: "test"` with an `http://localhost` origin is for local runs only.
- Serve the share page and accept the wallet's response on that origin. Never forward the encrypted response or decrypted values to an agent, a proxy or telemetry.
- Make the booking sink's `reserve` idempotent by `reservation_key`, including after timeouts. `lookup` returns true only for a durable booking, false only when it is safe to reserve the same key again, and throws when unsure.
- Never put data returned by the booking sink into a response to the agent.
- `MemoryTransactionStore` is for single-process tests. Keep signing and token keys out of source and logs.
- Before handling real data or bookings, meet every requirement at the end of the provider quickstart.
```

## Working on the SDK itself

The repository has its own [`AGENTS.md`](https://github.com/linhoangce/no-identity-sdk/blob/main/AGENTS.md) with the commands a change must pass and the repository's conventions.
