---
layout: home
title: No Identity SDK
titleTemplate: Your agent books. It never sees your ID.

hero:
  name: No Identity SDK
  text: Your agent books. It never sees your ID.
  tagline: TypeScript SDKs for AI agents and booking providers. The traveler's wallet sends identity straight to the provider; the agent gets a status and a booking locator.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: View demo
      link: "#demo"
    - theme: alt
      text: GitHub
      link: https://github.com/linhoangce/no-identity-sdk

features:
  - title: Agent SDK
    details: "<code>AgentClient</code> verifies the provider's signed offers, signs a booking intent once the traveler approves, and follows the booking to completion with <code>advance()</code>. Every response is schema-checked and has no identity fields."
    link: /agent-quickstart
    linkText: Agent quickstart
  - title: Provider SDK
    details: "<code>createBookingService</code> returns a Hono app with the offer, transaction, share-page and completion routes, request proofs, replay protection and idempotent booking. You supply offers, keys, a store and a reservation sink."
    link: /provider-quickstart
    linkText: Provider quickstart
  - title: Wallet profiles
    details: "Builds Digital Credentials API requests and verifies the encrypted responses for ISO 18013-7 Annex C (<code>org-iso-mdoc</code>) and signed OpenID4VP (<code>openid4vp-v1-signed</code>)."
    link: /protocol#presentation-profiles
    linkText: Protocol and wallet profiles
---

## Demo

Ari, a personal agent, books a flight to San Francisco. On the right is every request between the traveler, the agent, the airline and the wallet; green rows carry identity, and none of them touches the agent.

<div class="demo-frame"><iframe src="demo/index.html?autoplay" title="The No Identity web demo booking a flight" loading="lazy"></iframe></div>

<p class="demo-links"><a href="demo/index.html" target="_blank" rel="noopener">Try it yourself</a> · <a href="demo.html">What the demo shows</a> · <a href="getting-started.html#try-the-demo">Run it locally</a></p>

## How it works

<!--@include: ../README.md#flow-->

## Status

::: warning Early preview
The agent and provider flow is tested end to end with a synthetic wallet, in process and over HTTP. It has not been verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings. See [what is verified](/protocol#presentation-profiles) and the [roadmap](/roadmap).
:::

## Packages

| You are building | Use |
| --- | --- |
| A personal agent that books for a traveler | `@no-identity/agent`, see the [agent quickstart](/agent-quickstart) |
| A booking provider that accepts those bookings | `@no-identity/booking-provider`, see the [provider quickstart](/provider-quickstart) |

Both build on `@no-identity/protocol`, `@no-identity/mdoc-request` and `@no-identity/mdoc-verifier`, which you only need directly for custom integrations. All five are on npm: `npm install @no-identity/agent` for an agent, `npm install @no-identity/booking-provider` for a provider.

## Help wanted

If you have an iPhone with an ID in Apple Wallet, an Android phone with Google Wallet, or relying-party access with either, [Testing with a real wallet](/wallet-testing) explains how to run the demo provider against it and what to report.
