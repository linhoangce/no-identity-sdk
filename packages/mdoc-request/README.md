# @no-identity/mdoc-request

Builds mdoc presentation requests for the browser Digital Credentials API from a signed No Identity offer: ISO 18013-7 Annex C (`org-iso-mdoc`) and signed OpenID4VP (`openid4vp-v1-signed`). Used by `@no-identity/booking-provider`.

**Status: early preview, synthetic data only.** Not verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { buildAppleWalletRequest, buildOpenId4VpRequest, webCryptoReaderAuthSigner } from "@no-identity/mdoc-request";
```

See [Protocol and wallet profile support](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/protocol.md#presentation-profiles).

## License

Apache-2.0
