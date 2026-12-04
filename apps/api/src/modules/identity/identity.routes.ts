import type { FastifyInstance } from "fastify";
import pg from "pg";
import { z } from "zod";
import type { Env } from "../../env.js";
import type { Queryable } from "../../db/pool.js";
import { requireUser } from "../../plugins/auth.js";
import { identityError, readIdentityIssuers, verifyIdentityAssertion } from "./assertions.js";
import { IdentityRepository } from "./identityRepository.js";

const assertionBody = z.object({ assertion: z.string().min(1).max(4096) }).strict();
const tokenBody = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  verifier: z.string().min(43).max(128).regex(/^[A-Za-z0-9._~-]+$/),
  clientId: z.literal("heat-ios"), redirectUri: z.literal("heat://connect"),
}).strict();

export function registerIdentityRoutes(
  app: FastifyInstance, db: Queryable,
  env: Pick<Env, "HEAT_IDENTITY_ISSUERS" | "HEAT_IDENTITY_DATABASE_URL">,
  repositoryOverride?: IdentityRepository,
) {
  const issuers = readIdentityIssuers(env.HEAT_IDENTITY_ISSUERS);
  if (Boolean(issuers.length) !== Boolean(env.HEAT_IDENTITY_DATABASE_URL) && !repositoryOverride) {
    throw new Error("SAFE_CONFIG_ERROR HEAT_IDENTITY: configure both issuers and the separate identity database role");
  }
  const pool = !repositoryOverride && issuers.length ? new pg.Pool({
    connectionString: env.HEAT_IDENTITY_DATABASE_URL, max: 3,
    statement_timeout: 5000, idle_in_transaction_session_timeout: 5000,
  }) : undefined;
  const repository = repositoryOverride ?? (pool ? new IdentityRepository(pool) : null);
  const available = () => {
    if (!repository || !issuers.length) throw identityError("CONNECTION_REQUIRED", "Workspace sign-in is not configured for this deployment.", 409);
    return repository;
  };
  const options = { bodyLimit: 8192, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  for (const purpose of ["session", "authorize", "revoke"] as const) {
    app.post(`/v1/identity/${purpose}`, options, async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const store = available();
      const { assertion } = assertionBody.parse(req.body);
      const claims = verifyIdentityAssertion(assertion, issuers, purpose);
      if (purpose === "revoke") { await store.revoke(claims); return reply.code(204).send(); }
      return purpose === "session" ? store.session(claims) : store.authorize(claims);
    });
  }
  app.post("/v1/identity/token", { ...options, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return available().exchange(tokenBody.parse(req.body));
  });
  app.post("/v1/identity/logout", options, async (req, reply) => {
    const user = requireUser(req);
    await db.query("UPDATE sessions SET revoked_at=now() WHERE token=$1 AND user_id=$2", [user.sessionId, user.userId]);
    return reply.header("Cache-Control", "private, no-store").code(204).send();
  });
  if (pool) app.addHook("onClose", async () => { await pool.end(); });
}
