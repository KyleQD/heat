import { createHash, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { readIdentityIssuers, verifyIdentityAssertion, type IdentityClaims } from "../src/modules/identity/assertions.js";
import { registerIdentityRoutes } from "../src/modules/identity/identity.routes.js";
import { signHeatHostAssertion, createHostIdentityClient } from "../../../integrations/flow/identity.server.js";
import type { IdentityRepository } from "../src/modules/identity/identityRepository.js";

const workspace = "a1111111-1111-4111-8111-111111111111";
const secret = "identity-fixture-only-do-not-deploy".repeat(2);
const issuers = [{ issuer: "flow", secret, workspaceIds: [workspace] }];
const now = new Date("2026-12-04T12:00:00Z").getTime();
function claims(patch: Partial<IdentityClaims> = {}): IdentityClaims {
  return { iss: "flow", sub: "flow-user", aud: "heat-identity", purpose: "session", workspaceId: workspace, iat: now / 1000, exp: now / 1000 + 45, jti: randomUUID(), ...patch };
}

describe("trusted host identity assertions", () => {
  it("verifies the same fixed envelope the real host signer emits", () => {
    const input = claims();
    expect(verifyIdentityAssertion(signHeatHostAssertion(input, secret), issuers, "session", now)).toEqual(input);
  });
  it.each([
    { exp: now / 1000 - 1 }, { iat: now / 1000 + 1 }, { iat: now / 1000 - 61 },
    { exp: now / 1000 + 120 }, { workspaceId: "b1111111-1111-4111-8111-111111111111" },
    { purpose: "revoke" as const }, { iss: "unknown" }, { codeChallenge: "A".repeat(43) },
  ])("rejects expired, replay-window, purpose, scope or extraneous authorization claims: %j", (patch) => {
    expect(() => verifyIdentityAssertion(signHeatHostAssertion(claims(patch), secret), issuers, "session", now)).toThrow();
  });
  it("rejects signature substitution and accepts only bound S256 native authorization", () => {
    expect(() => verifyIdentityAssertion(signHeatHostAssertion(claims(), "incorrect-secret".repeat(4)), issuers, "session", now)).toThrow();
    expect(() => verifyIdentityAssertion(signHeatHostAssertion(claims({ purpose: "authorize" }), secret), issuers, "authorize", now)).toThrow();
    const native = claims({ purpose: "authorize", clientId: "heat-ios", redirectUri: "heat://connect", codeChallenge: createHash("sha256").update("A".repeat(43)).digest("base64url") });
    expect(verifyIdentityAssertion(signHeatHostAssertion(native, secret), issuers, "authorize", now)).toEqual(native);
  });
  it("fails closed on duplicate issuers and never includes secrets in config errors", () => {
    expect(readIdentityIssuers()).toEqual([]);
    expect(() => readIdentityIssuers(JSON.stringify([...issuers, ...issuers]))).toThrow("SAFE_CONFIG_ERROR");
    try { readIdentityIssuers(JSON.stringify([{ ...issuers[0], secret: "private-input" }])); }
    catch (error) { expect(String(error)).not.toContain("private-input"); }
  });
});

describe("identity HTTP contracts", () => {
  it("keeps unconfigured deployments explicit and logout limited to the current session", async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const app = Fastify();
    app.addHook("onRequest", async (req) => { req.user = { userId: "user", sessionId: "own-token" }; });
    registerIdentityRoutes(app, db, {});
    expect((await app.inject({ method: "POST", url: "/v1/identity/session", payload: { assertion: "irrelevant" } })).statusCode).toBe(409);
    const logout = await app.inject({ method: "POST", url: "/v1/identity/logout" });
    expect(logout.statusCode).toBe(204);
    expect(logout.headers["cache-control"]).toBe("private, no-store");
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("token=$1 AND user_id=$2"), ["own-token", "user"]);
    await app.close();
  });
  it("passes only validated PKCE inputs to the repository and disables response caching", async () => {
    const repository = { exchange: vi.fn().mockResolvedValue({ token: "heat_result", userId: "user", expiresAt: "future" }) };
    const app = Fastify();
    app.setErrorHandler((error, _req, reply) => reply.status(Array.isArray((error as { issues?: unknown[] }).issues) ? 400 : 500).send({ error: "invalid" }));
    registerIdentityRoutes(app, { query: vi.fn() }, { HEAT_IDENTITY_ISSUERS: JSON.stringify(issuers) }, repository as unknown as IdentityRepository);
    const payload = { code: "A".repeat(43), verifier: "B".repeat(43), clientId: "heat-ios", redirectUri: "heat://connect" };
    const valid = await app.inject({ method: "POST", url: "/v1/identity/token", payload });
    expect(valid.statusCode).toBe(200);
    expect(valid.headers["cache-control"]).toContain("no-store");
    expect(repository.exchange).toHaveBeenCalledOnce();
    expect((await app.inject({ method: "POST", url: "/v1/identity/token", payload: { ...payload, redirectUri: "https://untrusted.test" } })).statusCode).toBe(400);
    expect(repository.exchange).toHaveBeenCalledOnce();
    await app.close();
  });
});

describe("host identity transport", () => {
  it("uses fresh assertions in a no-store POST and never puts credentials in URLs", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ token: `heat_${"A".repeat(43)}`, userId: workspace, expiresAt: new Date(now + 3_600_000).toISOString() })));
    const client = createHostIdentityClient({ apiOrigin: "https://heat.test", issuer: "flow", secret, fetch: fetcher, now: () => now });
    await client.session({ userId: "flow-user", workspaceId: workspace });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://heat.test/v1/identity/session");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    const signed = JSON.parse(init.body).assertion;
    expect(verifyIdentityAssertion(signed, issuers, "session", now)).toMatchObject({ sub: "flow-user", workspaceId: workspace });
  });
  it("sanitizes upstream errors and refuses arbitrary redirect origins", async () => {
    expect(() => createHostIdentityClient({ apiOrigin: "https://user:secret@heat.test", issuer: "flow", secret })).toThrow();
    const client = createHostIdentityClient({ apiOrigin: "https://heat.test", issuer: "flow", secret, fetch: vi.fn().mockRejectedValue(new Error(secret)) });
    await expect(client.session({ userId: "flow-user", workspaceId: workspace })).rejects.toThrow("connection is unavailable");
  });
});
