# Roadmap

These are known gaps, roughly in order of how much they block real use. None has an owner or a date. Before you write code, comment on the linked issue, or open one if there is none, so the design can be agreed first.

## Real-wallet verification

One wallet app is verified: the Multipaz Test App answered an Annex C request end to end on an Android emulator — see [Testing on an Android emulator](emulator-testing.md). Both profiles also pass against the wallet code of the Multipaz library, [without a browser or device](wallet-testing.md#multipaz-library-without-a-device). Each remaining path needs someone with the right device and relying-party access to run it and report what happens. See [Testing with a real wallet](wallet-testing.md).

- ISO 18013-7 Annex C with Apple Wallet and Safari ([#1](https://github.com/linhoangce/no-identity-sdk/issues/1)).
- Signed OpenID4VP with Google Wallet, sandbox first ([#2](https://github.com/linhoangce/no-identity-sdk/issues/2)).
- The share page in other real browsers, and cross-device presentation.
- The field mappings in the default registry against real credentials. For a photo ID, Apple, Google and Multipaz disagree on element names and on the shape of the date of birth; the registry lists the alternatives, and which a real credential uses is unconfirmed.
- Annex C requests in ISO/IEC 18013-5 version 1.1, whose `alternativeDataElements` let a wallet return one of several names instead of all it holds. It changes the request for every wallet and needs a device to verify.

## Async durable store

`TransactionStore` is synchronous and the only implementation keeps state in memory in one process. A provider cannot run more than one instance or survive a restart. The interface needs to support a database while keeping the guarantees the tests rely on: serializable transactions, rollback on error and no double booking. See [#3](https://github.com/linhoangce/no-identity-sdk/issues/3).

## Agent linking flow

A provider is configured with a fixed list of agent public keys. There is no way for a traveler to link a new agent to a provider, or to revoke one. This needs a protocol design, including how the provider knows the traveler agreed. See [#4](https://github.com/linhoangce/no-identity-sdk/issues/4).

## Agent state persistence

`AgentClient` keeps in-flight transactions in memory. After a restart it cannot continue or safely retry a booking it started. See [#5](https://github.com/linhoangce/no-identity-sdk/issues/5).

## Issuer revocation checking

The verifier checks the issuer certificate chain and validity dates. It does not check whether an issuer or document signer certificate has been revoked. See [#6](https://github.com/linhoangce/no-identity-sdk/issues/6).

## MCP tool wrapper

Expose the agent client as Model Context Protocol tools so an LLM-based agent can use it without custom TypeScript. The design has to keep the rule that a human approves the exact offer before the agent authorizes it. See [#7](https://github.com/linhoangce/no-identity-sdk/issues/7).

## Reusable synthetic wallet

The synthetic wallet lives in the test folders of `booking-provider` and `mdoc-verifier`, and the demo imports it from there. It should become its own testing package so integrators can use it in their tests. See [#8](https://github.com/linhoangce/no-identity-sdk/issues/8).
