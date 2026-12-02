// Key material helpers. Offers, booking intents and agent proofs are signed with
// ES256 (P-256). Key ids are RFC 7638 thumbprints. Nothing here is custom
// cryptography: jose does the work.

import { createHash, randomBytes } from "node:crypto";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type CryptoKey, type JWK } from "jose";

export const SIG_ALG = "ES256";

export interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

export async function thumbprint(jwk: JWK): Promise<string> {
  return calculateJwkThumbprint(jwk, "sha256");
}

export async function generateSigningKey(): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair(SIG_ALG, { extractable: true });
  const pub = await exportJWK(publicKey);
  const kid = await thumbprint(pub);
  return { kid, privateKey: privateKey as CryptoKey, publicJwk: { ...pub, kid, alg: SIG_ALG, use: "sig" } };
}

/** Private JWK as written to a party's own key directory. */
export async function exportPrivateJwk(key: SigningKey): Promise<JWK> {
  const priv = await exportJWK(key.privateKey);
  return { ...priv, kid: key.kid, alg: key.publicJwk.alg, use: key.publicJwk.use };
}

function publicOf(jwk: JWK): JWK {
  const { d: _d, ...pub } = jwk;
  return pub;
}

export async function importSigningKey(privateJwk: JWK): Promise<SigningKey> {
  if (privateJwk.alg !== SIG_ALG || !privateJwk.d) throw new Error("not an ES256 private JWK");
  const pub = publicOf(privateJwk);
  const kid = await thumbprint(pub);
  return { kid, privateKey: (await importJWK(privateJwk, SIG_ALG)) as CryptoKey, publicJwk: { ...pub, kid, alg: SIG_ALG, use: "sig" } };
}

export function randomId(prefix: string, bytes = 16): string {
  return `${prefix}${randomBytes(bytes).toString("hex")}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256b64url(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("base64url");
}
