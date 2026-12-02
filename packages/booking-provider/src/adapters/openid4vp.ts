import { buildOpenId4VpRequest, type RequestSigner } from "@no-identity/mdoc-request";
import { verifyOpenId4VpResponse, type OpenId4VpState } from "@no-identity/mdoc-verifier";
import type { PresentationAdapter } from "./types.ts";

export function createOpenId4VpAdapter(options: {
  signer: RequestSigner;
  trustMode: "google-sandbox" | "google-direct-rp";
  rpMetadata?: Uint8Array;
  trustAnchors?: Record<string, Uint8Array[]>;
}): PresentationAdapter {
  return {
    protocol: "openid4vp-v1-signed",
    ...(options.trustMode === "google-sandbox" ? {
      testOnly: true,
      pageNotice: ({ serviceName }: { serviceName: string }) => `Test mode: Google Wallet will show "TEST USE ONLY Sandbox RP", Google's shared test requester. It is not ${serviceName} and does not mean ${serviceName} is approved by Google.`,
    } : {}),
    async buildRequest({ offer, registry, origin, now }) {
      const { digital, ...state } = await buildOpenId4VpRequest({ offer, registry, origin, now, signer: options.signer, rpMetadata: options.rpMetadata });
      return { data: digital.data, state: { ...state, origin } };
    },
    async verify(data, state, ctx) {
      return verifyOpenId4VpResponse(data, {
        ...state as OpenId4VpState & { origin: string },
        trustAnchors: options.trustAnchors ?? ctx.trustAnchors,
        now: ctx.now,
      });
    },
  };
}
