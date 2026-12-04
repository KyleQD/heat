/** Trusted host assertions are a fixed HMAC envelope, not browser credentials. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const identifier = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9:._@-]*$/);
const uuid = z.string().uuid();
const issuerSchema = z.object({
  issuer: z.string().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/),
  secret: z.string().min(32).max(256),
  workspaceIds: z.array(uuid).min(1).max(500),
}).strict();
export type IdentityIssuer = z.infer<typeof issuerSchema>;
export const assertionClaimsSchema = z.object({
  iss: z.string().min(1).max(64), sub: identifier,
  aud: z.literal("heat-identity"),
  purpose: z.enum(["session", "authorize", "revoke"]),
  workspaceId: uuid,
  iat: z.number().int().nonnegative(), exp: z.number().int().nonnegative(), jti: uuid,
  clientId: z.literal("heat-ios").optional(),
  redirectUri: z.literal("heat://connect").optional(),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
}).strict();
export type IdentityClaims = z.infer<typeof assertionClaimsSchema>;

export function identityError(code: string, message: string, statusCode = 401) {
  return Object.assign(new Error(message), { code, statusCode, recoveryAction: "reconnect" });
}

export function readIdentityIssuers(raw?: string): IdentityIssuer[] {
  if (!raw) return [];
  try {
    const result = z.array(issuerSchema).min(1).max(20).parse(JSON.parse(raw));
    if (new Set(result.map((entry) => entry.issuer)).size !== result.length) throw new Error();
    return result;
  } catch {
    // Never echo the input or Zod's rejected values; they contain credentials.
    throw new Error("SAFE_CONFIG_ERROR HEAT_IDENTITY_ISSUERS: invalid trusted issuer configuration");
  }
}

export function verifyIdentityAssertion(
  assertion: string, issuers: readonly IdentityIssuer[],
  purpose: IdentityClaims["purpose"], now = Date.now(),
): IdentityClaims {
  const invalid = () => identityError("AUTH_REQUIRED", "The host connection could not be verified.");
  if (assertion.length > 4096) throw invalid();
  const parts = assertion.split(".");
  if (parts.length !== 3 || parts[0] !== "HEAT1" || !/^[A-Za-z0-9_-]+$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) throw invalid();
  let claims: IdentityClaims;
  try { claims = assertionClaimsSchema.parse(JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"))); }
  catch { throw invalid(); }
  const issuer = issuers.find((entry) => entry.issuer === claims.iss);
  if (!issuer) throw invalid();
  const expected = createHmac("sha256", issuer.secret).update(`HEAT1.${parts[1]}`).digest();
  const actual = Buffer.from(parts[2]!, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) throw invalid();
  const seconds = Math.floor(now / 1000);
  if (claims.purpose !== purpose || claims.iat > seconds || claims.iat < seconds - 60 ||
      claims.exp <= seconds || claims.exp <= claims.iat || claims.exp > claims.iat + 60 ||
      !issuer.workspaceIds.includes(claims.workspaceId)) throw invalid();
  if (purpose === "authorize") {
    if (!claims.clientId || !claims.redirectUri || !claims.codeChallenge) throw invalid();
  } else if (claims.clientId || claims.redirectUri || claims.codeChallenge) throw invalid();
  return claims;
}
