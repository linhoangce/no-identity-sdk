# Testing with a real wallet

One real-wallet run is on record: the [Multipaz Test App](https://multipaz.org) on an Android 16 emulator, over Chrome's Digital Credentials API and Play services' Credential Manager, answered the Annex C request and the provider completed a booking. [Testing on an Android emulator](emulator-testing.md) is the full reproduction recipe with screenshots.

Everything else is still unverified. The request builders and verifiers follow the published standards and pass against a synthetic wallet written for the tests, which proves they agree with each other. It does not prove that Apple Wallet, Google Wallet or any other browser or wallet accepts the requests or returns responses the verifier accepts. Finding out is the most useful contribution you can make.

A second check needs no device: [Multipaz library without a device](#multipaz-library-without-a-device) runs both profiles against the wallet code of the open-source Multipaz project. It involves no browser, phone or wallet app.

**Use test identities only.** Never post real names, birth dates, document numbers, wallet responses, share links or private keys in an issue or pull request.

## What is untested

| Profile | Protocol identifier | Status |
| --- | --- | --- |
| ISO 18013-7 Annex C | `org-iso-mdoc` | Verified with the Multipaz Test App's mDL on an Android emulator in Chrome. Still open: Safari and Apple Wallet. |
| Signed OpenID4VP | `openid4vp-v1-signed` | Whether Google Wallet accepts the request in its sandbox or in production, and whether the verifier accepts the response. The session transcript encoding in `packages/mdoc-verifier/src/index.ts` is one known open point. |
| Share page | both | Verified for Chrome on Android, same device. Still open: Safari, other browsers, cross-device presentation. |

The field mappings in `packages/protocol/src/registry.ts` were written from vendor documentation and are also unconfirmed against real credentials.

## Run the provider where a wallet can reach it

1. Set up the checkout as in [Run locally](getting-started.md#run-locally), then run `pnpm demo:init`.
2. Give the provider a public HTTPS origin. Browsers only offer the Digital Credentials API to secure origins, and a phone cannot reach `http://localhost` on your computer unless you forward a port over USB as in [Multipaz Test App on Android](#multipaz-test-app-on-android). Any tunnel or reverse proxy that forwards an HTTPS hostname to a local port works. The origin must be the bare `https://hostname` with no path.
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

## Multipaz library without a device

`pnpm demo:multipaz:e2e` runs the demo provider and agent against a small wallet in `interop/multipaz`. That wallet is built on the [Multipaz](https://github.com/openwallet-foundation/multipaz) library, version 0.102.0: the code the Multipaz apps use to check a Digital Credentials request and to answer it. It needs a JDK, version 21 or later, and no phone. The first run downloads Gradle and the Multipaz libraries. It is not one of the checks a change has to pass.

The wallet holds a driving licence and a photo ID with Multipaz's fictional sample data, issued the way the Test App issues its test documents: a P-384 test IACA, a P-256 document signer and a P-256 device key. It stands where the browser would: it reads the share page, hands the requests and the page's origin to Multipaz, and posts what Multipaz returns. There is no consent screen; consent is given silently.

Result of the run on 2026-12-15 (Multipaz 0.102.0, Node.js 24.11, Windows):

| Case | Annex C (`org-iso-mdoc`) | Signed OpenID4VP (`openid4vp-v1-signed`) |
| --- | --- | --- |
| Driving licence: given name, family name, date of birth | Booked | Booked |
| Driving licence: also nationality and licence number | Booked | Booked |
| Offer accepts a driving licence or a photo ID | Booked, with the driving licence | Booked, with the driving licence |
| Photo ID only | Booked | Booked |
| Wallet told the page has another origin | The wallet declines: reader authentication does not verify | Rejected: `verifier:device_signature_invalid` |
| Issuer the provider does not trust | Rejected: `verifier:untrusted_issuer` | Rejected: `verifier:untrusted_issuer` |

In every booked case the agent's output was checked for the disclosed values and held none.

What this shows:

- Multipaz accepts the SDK's requests. For Annex C it verifies the reader authentication signature over the session transcript it computes itself. For OpenID4VP it verifies the request object's signature and certificate chain.
- The SDK's verifier accepts Multipaz's responses: HPKE and JWE decryption, the issuer chain up to a P-384 IACA with a path length of zero, the device signature over both session transcripts, and the date and text values of the driving licence and the photo ID, including the photo ID's nested date of birth.
- Multipaz answers a signed OpenID4VP photo ID query that uses `claim_sets` with the first set it can satisfy. That was seen in an earlier run the same day, while the `_unicode` names were still requested over OpenID4VP; the default registry no longer sends `claim_sets`.
- A response made for another origin, or issued under another IACA, is refused.

What it does not show:

- Anything about a browser, `navigator.credentials.get`, Android's Credential Manager or the screens of a wallet app.
- Anything about Apple Wallet or Google Wallet. Multipaz follows the published specifications, as this SDK does, so agreement between the two says nothing about a vendor's own reading of them.
- Multipaz 0.102.0 does not check `expected_origins` or how `client_id` is bound to the certificate. Its release notes say 0.103.0 does; the wallet here stays on 0.102.0 until 0.103.0 has been published for seven days.

**The photo ID's element names.** The sources disagree. In `org.iso.23220.1`:

| Source | Given and family name | Date of birth |
| --- | --- | --- |
| Apple, [Verifying a mobile document from a passport](https://developer.apple.com/documentation/identitydocumentservices/verifying-a-mobile-document-from-a-passport) | `given_name_unicode`, `family_name_unicode` | `birth_date`, an object that holds the date |
| Google, [ID pass with the photo ID document type](https://developers.google.com/wallet/identity/verify/supported-credential-attributes) | `given_name`, `family_name` | `birth_date`, shape not documented |
| Multipaz 0.102.0 | `given_name`, `family_name` | `birth_date`, an object that holds the date |

Apple's [`PKIdentityPhotoIDDescriptor`](https://developer.apple.com/documentation/passkit/pkidentityphotoiddescriptor) page names the date of birth `birth_date_unicode`, which its response documentation does not; the registry does not request it. Apple and Google also document `_latin1` names, which the registry leaves out so that a wallet holding every variant discloses fewer of them.

Since registry version 3 the photo ID lists, most preferred first, `given_name_unicode` then `given_name`, `family_name_unicode` then `family_name`, and `birth_date` read as a date then `birth_date` read through its inner `birth_date`. The provider takes the first one that is disclosed, readable and in the field's format. An approximate-date mask next to the nested date is ignored.

The `_unicode` names are marked for Annex C only, because each profile reaches different wallets:

- **Annex C** asks for both names of each field. Apple Wallet is reached on the web only through this profile. ISO/IEC 18013-5 (8.3.2.1.2.1) says a wallet "shall ignore all unknown data elements" in a request and may report a requested element it does not return as "data not returned". Apple's [`PKIdentityPhotoIDDescriptor`](https://developer.apple.com/documentation/passkit/pkidentityphotoiddescriptor) page says "the response contains the corresponding elements present in the user's identity document". Multipaz behaves that way. A wallet that holds both names of a field discloses both, and the provider keeps one.
- **Signed OpenID4VP** asks for the plain names only, so the photo ID query has one claim per field and no DCQL `claim_sets`. That matters because OpenID4VP 1.0 (6.4.1) has a wallet decline a credential unless it holds every listed claim, and not every wallet reads `claim_sets`. Google's pages do not mention it, and MATTR documents that its Android SDK ignores it. Google's photo ID pass and Multipaz use the plain names. A registry that lists alternatives for OpenID4VP still gets `claim_sets`.

Not confirmed: which names and date shape a real photo ID carries; whether the certificate Apple Business Connect issues, or Safari, limits which elements a website may request, so that a request listing `given_name` beside `given_name_unicode` is refused; and how Google Wallet handles `claim_sets` from a registry that uses them. Requests for a driving licence or a Google ID pass are unchanged.

To run one step at a time:

```sh
pnpm demo:multipaz init        # builds the wallet and writes its test IACA to .demo/
pnpm demo:provider --profile annex-c --reader-key .demo/reader-key.pem --reader-chain .demo/reader-chain.pem --trust-anchor org.iso.18013.5.1.mDL=.demo/multipaz-harness-iaca.pem
pnpm demo:agent                # in a second terminal; prints a share URL
pnpm demo:multipaz <share-url> # in a third terminal
```

For OpenID4VP, start the provider with `--profile openid4vp --trust-mode google-direct-rp` instead of `--profile annex-c`.

## Multipaz Test App on Android

The [Multipaz](https://github.com/openwallet-foundation/multipaz) Test App is an open-source wallet that holds fictional test documents. Its source shows a warning for a requester it does not know instead of refusing it, so it should need no relying-party registration. This section is the setup for running the demo provider against it on an Android phone connected by USB. The run on record used an emulator instead; see [Testing on an Android emulator](emulator-testing.md). A pass with Multipaz is not a pass with Apple Wallet or Google Wallet.

One-time setup:

1. Phone: Android with Chrome 141 or later. Enable Developer options and USB debugging.
2. Computer: install [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) and check that `adb devices` lists the phone as `device`.
3. Phone: open `https://apps.multipaz.org/` in Chrome and install the Multipaz Test App.
4. In the Test App, open **Document Store** and create the test documents. Leave the document-signing and device key curves at P-256; the verifier accepts no other curve for those keys.
5. Check the phone without this SDK: open `https://verifier.multipaz.org/` in Chrome on the phone and request an mDL. If that fails, the problem is the phone, Chrome or the app, not this repository.

For each run, from the repository root:

```sh
pnpm build
pnpm demo:init
adb reverse tcp:8787 tcp:8787
```

`pnpm demo:init` writes `.demo/multipaz-testapp-iaca.pem` on every run, including when the other demo material already exists. It is the public test certificate that issues the Test App's test documents, entry `OWF Multipaz TestApp Issuer` of [`default_trusted_issuers.json`](https://github.com/openwallet-foundation/multipaz/blob/main/multipaz-tools/server/src/main/resources/default_trusted_issuers.json) in the Multipaz repository. The SHA-256 fingerprint of its DER encoding is `3a7c05a9a461057c6d9227b507d3edf4048561650d96b1063d33b09aced2d83d`, and the command prints it.

`adb reverse` makes `http://localhost:8787` on the phone reach port 8787 on the computer, so this setup needs no tunnel and no HTTPS origin: the demo provider accepts `http://localhost` as its origin. Before the first wallet attempt, open `http://localhost:8787/no-identity/v1/offers` in Chrome on the phone to confirm that it reaches the provider. If it does not, forward the port from Chrome DevTools instead (`chrome://inspect` on the computer, port `8787` to `localhost:8787`), or use a tunnel as in the section above.

Start the provider in one terminal:

```sh
pnpm demo:provider --profile annex-c --reader-key .demo/reader-key.pem --reader-chain .demo/reader-chain.pem --trust-anchor org.iso.18013.5.1.mDL=.demo/multipaz-testapp-iaca.pem
```

In another terminal, run the agent, approve the offer and send the share URL it prints to the phone:

```sh
pnpm demo:agent
adb shell am start -a android.intent.action.VIEW -d "<share-url>"
```

On the phone, press **Verify with digital ID**, choose the Multipaz document and consent. The reader certificate from `pnpm demo:init` is synthetic and not in the Test App's list of trusted verifiers, so expect the wallet to describe the requester as unknown.

Variations of the provider command. All keep `--reader-key` and `--reader-chain` as above, and "anchor" is `.demo/multipaz-testapp-iaca.pem`:

| Case | Flags | What to look for |
| --- | --- | --- |
| Annex C, mDL | `--profile annex-c --trust-anchor org.iso.18013.5.1.mDL=<anchor>` | The agent prints a booking locator. |
| OpenID4VP, mDL | `--profile openid4vp --trust-mode google-direct-rp --trust-anchor org.iso.18013.5.1.mDL=<anchor>` | The agent prints a booking locator. `google-direct-rp` only leaves out the Google sandbox notice on the share page. |
| Wrong trust anchor | Annex C with `--trust-anchor org.iso.18013.5.1.mDL=.demo/issuer-ca.pem` | The provider logs `request_rejected invalid_response (verifier:untrusted_issuer)` and nothing is booked. |
| Declined | Annex C, cancel in the wallet | The page shows "Unable to accept identity.", the agent keeps waiting and nothing is recorded. |
| Photo ID | Either profile with `--doc-type org.iso.23220.photoid.1 --trust-anchor org.iso.23220.photoid.1=<anchor>` | Which of the registry's alternative element names for that document type the test document returns. |
| More fields | Add `--field` for each default field and for `person.nationality` or `document.driving_licence_number` | A `value_format:<field id>` rejection means the registry's format does not fit the wallet's value. |
| Whole flow | `pnpm demo:web` with the Annex C flags, then open the `Playground:` link on the phone | The share link opens the provider's page in a new tab and the booking completes. |

For each case, note whether the wallet picker appeared, what the wallet named as the requester, whether you consented, the `[provider]` log lines and what the agent printed. Multipaz test documents hold fictional sample data, and `--show-values` is not needed.

## Why a wallet response was rejected

The share page and the HTTP response never say why a wallet response was refused: the answer is always `{ "error": "invalid_response" }`. The reason is in the provider's log event, as `reason`, and the demo provider prints it in brackets:

```text
[provider] request_rejected invalid_response (verifier:untrusted_issuer)
```

A reason is one of the fixed words below, a verifier error code or a registry field id. It never contains an identity value or an error message.

| Reason | Meaning |
| --- | --- |
| `origin_mismatch` | The request's `Origin` header is not the provider's origin. |
| `share_unavailable` | The share link is unknown, expired or already used, or the offer or the agent's authorization behind it is no longer valid. |
| `no_pending_request` | The share page was not opened before the response arrived, so there is no wallet request to answer. |
| `malformed_body` | The body is not JSON of the form `{ "protocol", "data" }`. |
| `protocol_not_offered` | The response names a protocol the share page did not offer. |
| `verifier:<code>` | The verifier refused the response; the codes are in the next table. With Annex C and several accepted document types there is one code per type, in the offer's order, joined with `+`. |
| `adapter_error` | Verification failed with an error that is not a verifier error code. |
| `missing_element:<field id>` | The verified document discloses none of the elements the registry lists for that field. |
| `value_type:<field id>` | At least one of the field's elements was disclosed, but none holds a value the provider can read as text at the registry's path. |
| `value_format:<field id>` | At least one of the field's elements was read, but none matches the field's format in the registry. |
| `superseded` | The share page was opened again while this response was being verified. |

| Verifier code | First thing to check |
| --- | --- |
| `decrypt_failed` | The response does not decrypt: it answers an earlier view of the share page, or the HPKE or JWE parameters differ (`kid`, compression, the origin the browser reported). |
| `malformed` | The shape of the response envelope or of the `DeviceResponse`: its status, or a document count other than one. For OpenID4VP also a `vp_token` that is not one presentation of the requested credential, or a required field with none of its alternative elements present. |
| `unsupported_alg` | A signature, key or digest algorithm other than ES256 with P-256 and SHA-256, or a JWE other than `ECDH-ES` with `A128GCM`. |
| `untrusted_issuer` | The issuer's certificate chain does not end at a `--trust-anchor` for that document type. |
| `issuer_signature_invalid`, `digest_mismatch` | The issuer-signed data does not verify. |
| `expired`, `not_yet_valid` | The validity of the document or of its signer certificate against the provider's clock. A phone clock ahead of the computer gives `not_yet_valid`. |
| `doctype_mismatch` | The document is of a type other than the one the request asked for. |
| `device_signature_invalid` | The session transcript differs: the origin the browser reported, the nonce or, for OpenID4VP, the key thumbprint in the handover. A device MAC instead of a device signature gives the same code. |
| `unrequested_element` | The response discloses an element the request did not ask for. |

## What each wallet needs from you

These prerequisites come from the vendors' own pages, which were reachable when this guide was written. Treat the summaries as pointers and the linked pages as the authority.

**Multipaz Test App** (verified — see [Testing on an Android emulator](emulator-testing.md))

- Install the APK from [apps.multipaz.org](https://apps.multipaz.org/), then create test documents in the Software Secure Area. The documents need the document PIN `1111` plus a device lockscreen PIN or biometric at presentation time.
- A Google account must be signed into the device or Credential Manager surfaces no local providers.
- Run the provider with the Multipaz test issuer as the trust anchor for the mDL doc type (`.demo/multipaz-testapp-iaca.pem`, written by `pnpm demo:init`) and the Annex C profile. The emulator page has the full command.

**Google Wallet**

- **Do not use your personal phone.** Google warns that switching a device to the sandbox deletes its existing production Wallet data.
- Google documents a sandbox that needs no relying-party registration: automated allowlisting for a test Google Account, a test Android device in sandbox mode, shared sandbox signing keys and a sandbox issuer certificate. See [Choose your path](https://developers.google.com/wallet/identity/verify/choose-your-path) and [Set up the sandbox](https://developers.google.com/wallet/identity/verify/sandbox).
- [Creating a test ID](https://developers.google.com/wallet/identity/verify/create-test-id) takes two Android devices with NFC: one runs Google's passport simulator, the other holds the test ID and must not be rooted or a debug device.
- The test ID is an ID pass. Request `--doc-type com.google.wallet.idcard.1` or `org.iso.23220.photoid.1`; a request for a driving licence alone does not match it.
- Request and response formats are described in [Integrate as a Relying Party](https://developers.google.com/wallet/identity/verify/accepting-ids-from-wallet-online).
- The sandbox private key and certificate on Google's page work as `--reader-key` and `--reader-chain` once saved as PEM files, and the Utopia root certificate as `--trust-anchor`. `--rp-metadata` takes the decoded bytes of the relying-party metadata, not the Base64url text. The demo provider was checked to start and build a signed request with them; no Google Wallet has answered one yet.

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
- What the share page displayed, and the `[provider]` log lines. A rejected wallet response logs `request_rejected invalid_response` followed by the reason in brackets, for example `(verifier:untrusted_issuer)`. See [Why a wallet response was rejected](#why-a-wallet-response-was-rejected).
- Any browser console error.
- If you changed code to get further, the diff or a pull request.

A report that says where it failed is as useful as one that says it worked.
