/** Server-only host identity client. Never export this from a client bundle. */
import { createHmac, randomUUID } from "node:crypto";

export interface HostIdentityScope { userId: string; workspaceId: string }
export interface HostIdentitySession { token: string; userId: string; expiresAt: string }
export interface HostIdentityClaims {
  iss: string; sub: string; aud: "heat-identity";
  purpose: "session" | "authorize" | "revoke"; workspaceId: string;
  iat: number; exp: number; jti: string;
  clientId?: "heat-ios" | undefined; redirectUri?: "heat://connect" | undefined; codeChallenge?: string | undefined;
}
export function signHeatHostAssertion(claims: HostIdentityClaims, secret: string): string {
  if ("window" in globalThis) throw new Error("Host identity credentials are server-only.");
  if (secret.length < 32) throw new TypeError("Configure a dedicated identity issuer secret.");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const envelope = `HEAT1.${payload}`;
  return `${envelope}.${createHmac("sha256", secret).update(envelope).digest("base64url")}`;
}

export class HeatIdentityConnectionError extends Error {
  readonly code = "CONNECTION_REQUIRED";
  constructor() { super("The HEAT workspace connection is unavailable. Reconnect or check its server configuration."); }
}

export function createHostIdentityClient(options: {
  apiOrigin: string; issuer: string; secret: string;
  fetch?: typeof globalThis.fetch; now?: () => number;
}) {
  if ("window" in globalThis) throw new Error("Host identity credentials are server-only.");
  const origin = new URL(options.apiOrigin);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
  if ((origin.protocol !== "https:" && !(local && origin.protocol === "http:")) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new TypeError("Use a fixed HTTPS HEAT API origin.");
  }
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(options.issuer) || options.secret.length < 32) throw new TypeError("Configure a dedicated trusted issuer.");
  const now = options.now ?? Date.now;
  const fetcher = options.fetch ?? globalThis.fetch;

  async function request(purpose: HostIdentityClaims["purpose"], scope: HostIdentityScope, challenge?: string, nonce?: string): Promise<unknown> {
    if (!/^[A-Za-z0-9][A-Za-z0-9:._@-]{0,127}$/.test(scope.userId) || !/^[a-f0-9-]{36}$/i.test(scope.workspaceId)) throw new TypeError("A verified member/workspace scope is required.");
    if (purpose === "authorize" && (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge))) throw new TypeError("A valid S256 code challenge is required.");
    if (nonce && !/^[a-f0-9-]{36}$/i.test(nonce)) throw new TypeError("Invalid authorization nonce.");
    const seconds = Math.floor(now() / 1000);
    const claims: HostIdentityClaims = {
      iss: options.issuer, sub: scope.userId, aud: "heat-identity", purpose,
      workspaceId: scope.workspaceId, iat: seconds, exp: seconds + 45, jti: nonce ?? randomUUID(),
      ...(purpose === "authorize" ? { clientId: "heat-ios", redirectUri: "heat://connect", codeChallenge: challenge! } : {}),
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const init: NonNullable<Parameters<typeof globalThis.fetch>[1]> & { cache: "no-store" } = {
        method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ assertion: signHeatHostAssertion(claims, options.secret) }),
      };
      const response = await fetcher(new URL(`/v1/identity/${purpose}`, origin), init);
      if (!response.ok) throw new HeatIdentityConnectionError();
      return purpose === "revoke" ? undefined : await response.json();
    } catch { throw new HeatIdentityConnectionError(); }
    finally { clearTimeout(timeout); }
  }
  return {
    async session(scope: HostIdentityScope): Promise<HostIdentitySession> {
      const result = await request("session", scope) as Partial<HostIdentitySession>;
      if (!result || typeof result.token !== "string" || !/^heat_[A-Za-z0-9_-]{43}$/.test(result.token) ||
          typeof result.userId !== "string" || !/^[a-f0-9-]{36}$/i.test(result.userId) || typeof result.expiresAt !== "string" ||
          !Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= now() || Date.parse(result.expiresAt) > now() + 3_605_000) throw new HeatIdentityConnectionError();
      return result as HostIdentitySession;
    },
    async authorize(scope: HostIdentityScope, codeChallenge: string, nonce?: string): Promise<{ code: string; expiresAt: string }> {
      const result = await request("authorize", scope, codeChallenge, nonce) as { code?: unknown; expiresAt?: unknown };
      if (!result || typeof result.code !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.code) || typeof result.expiresAt !== "string" ||
          !Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= now() || Date.parse(result.expiresAt) > now() + 125_000) throw new HeatIdentityConnectionError();
      return { code: result.code, expiresAt: result.expiresAt };
    },
    async revoke(scope: HostIdentityScope): Promise<void> { await request("revoke", scope); },
  };
}
