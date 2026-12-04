/** Opt-in, isolated Postgres proof of the account-link trust boundary. */
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IdentityRepository } from "../src/modules/identity/identityRepository.js";
import type { IdentityClaims } from "../src/modules/identity/assertions.js";

const enabled = process.env.HEAT_INTELLIGENCE_DATABASE_TESTS === "1";
const connectionString = process.env.DATABASE_URL ?? "postgres://heat:heat@127.0.0.1:5433/heat";
const workspace = "d1111111-1111-4111-8111-111111111111";
const otherWorkspace = "d2222222-2222-4222-8222-222222222222";
const issuer = "identity-database-fixture";
const login = "heat_identity_fixture_login";
const apiLogin = "heat_identity_api_fixture_login";
const verifier = "verifier-fixture-".repeat(4);
const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
const userIds = new Set<string>();
function claims(patch: Partial<IdentityClaims> = {}): IdentityClaims {
  const seconds = Math.floor(Date.now() / 1000);
  return { iss: issuer, sub: "verified-host-user", aud: "heat-identity", purpose: "session", workspaceId: workspace, iat: seconds, exp: seconds + 45, jti: randomUUID(), ...patch };
}
function authorization(sub: string) { return claims({ sub, purpose: "authorize", codeChallenge, clientId: "heat-ios", redirectUri: "heat://connect" }); }

