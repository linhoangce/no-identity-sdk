# @no-identity/mdoc-verifier

Decrypts and verifies ISO mdoc presentations returned through the browser Digital Credentials API: issuer signature and certificate chain, value digests, validity dates and device signature. It does not check issuer revocation. Used by `@no-identity/booking-provider`.

**Status: early preview, synthetic data only.** Not verified against Apple Wallet, Google Wallet or any other real wallet. Do not use it with real identities or real bookings.

This package is not published to npm yet. Use it from a clone of the [No Identity SDK](https://github.com/linhoangce/no-identity-sdk#readme) repository.

```ts
import { decryptDcApiResponse, verifyDeviceResponse, verifyOpenId4VpResponse } from "@no-identity/mdoc-verifier";
```

See [Protocol and wallet profile support](https://github.com/linhoangce/no-identity-sdk/blob/main/docs/protocol.md#presentation-profiles).

## License

Apache-2.0
