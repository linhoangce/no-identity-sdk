---
name: Wallet test report
about: Result of running the demo provider against a real wallet, whether it worked or not
labels: wallet-testing
---

Use test identities only. Do not paste real identity values, wallet responses, share links or private keys. See docs/wallet-testing.md.

## Setup

- Wallet and version:
- Device and operating system version:
- Browser and version:
- Same device or cross device:
- Profile (annex-c or openid4vp):
- `pnpm demo:provider` flags (file names only):
- Commit:

## How far it got

- [ ] Share page loaded
- [ ] Wallet prompt shown
- [ ] Consent given in the wallet
- [ ] Provider accepted the response
- [ ] Agent printed a booking locator

## What the share page displayed

## Provider log lines

Include every `request_rejected` line with the reason in brackets, for example `request_rejected invalid_response (verifier:untrusted_issuer)`.

```text

```

## Browser console errors

```text

```

## Code changes needed to get this far