describe.skipIf(!enabled)("verified identity database boundary", () => {
  let admin: pg.Pool;
  let identity: pg.Pool;
  let api: pg.Pool;
  let repository: IdentityRepository;

  beforeAll(async () => {
    const url = new URL(connectionString);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.port !== "5433") throw new Error("Identity database tests require isolated local Postgres on port5433");
    admin = new pg.Pool({ connectionString });
    for (const [name, role] of [[login, "heat_identity_runtime"], [apiLogin, "heat_api"]]) {
      await admin.query(`DROP ROLE IF EXISTS ${name}`);
      await admin.query(`CREATE ROLE ${name} LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT PASSWORD 'local-identity-fixture-only'`);
      await admin.query(`GRANT ${role} TO ${name}`);
    }
    const identityUrl = new URL(connectionString);
    identityUrl.username = login; identityUrl.password = "local-identity-fixture-only";
    identity = new pg.Pool({ connectionString: identityUrl.href, options: "-c role=heat_identity_runtime", max: 3 });
    const apiUrl = new URL(connectionString);
    apiUrl.username = apiLogin; apiUrl.password = "local-identity-fixture-only";
    api = new pg.Pool({ connectionString: apiUrl.href, options: "-c role=heat_api", max: 2 });
    repository = new IdentityRepository(identity);
    await admin.query("INSERT INTO heat_workspaces(id,name) VALUES($1,'Identity fixture'),($2,'Unapproved fixture')", [workspace, otherWorkspace]);
    await admin.query("INSERT INTO heat_identity_issuers(issuer,enabled) VALUES($1,true)", [issuer]);
    await admin.query("INSERT INTO heat_identity_workspace_grants(issuer,workspace_id) VALUES($1,$2)", [issuer, workspace]);
  });

  afterAll(async () => {
    await identity?.end(); await api?.end();
    if (admin) {
      const links = await admin.query("SELECT user_id FROM heat_identity_links WHERE issuer=$1", [issuer]);
      for (const row of links.rows) userIds.add(row.user_id);
      await admin.query("DELETE FROM heat_identity_session_links WHERE issuer=$1", [issuer]);
      await admin.query("DELETE FROM heat_identity_codes WHERE issuer=$1", [issuer]);
      await admin.query("DELETE FROM heat_identity_nonces WHERE issuer=$1", [issuer]);
      await admin.query("DELETE FROM heat_identity_revocations WHERE issuer=$1", [issuer]);
      await admin.query("DELETE FROM heat_identity_links WHERE issuer=$1", [issuer]);
      await admin.query("DELETE FROM users WHERE id=ANY($1::uuid[])", [[...userIds]]);
      await admin.query("DELETE FROM heat_workspaces WHERE id=ANY($1::uuid[])", [[workspace, otherWorkspace]]);
      await admin.query("DELETE FROM heat_identity_issuers WHERE issuer=$1", [issuer]);
      await admin.query(`DROP ROLE IF EXISTS ${login}`);
      await admin.query(`DROP ROLE IF EXISTS ${apiLogin}`);
      await admin.end();
    }
  });

  it("gives the broker only its public functions, with no raw table or internal helper access", async () => {
    expect((await identity.query("SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0]).toMatchObject({ current_user: "heat_identity_runtime", rolsuper: false, rolbypassrls: false });
    await expect(identity.query("SELECT * FROM heat_identity_codes")).rejects.toMatchObject({ code: "42501" });
    await expect(identity.query("SELECT * FROM heat_identity_issue('x','y',$1,'token')", [workspace])).rejects.toMatchObject({ code: "42501" });
    await expect(api.query("SELECT * FROM heat_identity_session('x','y',$1,$2,now(),now(),'token')", [workspace, randomUUID()])).rejects.toMatchObject({ code: "42501" });
    await expect(api.query("INSERT INTO heat_workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [workspace, randomUUID()])).rejects.toMatchObject({ code: "42501" });
  });

  it("creates a stable per-person identity and bounded viewer lease without broadening workspace scope", async () => {
    const start = Date.now();
    const first = await repository.session(claims());
    userIds.add(first.userId);
    const second = await repository.session(claims());
    expect(second.userId).toBe(first.userId);
    expect(second.token).not.toBe(first.token);
    expect(Date.parse(first.expiresAt)).toBeGreaterThan(start + 3_590_000);
    expect(Date.parse(first.expiresAt)).toBeLessThan(Date.now() + 3_601_000);
    const members = await admin.query("SELECT workspace_id,role,expires_at FROM heat_workspace_members WHERE user_id=$1", [first.userId]);
    expect(members.rows).toHaveLength(1);
    expect(members.rows[0]).toMatchObject({ workspace_id: workspace, role: "viewer" });
    await expect(repository.session(claims({ workspaceId: otherWorkspace }))).rejects.toMatchObject({ code: "INVALID_GRANT" });
  });

  it("consumes assertions atomically across sessions, authorization and revocation", async () => {
    const input = claims({ sub: "replay-fixture" });
    const session = await repository.session(input); userIds.add(session.userId);
    await expect(repository.session(input)).rejects.toMatchObject({ code: "ASSERTION_REPLAYED" });
    await expect(repository.revoke({ ...input, purpose: "revoke" })).rejects.toMatchObject({ code: "ASSERTION_REPLAYED" });
  });

  it("stores a code digest and binds exchange to its verifier, client and redirect", async () => {
    const code = await repository.authorize(authorization("native-fixture"));
    const stored = await admin.query("SELECT code_hash FROM heat_identity_codes WHERE external_subject='native-fixture'");
    expect(stored.rows[0].code_hash).toBe(createHash("sha256").update(code.code).digest("hex"));
    const input = { code: code.code, verifier, clientId: "heat-ios", redirectUri: "heat://connect" };
    await expect(repository.exchange({ ...input, verifier: "wrong-verifier".repeat(4) })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    await expect(repository.exchange({ ...input, redirectUri: "https://untrusted.test" })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    const result = await repository.exchange(input); userIds.add(result.userId);
    await expect(repository.exchange(input)).rejects.toMatchObject({ code: "INVALID_GRANT" });
  });

  it("allows exactly one concurrent exchange and rejects expired authorization codes", async () => {
    const code = await repository.authorize(authorization("concurrent-fixture"));
    const input = { code: code.code, verifier, clientId: "heat-ios", redirectUri: "heat://connect" };
    const results = await Promise.allSettled([repository.exchange(input), repository.exchange(input)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of results) if (result.status === "fulfilled") userIds.add(result.value.userId);
    const expired = await repository.authorize(authorization("expired-fixture"));
    await admin.query("UPDATE heat_identity_codes SET expires_at=now()-interval '1 second' WHERE external_subject='expired-fixture'");
    await expect(repository.exchange({ ...input, code: expired.code })).rejects.toMatchObject({ code: "INVALID_GRANT" });
  });

  it("honors disabled issuers and suspended users at issuance", async () => {
    const input = claims({ sub: "suspended-fixture" });
    const session = await repository.session(input); userIds.add(session.userId);
    await admin.query("UPDATE users SET status='suspended' WHERE id=$1", [session.userId]);
    await expect(repository.session(claims({ sub: input.sub }))).rejects.toMatchObject({ code: "INVALID_GRANT" });
    await admin.query("UPDATE heat_identity_issuers SET enabled=false WHERE issuer=$1", [issuer]);
    await expect(repository.session(claims())).rejects.toMatchObject({ code: "INVALID_GRANT" });
    await admin.query("UPDATE heat_identity_issuers SET enabled=true WHERE issuer=$1", [issuer]);
  });

  it("enforces lease expiration through the actual API RLS role and resets pooled context", async () => {
    const session = await repository.session(claims({ sub: "lease-fixture" })); userIds.add(session.userId);
    const client = await api.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('heat.user_id',$1,true),set_config('heat.workspace_id',$2,true)", [session.userId, workspace]);
      expect((await client.query("SELECT workspace_id FROM heat_workspace_members")).rows).toEqual([{ workspace_id: workspace }]);
      await client.query("COMMIT");
      await admin.query("UPDATE heat_workspace_members SET expires_at=now()-interval '1 second' WHERE user_id=$1", [session.userId]);
      await client.query("BEGIN");
      await client.query("SELECT set_config('heat.user_id',$1,true)", [session.userId]);
      expect((await client.query("SELECT workspace_id FROM heat_workspace_members")).rows).toEqual([]);
      await client.query("COMMIT");
      expect((await client.query("SELECT workspace_id FROM heat_workspace_members")).rows).toEqual([]);
    } finally { await client.query("ROLLBACK"); client.release(); }
  });

  it("revokes all member sessions in scope and invalidates outstanding native authorizations", async () => {
    const scope = { sub: "revocation-fixture" };
    const first = await repository.session(claims(scope)); userIds.add(first.userId);
    const second = await repository.session(claims(scope));
    const code = await repository.authorize(authorization(scope.sub));
    await repository.revoke(claims({ ...scope, purpose: "revoke" }));
    expect((await admin.query("SELECT token FROM sessions WHERE token=ANY($1::text[]) AND revoked_at IS NULL", [[first.token, second.token]])).rows).toEqual([]);
    expect((await admin.query("SELECT revoked_at IS NOT NULL AS revoked FROM heat_workspace_members WHERE user_id=$1", [first.userId])).rows).toEqual([{ revoked: true }]);
    await expect(repository.exchange({ code: code.code, verifier, clientId: "heat-ios", redirectUri: "heat://connect" })).rejects.toMatchObject({ code: "INVALID_GRANT" });
  });

  it("blocks unused assertions signed before revocation from restoring membership or issuing codes", async () => {
    const scope = { sub: "old-assertion-fixture" };
    const unusedSession = claims(scope);
    const unusedAuthorization = authorization(scope.sub);
    await repository.revoke(claims({ ...scope, purpose: "revoke" }));
    await expect(repository.session(unusedSession)).rejects.toMatchObject({ code: "INVALID_GRANT" });
    await expect(repository.authorize(unusedAuthorization)).rejects.toMatchObject({ code: "INVALID_GRANT" });
    const members = await admin.query("SELECT user_id FROM heat_identity_links WHERE issuer=$1 AND external_subject=$2", [issuer, scope.sub]);
    expect(members.rows).toEqual([]);
  });

  it("serializes concurrent issue and revoke, leaving no live session from an older assertion", async () => {
    const scope = { sub: "concurrent-revocation-fixture" };
    const unusedSession = claims(scope);
    const revocation = claims({ ...scope, purpose: "revoke" });
    const results = await Promise.allSettled([repository.session(unusedSession), repository.revoke(revocation)]);
    expect(results[1]!.status).toBe("fulfilled");
    if (results[0]!.status === "fulfilled") userIds.add(results[0]!.value.userId);
    const live = await admin.query(`SELECT s.token FROM sessions s JOIN heat_identity_session_links l USING(token)
      WHERE l.issuer=$1 AND l.external_subject=$2 AND s.revoked_at IS NULL`, [issuer, scope.sub]);
    expect(live.rows).toEqual([]);
    await expect(repository.session({ ...unusedSession, jti: randomUUID() })).rejects.toMatchObject({ code: "INVALID_GRANT" });
  });

  it("allows a genuinely fresh authorized connection after the revocation cutoff", async () => {
    const scope = { sub: "fresh-reconnection-fixture" };
    await repository.revoke(claims({ ...scope, purpose: "revoke" }));
    // Assertions use integer seconds. A later second is required to prove the
    // request was signed after revocation, rather than an unused older claim.
    await new Promise(resolve => setTimeout(resolve, 1010));
    const session = await repository.session(claims(scope)); userIds.add(session.userId);
    expect(session.token).toMatch(/^heat_/);
    expect((await admin.query("SELECT revoked_at FROM heat_workspace_members WHERE user_id=$1", [session.userId])).rows).toEqual([{ revoked_at: null }]);
  });
});
