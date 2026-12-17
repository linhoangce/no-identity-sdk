---
aside: false
---

# The web demo

The web demo shows one booking from the traveler's side and from the network's side at once. On the left is a phone: a chat with a personal agent, the provider's page in an in-app browser, and a wallet consent sheet. On the right is every request between the traveler, the agent, the provider and the wallet, in the order it happened.

<div class="demo-frame"><iframe src="demo/index.html" title="The No Identity web demo" loading="lazy"></iframe></div>

<p class="demo-links"><a href="demo/index.html" target="_blank" rel="noopener">Open full screen</a> · <a href="getting-started.html#try-the-demo">Run it locally</a></p>

Tap the suggestion in the phone to start. The [landing page](/#demo) plays the same recording by itself, step by step, in a loop.

## What is real and what is simulated

| Part | In the demo |
| --- | --- |
| Booking provider | The SDK's provider service (`createBookingService`) with a fictional Pacific Air flight from Los Angeles to San Francisco. The offer requests a driving licence number, given name, family name and date of birth. |
| Personal agent | The SDK's agent client (`AgentClient`). Its chat wording is scripted; there is no language model. Every request it makes is signed, and every response it receives is shown. |
| Offer, booking intent, request proofs | Signed and verified by the SDK. |
| Wallet request | Built and signed by the SDK's Annex C adapter (`org-iso-mdoc`), with a synthetic reader certificate named after the provider. |
| Wallet | A synthetic wallet answers with a fictional credential. The Apple Wallet-style consent sheet is a simulation. The [Multipaz Test App run on an Android emulator](emulator-testing.md) was a separate test. |
| Encryption and verification | The wallet's response is encrypted to the provider and verified by the SDK. |

## Reading the routing view

- Blue rows carry requests and status, never identity values.
- Green rows carry identity: the wallet's encrypted response to the provider, and the reservation the provider records. None of them touches the agent's lane.
- Select a row to see its method, path, status and the body the receiving party saw.
- Repeated status checks from the agent are merged into one row with a counter.
- The check at the top scans everything the agent received and wrote for the synthetic wallet's values. It should always read 0.

## Why the traveler opens the provider's page

After the traveler approves, the agent shows a "Share ID" link. The link opens the provider's own page, and the traveler taps "Verify with digital ID" there before the wallet appears. There are two reasons for this extra step:

1. **The wallet request must come from the provider's own website.** The browser tells the wallet which site is asking, the wallet shows it, and the response is encrypted so only that site can read it. If the agent's app asked the wallet itself, the agent would be the requester and would receive the response.
2. **Browsers open the wallet only right after a tap on that page.** The W3C Digital Credentials API requires transient user activation, and Chrome and Safari enforce it. A tap in the agent's app does not count for the provider's page, so the page needs its own tap. The standards group is discussing this extra tap in [w3c-fedid/digital-credentials#596](https://github.com/w3c-fedid/digital-credentials/issues/596).

A wallet cannot be reached by a provider directly. It has no network address, and it accepts requests only through the phone's operating system, from a website or app the traveler is using.

## Options

`pnpm demo:web` accepts the same options as `pnpm demo:provider`. With `--profile annex-c` or `--profile openid4vp` and your own certificates, the phone has no simulated wallet: the share link opens the provider's real page in a new tab, for testing with a real wallet as described in [Testing with a real wallet](wallet-testing.md). The routing view still shows the traffic.

The page's API answers only requests that carry the token in the link it prints, because a tunnel origin makes the page reachable from the internet. Run `pnpm demo:web --help` for all options.

## The recording on this site

`pnpm demo:record` runs the web demo with the synthetic wallet three times (a booking, a declined offer and a cancelled wallet step) and writes everything the page saw after each step to `examples/demo/web/recording.json`. The provider runs for the reserved domain `pacific-air.example`. The site replays the recording with the same page; nothing in the replay is generated in the browser. On the landing page, `?autoplay` makes the page press each button itself and start again after the booking.

`pnpm demo:record --check` runs it again and fails if the agent's messages or the requests no longer match the committed recording. The site's workflow runs this check, so a change to the demo needs a fresh recording in the same pull request.

The committed recording is for local previews. When the workflow deploys the site, on every push to `main` and once a week, it records a new run first, so the flight in the replay is always a few weeks ahead.
