// Hardened compact JWS: one algorithm, keys only from a pinned set, exact typ,
// no key-location headers. A signature under a key that is not pinned is a
// signature by a stranger, not recipient verification.

import { SignJWT, decodeProtectedHeader, errors, importJWK, jwtVerify, type JWK, type JWTPayload } from "jose";
import type { Clock } from "./clock.ts";
import { SIG_ALG, type SigningKey } from "./keys.ts";

export interface SignOptions {
  typ: string;
  issuedAtSeconds: number;
  expiresAtSeconds: number;
  issuer?: string;
  audience?: string;
  jti?: string;
}

export async function signJws(payload: JWTPayload, key: SigningKey, opts: SignOptions): Promise<string> {
  const jwt = new SignJWT(payload)
    .setProtectedHeader({ alg: SIG_ALG, kid: key.kid, typ: opts.typ })
    .setIssuedAt(opts.issuedAtSeconds)
    .setExpirationTime(opts.expiresAtSeconds);
  if (opts.issuer) jwt.setIssuer(opts.issuer);
  if (opts.audience) jwt.setAudience(opts.audience);
  if (opts.jti) jwt.setJti(opts.jti);
  return jwt.sign(key.privateKey);
}

export type JwsFailure =
  | "malformed"
  | "alg_not_allowed"
  | "untrusted_key_location"
  | "unknown_kid"
  | "signature_invalid"
  | "typ_mismatch"
  | "expired"
  | "not_yet_valid"
  | "audience_mismatch"
  | "issuer_mismatch"
  | "claim_invalid";

export type JwsOutcome =
  | { ok: true; payload: JWTPayload; kid: string; key: JWK }
  | { ok: false; code: JwsFailure; message: string };

export interface VerifyOptions {
  typ: string;
  clock: Clock;
  /** Pinned public keys. The token's kid must name one of them. */
  pinned: readonly JWK[];
  audience?: string;
  issuer?: string;
  /** Reject tokens whose iat is older than this. */
  maxAgeSeconds?: number;
  clockToleranceSeconds?: number;
}

const FORBIDDEN_HEADERS = ["jwk", "jku", "x5u", "x5c", "x5t", "x5t#S256", "crit"] as const;

/** Header checks that run before signature verification. */
export function checkJwsHeader(token: string, typ: string, requireKid = true): { ok: true; header: Record<string, unknown> } | { ok: false; code: JwsFailure; message: string } {
  let header: Record<string, unknown>;
  try {
    header = decodeProtectedHeader(token) as Record<string, unknown>;
  } catch {
    return { ok: false, code: "malformed", message: "not a compact JWS" };
  }
  if (token.split(".").length !== 3) return { ok: false, code: "malformed", message: "not a compact JWS" };
  if (header.alg !== SIG_ALG) return { ok: false, code: "alg_not_allowed", message: "only ES256 is accepted" };
  for (const h of FORBIDDEN_HEADERS) {
    if (h in header) return { ok: false, code: "untrusted_key_location", message: `header ${h} is not accepted` };
  }
  if (header.typ !== typ) return { ok: false, code: "typ_mismatch", message: "unexpected typ" };
  if (requireKid && typeof header.kid !== "string") return { ok: false, code: "unknown_kid", message: "kid missing" };
  return { ok: true, header };
}

export async function verifyJws(token: string, opts: VerifyOptions): Promise<JwsOutcome> {
  const pre = checkJwsHeader(token, opts.typ);
  if (!pre.ok) return pre;
  const kid = pre.header.kid as string;
  const key = opts.pinned.find((k) => k.kid === kid && k.alg === SIG_ALG);
  if (!key) return { ok: false, code: "unknown_kid", message: "kid is not a pinned key" };
  try {
    const { payload } = await jwtVerify(token, await importJWK(key, SIG_ALG), {
      algorithms: [SIG_ALG],
      typ: opts.typ,
      currentDate: opts.clock.now(),
      audience: opts.audience,
      issuer: opts.issuer,
      maxTokenAge: opts.maxAgeSeconds,
      clockTolerance: opts.clockToleranceSeconds ?? 5,
    });
    return { ok: true, payload, kid, key };
  } catch (e) {
    return { ok: false, ...mapJoseError(e) };
  }
}

export function mapJoseError(e: unknown): { code: JwsFailure; message: string } {
  if (e instanceof errors.JWTExpired) return { code: "expired", message: "token expired" };
  if (e instanceof errors.JWSSignatureVerificationFailed) return { code: "signature_invalid", message: "signature invalid" };
  if (e instanceof errors.JWTClaimValidationFailed) {
    if (e.claim === "aud") return { code: "audience_mismatch", message: "audience mismatch" };
    if (e.claim === "iss") return { code: "issuer_mismatch", message: "issuer mismatch" };
    if (e.claim === "nbf" || /not yet/i.test(e.message)) return { code: "not_yet_valid", message: "not yet valid" };
    if (e.claim === "iat") return { code: "expired", message: "token too old" };
    return { code: "claim_invalid", message: `claim ${e.claim} invalid` };
  }
  if (e instanceof errors.JOSEError) return { code: "malformed", message: e.code };
  return { code: "malformed", message: "unverifiable token" };
}
