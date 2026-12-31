---
layout: false
title: Zeropaz
titleTemplate: Identity separation for agentic bookings
description: Zeropaz enables AI agents to complete transactions without accessing personal information. See how agents, airlines and digital wallets work together.
---

<LandingPage>

<template #hero>

# Identity separation for agentic bookings

Zeropaz lets AI agents complete bookings without accessing personal information. With the passenger's consent, their digital wallet sends encrypted ID details directly to the airline.

<div class="actions">

[Explore the SDK](https://docs.zeropaz.com/) [Become a design partner][partnership]

</div>
</template>

<section class="steps">

## How it works at checkout

1. **The agent requests a booking** The passenger approves a specific flight and fare. The agent sends the airline a signed booking request.
2. **The wallet asks for consent** The passenger reviews the airline's ID request. If they approve, the wallet encrypts the requested details so only the airline can read them.
3. **The airline confirms the flight** The airline verifies the wallet response and makes the reservation. The agent receives a booking reference without seeing the passenger's name, birth date or document number.

[Inspect the requests in the demo](https://docs.zeropaz.com/demo)

</section>
<section class="split">

## For airlines and booking platforms

<div>

Set ID requirements once in your checkout instead of building a separate form for each AI agent. For an age-restricted fare, a supported wallet can confirm that a passenger is 18 or older without sharing a birth date.

[See how age checks work](https://docs.zeropaz.com/protocol#age-only-requests)

</div>
</section>
<section class="split">

## No Identity SDK

<div>

Use the TypeScript packages to build a booking service or an AI agent and inspect the requests between them. This preview is for test bookings with synthetic identities only.

- [Booking provider quickstart](https://docs.zeropaz.com/provider-quickstart)
- [Agent quickstart](https://docs.zeropaz.com/agent-quickstart)
- [Developer documentation](https://docs.zeropaz.com/getting-started)
- [Wallet support and testing](https://docs.zeropaz.com/protocol#presentation-profiles)

</div>
</section>
<section class="partner">

## Test a booking flow with us

We're inviting airline, booking platform, AI agent and wallet teams to become design partners. Bring one checkout flow and we'll test what each party receives.

[Start a public GitHub discussion][partnership]

</section>
</LandingPage>

[partnership]: https://github.com/zeropaz/no-identity-sdk/discussions/new?category=general&title=Zeropaz%20design%20partnership
