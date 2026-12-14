# Testing with a real wallet

Nothing in this repository has been verified against a real wallet. The request builders and verifiers follow the published standards and pass against a synthetic wallet written for the tests, which proves they agree with each other. It does not prove that Apple Wallet, Google Wallet or any browser accepts the requests or returns responses the verifier accepts. Finding out is the most useful contribution you can make.

**Use test identities only.** Never post real names, birth dates, document numbers, wallet responses, share links or private keys in an issue or pull request.

## What is untested

| Profile | Protocol identifier | Untested |
| --- | --- | --- |
| ISO 18013-7 Annex C | `org-iso-mdoc` | Whether Safari and Apple Wallet accept the request, and whether the verifier accepts the response. |
| Signed OpenID4VP | `openid4vp-v1-signed` | Whether Google Wallet accepts the request in its sandbox or in production, and whether the verifier accepts the response. The session transcript encoding in `packages/mdoc-verifier/src/index.ts` is one known open point. |
| Share page | both | Behavior of `navigator.credentials.get` in real browsers, on the same device and across devices. |

The field mappings in `packages/protocol/src/registry.ts` were written from vendor documentation and are also unconfirmed against real credentials.

## Run the provider where a wallet can reach it

1. Set up the checkout as in [Run locally](getting-started.md#run-locally), then run `pnpm demo:init`.
2. Give the provider a public HTTPS origin. Browsers only offer the Digital Credentials API to secure origins, and a phone cannot reach `http://localhost` on your computer. Any tunnel or reverse proxy that forwards an HTTPS hostname to a local port works. The origin must be the bare `https://hostname` with no path.
3. Start the provider with that origin and the profile you want to test. File paths are relative to the directory you run the command from:

   ```sh
   pnpm demo:provider --origin https://your-tunnel.example --port 8787 --profile openid4vp --reader-key signer-key.pem --reader-chain signer-chain.pem --trust-anchor com.google.wallet.idcard.1=issuer-root.pem --doc-type com.google.wallet.idcard.1
   ```

4. In another terminal, run `pnpm demo:agent --origin https://your-tunnel.example`, approve the offer and open the share URL it prints in the browser you are testing. You have five minutes from approval to finish the wallet step.
5. Press **Verify with digital ID** and follow the wallet prompt. The agent prints a booking locator if the provider accepted the response.

Instead of the separate provider and agent commands, `pnpm demo:web` accepts the same provider flags and runs both behind one page. Open the `Playground:` link it prints: the share link in the phone opens the provider's real page in a new tab, and the routing view shows each request. See [The web demo](demo.md).

The provider runs in the SDK's test environment with in-memory state and makes no real booking. By default it prints which fields arrived and how long each value was, not the values. `--show-values` prints them; use it with test identities only.

## Provider options

| Flag | SDK option it sets |
| --- | --- |
| `--profile annex-c` | `createAnnexCAdapter({ readerAuthSigner })` |
| `--profile openid4vp` | `createOpenId4VpAdapter({ signer, trustMode, rpMetadata })` |
| `--reader-key`, `--reader-chain` | The request signer: a PKCS#8 PEM P-256 private key and its PEM certificates, leaf first. Passed through `webCryptoReaderAuthSigner`. |
| `--trust-anchor <docType>=<file>` | `trustAnchors`: issuer certificates the verifier trusts for that document type. Repeatable. |
| `--trust-mode` | `trustMode` of the OpenID4VP adapter: `google-sandbox` (default) or `google-direct-rp`. |
| `--rp-metadata <file>` | `rpMetadata` of the OpenID4VP adapter, sent as `gw_rp_metadata_bytes`. |
| `--doc-type`, `--field` | The offer's `accepted_doc_types` and `required_fields`. Every field must be mapped for every document type in the field registry. |

Document types in the default registry are `org.iso.18013.5.1.mDL`, `org.iso.23220.photoid.1` and `com.google.wallet.idcard.1`.

## What each wallet needs from you

These prerequisites come from the vendors' own pages, which were reachable when this guide was written. This project has not been through either process, so treat the summaries as pointers and the linked pages as the authority.

**Google Wallet**

- Google documents a sandbox that needs no approval to start: allowlisting for a test Google Account, a test Android device in sandbox mode, shared sandbox signing keys and a sandbox issuer certificate. See [Choose your path](https://developers.google.com/wallet/identity/verify/choose-your-path) and [Set up the sandbox](https://developers.google.com/wallet/identity/verify/sandbox).
- Request and response formats are described in [Integrate as a Relying Party](https://developers.google.com/wallet/identity/verify/accepting-ids-from-wallet-online).
- Unconfirmed: whether the sandbox keys Google provides can be used as `--reader-key` and `--reader-chain` without conversion, and which `--doc-type` a sandbox test ID presents.

**Apple Wallet**

- Apple describes verification on the web through the Digital Credentials API with the ISO 18013-7 Annex C profile in the WWDC25 session [Verify identity documents on the web](https://developer.apple.com/videos/play/wwdc2025/232/). General information is on [Get started with the Verify with Wallet API](https://developer.apple.com/wallet/get-started-with-verify-with-wallet/).
- Unconfirmed: what registration and reader certificate Apple requires before Safari will pass a request to Wallet, and whether any test credential is available.

**Browsers**

- Chrome announced the Digital Credentials API as enabled by default from Chrome 141, including cross-device presentation on desktop: [Digital Credentials API shipped](https://developer.chrome.com/blog/digital-credentials-api-shipped).
- The API is specified in the W3C working draft [Digital Credentials](https://www.w3.org/TR/digital-credentials/).

## What to report

Open an issue with the wallet test report template. Include:

- Wallet and version, device and operating system version, browser and version.
- The profile and the exact `pnpm demo:provider` flags, with file names only.
- How far it got: page loaded, wallet prompt shown, consent given, provider accepted, booking completed.
- What the share page displayed, and the `[provider]` log lines. A rejected wallet response logs `request_rejected invalid_response`.
- Any browser console error.
- If you changed code to get further, the diff or a pull request.

A report that says where it failed is as useful as one that says it worked.
