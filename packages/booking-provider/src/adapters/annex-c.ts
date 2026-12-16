import { webcrypto } from "node:crypto";
import { buildAppleWalletRequest, type AppleWalletRequest, type ReaderAuthSigner } from "@no-identity/mdoc-request";
import { decryptDcApiResponse, verifyDeviceResponse, MdocVerificationError } from "@no-identity/mdoc-verifier";
import type { PresentationAdapter } from "./types.ts";

const crypto = webcrypto as unknown as Crypto;
type AnnexCState = Pick<AppleWalletRequest, "sessionTranscript" | "requestedElements"> & { recipient: CryptoKeyPair };
const exactObject = (value: unknown, keys: string[]): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function createAnnexCAdapter({ readerAuthSigner }: { readerAuthSigner: ReaderAuthSigner }): PresentationAdapter {
  return {
    protocol: "org-iso-mdoc",
    async buildRequest({ offer, registry, origin, now }) {
      const recipient = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const request = await buildAppleWalletRequest({ offer, registry, origin, recipientPublicKey: new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey)), signer: readerAuthSigner, now });
      return { data: request.digital.data, state: { recipient, sessionTranscript: request.sessionTranscript, requestedElements: request.requestedElements } };
    },
    async verify(data, state, { offer, trustAnchors, now }) {
      const request = state as AnnexCState;
      if (!exactObject(data, ["response"]) || typeof data.response !== "string" || data.response.length > 200000 || !/^[A-Za-z0-9_-]+$/.test(data.response)) throw new MdocVerificationError("malformed");
      const plaintext = await decryptDcApiResponse(data.response, { recipientPrivateKey: request.recipient, sessionTranscript: request.sessionTranscript });
      let verified: Awaited<ReturnType<typeof verifyDeviceResponse>> | undefined;
      const failures: MdocVerificationError[] = [];
      for (const docType of offer.accepted_doc_types) {
        try {
          verified = await verifyDeviceResponse(plaintext, { sessionTranscript: request.sessionTranscript, expectedDocType: docType, trustAnchors: trustAnchors[docType] ?? [], requestedElements: request.requestedElements[docType], now });
          break;
        } catch (e) {
          // Issuer trust is checked before docType, so a different profile's anchors may fail first.
          if (!(e instanceof MdocVerificationError)) throw e;
          failures.push(e);
        }
      }
      if (!verified) throw new Error("invalid_response", { cause: failures });
      return verified;
    },
  };
}
