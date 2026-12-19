# Our vision

Imagine asking your favorite AI assistant to book a flight. It finds a good fare, you approve the flight and price, and your wallet asks whether Pacific Air can have the details it needs from your ID. You share them with the airline. Your assistant gets the booking confirmation.

You shouldn't have to choose your assistant based on which company you trust with your passport.

And Pacific Air shouldn't have to rebuild its booking system every time a traveler switches assistants or wallets.

**We're building No Identity SDK so a provider can define its identity requirements once and use the same integration across supported AI agents and digital wallets.**

```text
          Same provider
                +
    Same identity requirements
                +
       Same No Identity SDK
                +
     Multiple agent protocols
                +
     Multiple wallet profiles
                =
    One consistent integration
```

## One flight, three ways to book it

Suppose Pacific Air needs a passenger's document number to issue a ticket. A simple confirmation that the passenger holds a valid document won't do.

**The agent fills in the form.** A developer turns the airline's existing booking API into an agent tool. The API requires a document number, so the tool takes one too. Even if a vault keeps the number out of the conversation, the assistant's backend may still handle it.

**The traveler fills in the form.** The airline gives the agent a link. The traveler opens it and types their details into the airline's website. With a carefully designed response, that alone can keep the number out of the agent. No new protocol is necessary. For some services, this is enough.

**The traveler shares a digital credential.** The airline asks the traveler's wallet for specific fields. With the traveler's consent, the wallet presents them directly to the airline. The airline can verify who issued the credential and check that the presentation belongs to this request. The traveler doesn't have to transcribe a document, and the agent doesn't have to handle it.

The third approach is what we want to make as straightforward for a provider as the second.

## Where No Identity fits

The airline already has a catalog, a checkout and a reservation system. It should be able to keep them. The SDK belongs on the provider's side of the transaction, where it can handle the identity step without sending a copy of every passenger's details to a new intermediary.

```text
     Agent A       Agent B       Agent C
        |             |             |
        +-------------+-------------+
                      |
         Checkout requests and status
                      |
   +------------------+------------------+
   |             Pacific Air             |
   |                                     |
   |      Checkout and reservations      |
   |          |                ^         |
   |  Required fields   Verified values  |
   |          v                |         |
   |          No Identity SDK            |
   +------------------+------------------+
                      |
        Wallet request and presentation
                      |
        +-------------+-------------+
        |             |             |
     Wallet A      Wallet B      Wallet C
```

The agent passes the traveler a link. The traveler opens the provider's page. The wallet answers the provider's request, not the agent's. When the agent checks back, the provider can tell it which steps remain without returning the passenger record.

Two decisions must stay separate: **what the agent may do** and **what the wallet may share**. Agreeing to share your ID doesn't mean agreeing to buy a ticket. Approving a fare doesn't give the agent access to your ID.

## What a provider should be able to write

An airline engineer should be able to describe what a flight requires and where the verified details belong. Here's a sketch of the developer experience we're aiming for, **not an API available today**:

```typescript
const handoff = await identity.request({
  checkoutId: checkout.id,
  purpose: "Passenger identification",
  requiredFields: [
    "person.given_name",
    "person.family_name",
    "person.birth_date",
    "document.passport_number"
  ]
});
```

The checkout gives the traveler a way to open `handoff.url`. Only the provider's reservation system needs the verified values:

```typescript
identity.onVerified(async ({ checkoutId, passenger }) => {
  await reservations.attachPassenger(checkoutId, passenger);
});
```

The provider decides which credentials and issuers it accepts, how long it keeps the information and who can access it. If a wallet can't satisfy a request, the traveler should have another way to complete that step with the provider, without pasting a document into chat.

## What should change when a new wallet arrives?

One credential might call a field `given_name`, another `given_name_unicode`. A birth date might be a single value or nested inside another object. Two credentials can both use `document_number` even though a driving licence number must never be mistaken for a passport number.

The airline shouldn't need a different passenger database for each representation. And if a wallet changes how it represents a birth date, a hundred airlines, hotels and rental companies shouldn't have to diagnose the same problem independently. A shared adapter can handle the difference, with tests that every provider can run.

The same principle applies on the agent side. Several assistants may speak the same checkout protocol. Several wallets may support the same presentation profile. We want to support those interfaces rather than build a separate integration for every pairing.

| Interface | How it could fit |
| --- | --- |
| [Universal Commerce Protocol](https://ucp.dev/) | Use the checkout's `requires_escalation` and `continue_url` to send the traveler to the provider, then refresh the checkout. |
| [Personal Agent Protocol (Poppy)](https://personalagentprotocol.org/docs/1.0/extensions/ucp) | Keep the identity step connected to the user's task without confusing the agent's user ID with a passenger's identity. |
| [x401](https://x401.proof.com/spec/0.2.0/) | Express credential requirements where proof is needed. Relaying an encrypted result through the agent differs from a direct wallet-to-provider presentation. |
| Digital Credentials API, ISO mdoc and OpenID4VP | Let the provider request and verify supported digital credentials through the traveler's browser and wallet. |

These are different layers, not a list of certified integrations. An assistant that already understands a provider's checkout shouldn't need to implement `no-identity/0.2` just to hand a step to the traveler.

## The receipt matters too

Imagine the wallet sends a passport number directly to Pacific Air. A minute later, the assistant asks for the booking confirmation and the airline returns the full passenger record. The handoff worked, but the number still reached the agent.

That's why we want providers to be able to test both sides of an integration: **did the provider get exactly what it needed, and what did the agent get back?** That question applies to errors, retries, receipts and later order lookups. Hiding a field after the agent receives it is too late.

This isn't anonymity. An itinerary or a booking locator can itself be personal information. The narrower goal is to let an agent finish a task without handling the underlying identity document values.

## Where we are today

No Identity SDK is an early preview. Use synthetic identities only. Do not make real bookings.

- The [scripted booking demo](https://linhoangce.github.io/no-identity-sdk/demo/index.html) uses a simulated wallet and a synthetic driving licence number. The provider receives the requested values. The agent gets a booking locator. The tests check the agent-facing responses in this flow, not an airline's other APIs.
- In a [separate Android emulator test](https://linhoangce.github.io/no-identity-sdk/emulator-testing.html), the Multipaz Test App shared a synthetic name and date of birth through Chrome using ISO 18013-7 Annex C. That test did not share the licence number shown in the video.
- [Tests with the Multipaz library](https://linhoangce.github.io/no-identity-sdk/wallet-testing.html#multipaz-library-without-a-device) exercise Annex C and signed OpenID4VP without a browser or device. Apple Wallet, Google Wallet and production passport acceptance remain unverified.

The next test is to keep the airline, flight, required fields and reservation code the same. Change the agent interface. Then change the wallet profile. Check that the airline receives the right values and that none return to the agent.

**When a traveler switches between supported assistants or wallets, what should Pacific Air have to change in its booking system? Nothing.**
