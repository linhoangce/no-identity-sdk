# no-identity/0.2 protocol

`no-identity/0.2` is the version label carried in every signed document and catalog response. The SDK uses signed ES256 offer and booking-intent JWSs. The service ID is the provider's HTTPS origin; a provider configured with `environment: "test"` may use `http://localhost` instead, for local runs. The offer hash binds exact terms, price, requested fields, document types and retention. The signed booking intent binds that hash, the service and an opaque passenger reference. A linked agent signature authenticates the agent's key; the service still needs an appropriate delegation policy.

| Route | Caller | Result |
| --- | --- | --- |
| `GET /no-identity/v1/offers` | Agent | Signed current offers and the registry fingerprint. |
| `POST /no-identity/v1/transactions` | Agent | Creates a transaction for an approved offer and returns a short-lived share URL. |
| `GET /no-identity/v1/transactions/:id` | Same agent | Public transaction status and, when appropriate, a share link, continuation or locator. The agent can [poll with a deadline](agent-quickstart.md#wait-for-completion). |
| `GET /no-identity/v1/share/:token` | Traveler's browser | Service share page; each new view supersedes the previous wallet request. |
| `POST /no-identity/v1/share/:token/response` | Service share page | Accepts the configured wallet protocol only for the current view and exact origin. |
| `POST /no-identity/v1/transactions/:id/complete` | Same agent | Completes with an unexpired authorization; returns a locator or a pending state. |

The three protected agent routes require an `agent-proof` bound to the request method, URL and body, and verified with replay tracking. A continuation is bound to the creating key and cannot authorize a different offer. Keep the same idempotency key when retrying completion; don't create another reservation on an uncertain outcome. Wallet consent alone does not book.

Status reports `expired` when the share or continuation window closes before completion starts. It reports `authorization_required` if authorization is no longer valid before wallet disclosure. Neither state includes a share URL or continuation; ask for fresh approval instead of retrying the old step.

The transaction status schema also allows the states `declined`, `cancelled` and `failed`. They are reserved: this provider implementation does not emit them.

See the [signed-document schemas](https://github.com/linhoangce/no-identity-sdk/tree/main/docs/schemas/documents) and [wire schemas](https://github.com/linhoangce/no-identity-sdk/tree/main/docs/schemas/wire). Some cross-message invariants (for example current offer hash, state and key binding) are enforced by code, not JSON Schema. The public agent contract carries identity field IDs and labels, not values.

## Presentation profiles

When the browser exposes [`DigitalCredential.userAgentAllowsProtocol()`](https://www.w3.org/TR/digital-credentials/#dom-digitalcredential-useragentallowsprotocol), the share page passes only allowed requests to `navigator.credentials.get`, in provider order. If none are allowed, the page shows "Not available in this browser." without opening the wallet. Browsers without this method receive all configured requests.

| Profile | SDK behavior | Verified here |
| --- | --- | --- |
| Annex C (`org-iso-mdoc`) | Builds the browser request, decrypts the HPKE response and verifies constrained mdoc presentations. | Synthetic request/verifier and two-provider tests. A driving licence and a photo ID from the Multipaz library's wallet code, [without a browser or device](wallet-testing.md#multipaz-library-without-a-device). Apple Wallet, Safari and Apple Business Connect are not certified. |
| Signed OpenID4VP (`openid4vp-v1-signed`, `dc_api.jwt`) | Builds a signed browser request and verifies encrypted mdoc responses. The Google sandbox adapter is marked test-only. | Synthetic request/verifier and two-provider tests. A driving licence and a photo ID from the Multipaz library's wallet code, [without a browser or device](wallet-testing.md#multipaz-library-without-a-device). No Google Wallet sandbox or production relying-party acceptance is claimed. |

The verifier is restricted to its supported algorithms and trust profile. It is not a general-purpose certificate validator and does not implement issuer revocation checking.
