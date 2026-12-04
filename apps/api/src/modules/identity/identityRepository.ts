import { createHash, randomBytes } from "node:crypto";
import type { Queryable } from "../../db/pool.js";
import { identityError, type IdentityClaims } from "./assertions.js";

const digest = (input: string) => createHash("sha256").update(input).digest("hex");
export interface LinkedSession { token: string; userId: string; expiresAt: string }

function scope(claims: IdentityClaims): unknown[] {
  return [claims.iss, claims.sub, claims.workspaceId, claims.jti, new Date(claims.exp * 1000).toISOString(), new Date(claims.iat * 1000).toISOString()];
}
function mapDatabaseError(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === "23505") throw identityError("ASSERTION_REPLAYED", "Restart the connection to obtain a new authorization.", 409);
  if (code === "28000" || code === "42501") throw identityError("INVALID_GRANT", "This connection expired or is no longer authorized.");
  throw error;
}

/** Every mutation runs in one database function/transaction under a separate role. */
export class IdentityRepository {
  constructor(private readonly db: Queryable) {}

  async authorize(claims: IdentityClaims): Promise<{ code: string; expiresAt: string }> {
    const code = randomBytes(32).toString("base64url");
    try {
      const result = await this.db.query<{ expires_at: Date }>(
        "SELECT public.heat_identity_authorize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS expires_at",
        [...scope(claims), digest(code), claims.codeChallenge, claims.clientId, claims.redirectUri],
      );
      return { code, expiresAt: new Date(result.rows[0]!.expires_at).toISOString() };
    } catch (error) { return mapDatabaseError(error); }
  }

  async session(claims: IdentityClaims): Promise<LinkedSession> {
    const token = `heat_${randomBytes(32).toString("base64url")}`;
    try {
      const result = await this.db.query<{ user_id: string; expires_at: Date }>(
        "SELECT * FROM public.heat_identity_session($1,$2,$3,$4,$5,$6,$7)", [...scope(claims), token],
      );
      return { token, userId: result.rows[0]!.user_id, expiresAt: new Date(result.rows[0]!.expires_at).toISOString() };
    } catch (error) { return mapDatabaseError(error); }
  }

  async exchange(input: { code: string; verifier: string; clientId: string; redirectUri: string }): Promise<LinkedSession> {
    const token = `heat_${randomBytes(32).toString("base64url")}`;
    const challenge = createHash("sha256").update(input.verifier).digest("base64url");
    try {
      const result = await this.db.query<{ user_id: string; expires_at: Date }>(
        "SELECT * FROM public.heat_identity_exchange($1,$2,$3,$4,$5)",
        [digest(input.code), challenge, input.clientId, input.redirectUri, token],
      );
      return { token, userId: result.rows[0]!.user_id, expiresAt: new Date(result.rows[0]!.expires_at).toISOString() };
    } catch (error) { return mapDatabaseError(error); }
  }

  async revoke(claims: IdentityClaims): Promise<void> {
    try { await this.db.query("SELECT public.heat_identity_revoke($1,$2,$3,$4,$5,$6)", scope(claims)); }
    catch (error) { mapDatabaseError(error); }
  }
}
