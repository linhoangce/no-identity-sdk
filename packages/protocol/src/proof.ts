// Agent request proof (DPoP-style, simplified). The agent signs {htm, htu, bh,
// jti, iat, exp} with an ephemeral ES256 key carried in the jwk header. The
// verifier binds the request to the key's thumbprint, checks the body hash,
// enforces a short iat window and single use of jti (persisted), and, once a
// transaction is bound to a key, demands that exact kid.

import { SignJWT, decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { z } from "zod";
import type { Clock } from "./clock.ts";
import { SIG_ALG, randomToken, sha256b64url, thumbprint, type SigningKey } from "./keys.ts";
import { mapJoseError, type JwsFailure } from "./jws.ts";

const AGENT_PROOF_TYPE = "no-identity-agent-proof+jwt";
const epoch = z.number().int().nonnegative();
const AgentProofPayload = z.strictObject({
  htm: z.enum(["GET", "POST"]),
  htu: z.url({ protocol: /^https?$/ }),
  bh: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  jti: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  iat: epoch,
  exp: epoch,
});

export const AGENT_PROOF_HEADER = "agent-proof";
export const AGENT_PROOF_TTL_SECONDS = 120;

export interface JtiStore {
  seen(key: string): boolean;
  record(key: string, expiresAtSeconds: number): void;
}

export interface RequestDescriptor {
  method: "GET" | "POST";
  /** Absolute URL without query string, exactly as the verifier sees it. */
  url: string;
  body: string;
}

export async function createAgentProof(key: SigningKey, req: RequestDescriptor, clock: Clock): Promise<string> {
  const iat = clock.nowSeconds();
  const { kid: _kid, ...jwk } = key.publicJwk;
  return new SignJWT({ htm: req.method, htu: req.url, bh: sha256b64url(req.body) })
    .setProtectedHeader({ alg: SIG_ALG, typ: AGENT_PROOF_TYPE, jwk })
    .setIssuedAt(iat)
    .setExpirationTime(iat + AGENT_PROOF_TTL_SECONDS)
    .setJti(randomToken(16))
    .sign(key.privateKey);
}

export type ProofFailure = JwsFailure | "proof_missing" | "request_mismatch" | "replay" | "wrong_agent";
export type ProofOutcome = { ok: true; kid: string; jwk: JWK } | { ok: false; code: ProofFailure };

export async function verifyAgentProof(
  proof: string | undefined,
  req: RequestDescriptor,
  opts: { clock: Clock; jtis: JtiStore; expectedKid?: string },
): Promise<ProofOutcome> {
  if (!proof) return { ok: false, code: "proof_missing" };
  let header: Record<string, unknown>;
  try {
    header = decodeProtectedHeader(proof) as Record<string, unknown>;
  } catch {
    return { ok: false, code: "malformed" };
  }
  if (header.alg !== SIG_ALG) return { ok: false, code: "alg_not_allowed" };
  if (header.typ !== AGENT_PROOF_TYPE) return { ok: false, code: "typ_mismatch" };
  for (const h of ["jku", "x5u", "x5c", "x5t", "crit", "kid"]) if (h in header) return { ok: false, code: "untrusted_key_location" };
  const jwk = header.jwk as JWK | undefined;
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "EC" || jwk.crv !== "P-256" || "d" in jwk) return { ok: false, code: "malformed" };
  const kid = await thumbprint({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
  if (opts.expectedKid && kid !== opts.expectedKid) return { ok: false, code: "wrong_agent" };
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(proof, await importJWK({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, SIG_ALG), {
      algorithms: [SIG_ALG],
      typ: AGENT_PROOF_TYPE,
      currentDate: opts.clock.now(),
      maxTokenAge: AGENT_PROOF_TTL_SECONDS,
      clockTolerance: 5,
    }));
  } catch (e) {
    return { ok: false, code: mapJoseError(e).code };
  }
  const parsed = AgentProofPayload.safeParse(payload);
  if (!parsed.success) return { ok: false, code: "claim_invalid" };
  const p = parsed.data;
  // jti is burned as soon as the signature verifies, so a replay of a mismatched request is still a replay.
  const jtiKey = `${kid}:${p.jti}`;
  if (opts.jtis.seen(jtiKey)) return { ok: false, code: "replay" };
  opts.jtis.record(jtiKey, p.exp);
  if (p.htm !== req.method || p.htu !== req.url || p.bh !== sha256b64url(req.body)) return { ok: false, code: "request_mismatch" };
  return { ok: true, kid, jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, kid, alg: SIG_ALG, use: "sig" } };
}
