# Testing on an Android emulator

The full booking flow has been verified end to end on an Android emulator: Chrome's Digital Credentials API, Google Play services' credential selector and the [Multipaz Test App](https://multipaz.org) presenting a test driving licence to the demo provider. The agent printed a booking locator.

This page is the reproduction recipe. Every step is included because several of them are non-obvious requirements of Android's Credential Manager rather than of this SDK. Use a recent Android SDK and, as always, **test identities only** — the Multipaz test documents are synthetic (`Erika's Driving License` from the fictional state of Utopia).

What was verified, on 2026-12-16:

| Piece | Version |
| --- | --- |
| Emulator | Android 16 (`android-36` `google_apis_playstore` x86_64), Pixel 7 profile, no root |
| Browser | Chrome 159.0.8154.58 |
| Wallet | Multipaz Test App `0.104.0-pre.13.94b28ae99`, 14 test documents in the Software Secure Area |
| Profile | ISO 18013-7 Annex C (`org-iso-mdoc`), mDL |
| Result | `Booking completed. Locator: 985E273465` |

This proves the SDK's request is accepted by a real Credential Manager implementation and a real wallet, and that the verifier accepts the response. It does not yet prove Apple Wallet, Google Wallet production credentials, the OpenID4VP profile or cross-device presentation — see [Testing with a real wallet](wallet-testing.md) for what remains open.

## 1. Install the Android SDK and create the emulator

You need a JDK (17+), the Android command line tools, platform tools, an emulator and a Play Store system image. The Play Store image is required: it carries Google Play services, which implements Credential Manager, and it ships Chrome.

```powershell
# %LOCALAPPDATA%\Android\Sdk — adjust to your SDK location
sdkmanager "platform-tools" "platforms;android-36" "emulator" `
  "system-images;android-36;google_apis_playstore;x86_64"

avdmanager create avd -n dcwallet `
  -k "system-images;android-36;google_apis_playstore;x86_64" -d pixel_7
```

Give the AVD at least 4–6 GB of RAM before booting. The default 2 GB makes the guest thrash so badly after Google sign-in that `system` and `System UI` show "isn't responding" dialogs and input stalls. Edit `~/.android/avd/dcwallet.avd/config.ini`:

```ini
hw.ramSize = 6G
```

```powershell
emulator -avd dcwallet
adb wait-for-device
```

## 2. Set a device PIN and sign in a Google account

Two emulator settings are mandatory, and both are easy to miss.

**A device lockscreen credential.** Multipaz's Software Secure Area test documents are created with `userAuthenticationRequired(true, {PASSCODE, BIOMETRIC})` in addition to the document passphrase. With no lockscreen PIN or biometric enrolled, presentment always fails with `User canceled authentication` — the error is about the device credential, not the document PIN. Set one over adb:

```powershell
adb shell locksettings set-pin 1234
```

**A signed-in Google account.** Credential Manager on Android only surfaces locally registered wallet providers when a Google account is on the device. Without one the credential selector shows nothing but the "use another device" QR-code fallback — even though the wallet registered its credentials correctly. Sign in via Settings → Passwords & accounts → Add account. Verify with `adb shell dumpsys account`.

## 3. Get a browser that supports the Digital Credentials API

The API is enabled by default from Chrome 141; the system image ships Chrome 133, which lacks it entirely — there is no flag to enable it, and production (non-userdebug) images ignore the `/data/local/tmp/chrome-command-line` file. Other Chromium builds on Android (for example Brave 159) do not expose the API either; it is Google-Chrome-only on Android for now.

The Play Store image has no Play Store sign-in until step 2 is done, so the practical upgrade path is [Aurora Store](https://auroraoss.com), which downloads real Play Store builds under an anonymous login:

1. Install an Aurora Store APK on the emulator (`adb install`), grant the install-unknown-apps permission it asks for, and choose **Anonymous** on its login screen.
2. Search for Google Chrome and press **Update**. The APK is ~300 MB; the system install prompt follows.
3. Confirm with `adb shell dumpsys package com.android.chrome | findstr versionName` — 141 or later is enough.

## 4. Install the Multipaz Test App and create test documents

Download the APK from [multipaz.org/testapp.html](https://multipaz.org/testapp.html) and `adb install` it. Open the app, tap through to the **Document Store** screen and choose **Create Test Documents in Software Secure Area**. It creates 14 test documents; the important one for this demo is `Erika's Driving License` (doc type `org.iso.18013.5.1.mDL`).

![Multipaz Document Store with 14 test documents](/emulator/multipaz-document-store.png)

On every cold start the app registers all documents with Credential Manager; watch for `CredMan registry succeeded` / `Credman database ... generated` in `adb logcat`.

The Software Secure Area documents are protected by the passphrase **`1111`** (a 4-digit PIN, hardcoded in the test app's provisioning code) plus the device credential from step 2.

## 5. Make `localhost` reachable from the emulator

Android's `adb reverse` dials `127.0.0.1` on the host, but the demo provider binds `localhost`, which resolves to IPv6 `::1` only — so a bare `adb reverse tcp:8787 tcp:8787` produces `ERR_EMPTY_RESPONSE` in the emulator's browser. Bridge the last hop with a tiny TCP relay on the host:

```js
// relay.js
const net = require("net");
net.createServer(s => {
  const t = net.connect(8787, "::1");
  s.pipe(t).pipe(s);
  s.on("error", () => t.destroy());
  t.on("error", () => s.destroy());
}).listen(8788, "127.0.0.1");
```

```powershell
node relay.js &
adb reverse tcp:8787 tcp:8788
```

The wallet still sees the origin `http://localhost:8787` end to end, which keeps the share page a secure context for the Digital Credentials API.

## 6. Run the demo

From the repository root, with the demo material from `pnpm demo:init` in place (it writes `.demo/multipaz-testapp-iaca.pem`, the Multipaz test issuer certificate):

```powershell
pnpm demo:provider --profile annex-c --reader-key .demo/reader-key.pem --reader-chain .demo/reader-chain.pem --trust-anchor org.iso.18013.5.1.mDL=.demo/multipaz-testapp-iaca.pem
pnpm demo:agent -- --yes   # or `pnpm agent --yes` from examples/demo
```

The agent prints a `Share URL:` and polls for completion for five minutes. Open it in the emulator's Chrome:

```powershell
adb shell am start -a android.intent.action.VIEW -d "<share-url>" -p com.android.chrome
```

## 7. What the flow looks like

The share page shows the offer and the fields the provider asked for. Press **Verify with digital ID**.

![The share page in Chrome on the emulator](/emulator/share-page.png)

Chrome asks whether the site may use your wallet — the Digital Credentials API's own consent prompt.

![Chrome's trust prompt for the Digital Credentials API](/emulator/chrome-trust-prompt.png)

Play services' credential selector appears with the matching wallet credential — this is the screen that stays empty (QR fallback only) without a Google account.

![Credential selector offering Erika's Driving License](/emulator/credential-selector.png)

The Multipaz app shows its own consent screen listing what will be shared.

![Multipaz wallet consent screen](/emulator/wallet-consent.png)

It then asks for the document PIN — `1111` for the Software Secure Area documents — and finally the device credential (`1234` here) through `BiometricPrompt`. That last screen is `FLAG_SECURE` and cannot be captured.

![Document PIN entry](/emulator/document-pin.png)

On success the share page says "Identity accepted. Return to your agent." and the agent completes the booking.

![Share page after a successful presentation](/emulator/identity-accepted.png)

```text
State: completed
Booking completed. Locator: 985E273465
```

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Selector shows only "use another device" QR | No Google account on the device | Sign in (step 2), then retry |
| Page says "Unable to accept identity"; logcat `User canceled authentication` | No lockscreen PIN/biometric enrolled | `adb shell locksettings set-pin 1234` |
| `ERR_EMPTY_RESPONSE` on the share page | `adb reverse` dials IPv4 but the provider listens on `::1` | The relay in step 5 |
| `share_unavailable` / stale link | Share links are single-use and expire | Mint a fresh one with `demo:agent` |
| "isn't responding" ANR dialogs, stalled input | Guest thrashing on 2 GB RAM | `hw.ramSize = 6G` in `config.ini`, cold boot |
| Verify button does nothing / "not available in this browser" | Chrome older than 141, or a non-Google Chromium build | Update Chrome (step 3) |
| Nothing in logcat about CredMan registration | The app only registers on cold start | `am force-stop org.multipaz.testapp`, relaunch |

For driving the UI without a mouse: `adb shell input tap X Y` sometimes misses in Compose and WebView screens. `adb shell uiautomator dump /sdcard/ui.xml` prints exact element bounds, and PIN fields accept `adb shell input text 1111` directly once focused.
