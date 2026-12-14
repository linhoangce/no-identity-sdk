---
layout: home
title: No Identity SDK
titleTemplate: Your agent books. It never sees your ID.

hero:
  name: No Identity SDK
  text: Your agent books. It never sees your ID.
  tagline: TypeScript SDKs for personal AI agents and booking providers. The traveler approves one exact offer with their agent, then shares identity from their wallet straight to the provider. Early preview, synthetic data only.
  actions:
    - theme: brand
      text: See it in action
      link: "#see-it-in-action"
    - theme: alt
      text: Get started
      link: /getting-started
    - theme: alt
      text: View on GitHub
      link: https://github.com/linhoangce/no-identity-sdk

features:
  - title: The agent never receives identity
    details: Name, date of birth and document numbers go from the wallet to the provider, encrypted. The agent gets a status and a booking locator.
  - title: Two separate approvals
    details: Approving an offer authorizes the booking. Consenting in the wallet shares identity. If the offer changes after approval, nothing is booked and the agent has to ask again.
  - title: Signed, exact offers
    details: The provider signs each offer. The traveler's approval is bound to its terms, price, requested fields and retention, not to a description of them.
---

## See it in action

A recording of a real run of the SDK, replayed in your browser. Tap the suggestion in the phone, approve the flight, share your ID and confirm in the wallet. On the right, every request between the four parties appears as it happened. Green rows carry identity, and none of them touches the agent.

<div class="demo-frame"><iframe src="demo/index.html" title="Replay of the No Identity web demo" loading="lazy"></iframe></div>

<p class="demo-links"><a href="demo/index.html" target="_blank" rel="noopener">Open full screen</a> · <a href="demo.html">What the demo shows</a> · <a href="getting-started.html#try-the-demo">Run it yourself</a></p>

The provider, the agent client, the signed offer and booking intent, the wallet request, its encryption and its verification are the SDK's own code. Only the wallet screen is a simulation, answered by a synthetic wallet.

## How it works

| | From → to | What happens |
| --- | --- | --- |
| 1 | Agent → provider | Fetches the provider's signed offers. |
| 2 | Agent → traveler | Shows the exact offer and the identity fields it needs. |
| 3 | Traveler → agent | Approves this offer. |
| 4 | Agent → provider | Sends a signed booking intent for that offer. |
| 5 | Provider → agent | Returns a share link on the provider's own website. |
| 6 | Agent → traveler | Shows a "Share ID" link. |
| 7 | Traveler → provider | Opens the share page. |
| 8 | Provider → wallet | Asks for exactly the required fields, in a signed request. |
| 9 | Traveler → wallet | Consents to share. |
| 10 | Wallet → provider | Sends the identity, encrypted, directly. |
| 11 | Agent → provider | Completes the booking. |
| 12 | Provider → agent | Returns a booking locator and no identity values. |

## Status

::: warning Early preview
The agent and provider flow is tested end to end with a synthetic wallet, in process and over HTTP. It has not been verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings. See [what is verified](/protocol#presentation-profiles) and the [roadmap](/roadmap).
:::

## Packages

| You are building | Use |
| --- | --- |
| A personal agent that books for a traveler | `@no-identity/agent`, see the [agent quickstart](/agent-quickstart) |
| A booking provider that accepts those bookings | `@no-identity/booking-provider`, see the [provider quickstart](/provider-quickstart) |

Both build on `@no-identity/protocol`, `@no-identity/mdoc-request` and `@no-identity/mdoc-verifier`, which you only need directly for custom integrations. The packages are not on npm yet; work from a clone of the repository.

## Help wanted

If you have an iPhone with an ID in Apple Wallet, an Android phone with Google Wallet, or relying-party access with either, [Testing with a real wallet](/wallet-testing) explains how to run the demo provider against it and what to report.
