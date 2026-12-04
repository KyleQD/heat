/**
 * Executable Flow/Tourify host binding. The thin Next adapter supplies the host's
 * canonical session/capability resolver. This module owns consent, PKCE handoff,
 * per-person server sessions and a closed same-origin API allowlist.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createHostIdentityClient, type HostIdentitySession } from "../identity.server";
import { parseHeatMapQuery, serializeHeatMapQuery, readHeatError } from "@heat/widget";

export interface VerifiedHeatHostAccess {
  userId: string; orgId: string; scope: "organization" | "tour_collaborator";
  capabilities: readonly string[];
}
export interface HeatWorkspaceBinding { orgId: string; workspaceId: string; label: string }
export interface HeatHostOptions {
  hostOrigin: string; heatAPIOrigin: string; issuer: string; secret: string;
  bindings: readonly HeatWorkspaceBinding[];
  resolveAccess(request: Request): Promise<VerifiedHeatHostAccess | Response>;
  signInPath?: string; returnPath?: string; fetch?: typeof globalThis.fetch; now?: () => number;
}
const HEADERS = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const problem = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status, headers: HEADERS });
const escapeHTML = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
const cookieValue = (request: Request, name: string) => request.headers.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
function fixedOrigin(raw: string): string {
  const value = new URL(raw);
  if ((value.protocol !== "https:" && !(value.protocol === "http:" && ["localhost", "127.0.0.1"].includes(value.hostname))) || value.username || value.password || value.pathname !== "/" || value.search || value.hash) throw new TypeError("Configure fixed HTTPS origins for the HEAT host and API.");
  return value.origin;
}
function fixedPath(raw: string): string {
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.includes("?") || raw.includes("#")) throw new TypeError("Configure a same-origin host path.");
  return raw;
}

export function createHeatHostHandlers(options: HeatHostOptions) {
  if ("window" in globalThis) throw new Error("The HEAT host binding must run on the server.");
  const hostOrigin = fixedOrigin(options.hostOrigin);
  const apiOrigin = fixedOrigin(options.heatAPIOrigin);
  const signInPath = fixedPath(options.signInPath ?? "/login");
  const returnPath = fixedPath(options.returnPath ?? "/heat/");
  const now = options.now ?? Date.now;
  const fetcher = options.fetch ?? globalThis.fetch;
  const identity = createHostIdentityClient({ apiOrigin, issuer: options.issuer, secret: options.secret, fetch: fetcher, now });
  const sessions = new Map<string, HostIdentitySession>();
  const pending = new Map<string, Promise<HostIdentitySession>>();
  if (options.bindings.length > 500 || options.bindings.some(binding => !UUID.test(binding.orgId) || !UUID.test(binding.workspaceId) || !binding.label || binding.label.length > 200) || new Set(options.bindings.map(binding => binding.orgId)).size !== options.bindings.length) throw new TypeError("Configure unique, reviewed organization-to-workspace bindings.");
  const secure = hostOrigin.startsWith("https:") ? "; Secure" : "";
  const cookie = (name: string, value: string, path: string, maxAge: number) => `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  const pack = (payload: object, purpose: string) => {
    const value = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac("sha256", options.secret).update(`heat-host:${purpose}:${value}`).digest("base64url");
    return `${value}.${signature}`;
  };
  const unpack = (value: string | undefined, purpose: string): Record<string, unknown> | null => {
    if (!value || value.length > 4096) return null;
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
    const expected = createHmac("sha256", options.secret).update(`heat-host:${purpose}:${payload}`).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) return null;
    try { const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null; } catch { return null; }
  };
  async function access(request: Request) {
    const verified = await options.resolveAccess(request);
    if (verified instanceof Response) return verified;
    if (!verified.userId || verified.scope !== "organization" || !verified.capabilities.includes("tour.view") || !verified.capabilities.includes("ticketing.view")) return problem(403, "FORBIDDEN", "Organization analytics access is required. A tour collaboration does not grant organization-wide access.");
    const binding = options.bindings.find(entry => entry.orgId === verified.orgId);
    if (!binding) return problem(409, "CONNECTION_REQUIRED", "This organization has no provisioned HEAT workspace.");
    return { userId: verified.userId, workspaceId: binding.workspaceId, label: binding.label };
  }
  type Access = Exclude<Awaited<ReturnType<typeof access>>, Response>;
  const keyFor = (scope: Access) => `${scope.userId}:${scope.workspaceId}`;
  function linked(request: Request, scope: Access): boolean {
    const consent = unpack(cookieValue(request, "heat_host_link"), "link");
    return !!consent && consent.userId === scope.userId && consent.workspaceId === scope.workspaceId && typeof consent.expiresAt === "number" && consent.expiresAt > now();
  }
  async function session(scope: Access): Promise<HostIdentitySession> {
    const key = keyFor(scope);
    const cached = sessions.get(key);
    if (cached && Date.parse(cached.expiresAt) > now() + 60_000) return cached;
    const running = pending.get(key);
    if (running) return running;
    const request = identity.session(scope).then(result => {
      if (sessions.size >= 1000) sessions.delete(sessions.keys().next().value!);
      sessions.set(key, result); return result;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }
  function nativeParams(params: URLSearchParams): { challenge: string; state: string } | null {
    if (![...params.keys()].length) return null;
    const allowed = new Set(["client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state"]);
    if ([...params.keys()].some(key => !allowed.has(key) || params.getAll(key).length !== 1) ||
      params.get("client_id") !== "heat-ios" || params.get("redirect_uri") !== "heat://connect" || params.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(params.get("code_challenge") ?? "") || !/^[A-Za-z0-9_-]{16,128}$/.test(params.get("state") ?? "")) throw new TypeError("Invalid native connection request.");
    return { challenge: params.get("code_challenge")!, state: params.get("state")! };
  }
  const checkOrigin = (request: Request) => request.headers.get("origin") === hostOrigin && new URL(request.url).origin === hostOrigin;

  async function connect(request: Request): Promise<Response> {
    if (!["GET", "POST"].includes(request.method)) return problem(405, "METHOD_NOT_ALLOWED", "Use the connection page.");
    if (request.method === "POST" && !checkOrigin(request)) return problem(403, "FORBIDDEN", "Start the connection from this Flow account.");
    try {
      const url = new URL(request.url);
      if (url.origin !== hostOrigin) return problem(403, "FORBIDDEN", "Use the configured Flow host.");
      let params = url.searchParams;
      let postedProof: string | null = null;
      if (request.method === "POST") {
        if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return problem(415, "INVALID_REQUEST", "Submit the connection form.");
        const body = await request.text();
        if (body.length > 8192) return problem(413, "INVALID_REQUEST", "The connection request is too large.");
        params = new URLSearchParams(body);
        if (params.getAll("proof").length !== 1) return problem(403, "FORBIDDEN", "Restart the connection.");
        postedProof = params.get("proof"); params.delete("proof");
      }
      const native = nativeParams(params);
      const scope = await access(request);
      if (scope instanceof Response) {
        if (scope.status !== 401 || request.method !== "GET") return scope;
        const login = new URL(signInPath, hostOrigin);
        login.searchParams.set("next", `/heat/connect${params.size ? `?${params}` : ""}`);
        return new Response(null, { status: 303, headers: { ...HEADERS, Location: login.href } });
      }
      if (request.method === "GET") {
        const proof = pack({ userId: scope.userId, workspaceId: scope.workspaceId, challenge: native?.challenge ?? null, state: native?.state ?? null, nonce: randomUUID(), expiresAt: now() + 300_000 }, "consent");
        const hidden = [...params.entries()].map(([name, value]) => `<input type="hidden" name="${escapeHTML(name)}" value="${escapeHTML(value)}">`).join("");
        const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect HEAT</title><style>body{margin:0;background:#111015;color:#f4f2f7;font:16px/1.5 system-ui;min-height:100dvh;display:grid;place-items:center}main{max-width:28rem;margin:1.5rem;padding:2rem;border:1px solid #47404e;border-radius:1rem;background:#1d1921}h1{font-size:1.6rem}p{color:#d1c9d8}button,a{display:inline-flex;min-height:44px;align-items:center;justify-content:center;padding:0 1rem;border-radius:.6rem;font:inherit}button{background:#ff9e68;color:#211008;border:0;cursor:pointer}a{color:#c3b3ff;margin-left:.5rem}small{display:block;color:#beb6c6;margin-top:1.5rem}</style><main><div>HEAT · Flow account</div><h1>Connect your workspace</h1><p>Use your verified access to <strong>${escapeHTML(scope.label)}</strong> to explore its audience and event analytics in HEAT${native ? " for iPhone" : ""}.</p><p>HEAT receives a workspace membership, not your Flow password. Access expires and must be verified again.</p><form method="post" action="/heat/connect">${hidden}<input type="hidden" name="proof" value="${proof}"><button type="submit">Connect workspace</button><a href="${escapeHTML(returnPath)}">Cancel</a></form><small>Switch organization in Flow before connecting a different workspace.</small></main></html>`;
        return new Response(body, { headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", "Set-Cookie": cookie("heat_connect_proof", proof, "/heat/connect", 300) } });
      }
      const proof = unpack(postedProof ?? undefined, "consent");
      if (!postedProof || postedProof !== cookieValue(request, "heat_connect_proof") || !proof || proof.userId !== scope.userId || proof.workspaceId !== scope.workspaceId || proof.challenge !== (native?.challenge ?? null) || proof.state !== (native?.state ?? null) || typeof proof.expiresAt !== "number" || proof.expiresAt <= now() || typeof proof.nonce !== "string" || !UUID.test(proof.nonce)) return problem(403, "FORBIDDEN", "The connection expired or the workspace changed. Start again.");
      const headers = new Headers(HEADERS);
      headers.append("Set-Cookie", cookie("heat_connect_proof", "", "/heat/connect", 0));
      if (native) {
        const authorized = await identity.authorize(scope, native.challenge, proof.nonce);
        const callback = new URL("heat://connect");
        callback.searchParams.set("code", authorized.code); callback.searchParams.set("state", native.state);
        headers.set("Location", callback.href);
      } else {
        await session(scope);
        const link = pack({ userId: scope.userId, workspaceId: scope.workspaceId, expiresAt: now() + 86_400_000 }, "link");
        headers.append("Set-Cookie", cookie("heat_host_link", link, "/", 86400));
        headers.set("Location", new URL(returnPath, hostOrigin).href);
      }
      return new Response(null, { status: 303, headers });
    } catch (error) {
      return error instanceof TypeError ? problem(400, "INVALID_REQUEST", "This connection request is invalid.") : problem(409, "CONNECTION_REQUIRED", "The HEAT connection is unavailable. Try again from Flow.");
    }
  }

  async function api(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.origin !== hostOrigin || !url.pathname.startsWith("/api/heat/")) return problem(404, "NOT_FOUND", "This HEAT route is unavailable.");
      const path = url.pathname.slice("/api/heat".length);
      const publicRead = request.method === "GET" && (["/v1/intelligence/layers", "/v1/intelligence/geographies"].includes(path) || /^\/v1\/events\/[a-f0-9-]{36}$/i.test(path));
      const map = path === "/v1/intelligence/map" && request.method === "GET";
      const workspaces = path === "/v1/intelligence/workspaces" && request.method === "GET";
      const connectionRead = path === "/v1/intelligence/connections" && request.method === "GET";
      const connectionWrite = (/^\/v1\/intelligence\/connections\/[A-Za-z0-9._:-]{1,64}$/.test(path) && request.method === "DELETE") ||
        (/^\/v1\/intelligence\/connections\/[A-Za-z0-9._:-]{1,64}\/sync$/.test(path) && request.method === "POST");
      const disconnect = path === "/v1/identity/logout" && request.method === "POST";
      const star = /^\/v1\/events\/[a-f0-9-]{36}\/star$/i.test(path) && ["PUT", "DELETE"].includes(request.method);
      if (!publicRead && !map && !workspaces && !connectionRead && !connectionWrite && !disconnect && !star) return problem(404, "NOT_FOUND", "This HEAT route is unavailable.");
      if (request.method !== "GET" && !checkOrigin(request)) return problem(403, "FORBIDDEN", "Use this Flow account to change HEAT data.");
      let query = url.searchParams;
      let privateMap = false;
      if (map) {
        try { const parsed = parseHeatMapQuery(query); privateMap = (parsed.layer ?? "events") !== "events"; query = serializeHeatMapQuery(parsed); }
        catch { return problem(400, "INVALID_REQUEST", "Invalid map filters."); }
      } else {
        const allowed = path === "/v1/intelligence/geographies" ? ["q"] : (connectionRead || connectionWrite) ? ["workspaceId"] : [];
        if ([...query.keys()].some(key => !allowed.includes(key) || query.getAll(key).length !== 1) || query.toString().length > 512) return problem(400, "INVALID_REQUEST", "Invalid HEAT filters.");
      }
      let token: string | undefined;
      let active: Access | undefined;
      if (privateMap || workspaces || connectionRead || connectionWrite || disconnect || star) {
        const scope = await access(request);
        if (scope instanceof Response) return scope;
        active = scope;
        if ((privateMap || connectionRead || connectionWrite) && query.get("workspaceId") !== scope.workspaceId) return problem(403, "FORBIDDEN", "Choose the active authorized workspace.");
        if (disconnect) {
          await identity.revoke(scope); sessions.delete(keyFor(scope));
          return new Response(null, { status: 204, headers: { ...HEADERS, "Set-Cookie": cookie("heat_host_link", "", "/", 0) } });
        }
        if (!linked(request, scope)) return problem(409, "CONNECTION_REQUIRED", "Connect this workspace to HEAT from Flow.");
        token = (await session(scope)).token;
      }
      const upstream = new URL(path, apiOrigin); upstream.search = query.toString();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      if (request.signal.aborted) cancel();
      request.signal.addEventListener("abort", cancel, { once: true });
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; cancel(); }, 12_000);
      try {
        const response = await fetcher(upstream, { method: request.method, cache: "no-store", redirect: "error", signal: controller.signal, headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
        if (!response.ok) {
          if (response.status === 401 && active) sessions.delete(keyFor(active));
          const error = await readHeatError(response);
          const result = problem([400, 401, 403, 409, 422, 429, 503, 504].includes(response.status) ? response.status : 502, error.code, error.message);
          if (error.retryAfterSeconds !== undefined) result.headers.set("Retry-After", String(error.retryAfterSeconds));
          return result;
        }
        if (response.status === 204) return new Response(null, { status: 204, headers: HEADERS });
        if (!response.headers.get("content-type")?.includes("application/json")) return problem(502, "INVALID_RESPONSE", "HEAT returned an unsupported response.");
        const body = await response.json();
        if (workspaces) {
          if (!body || typeof body.userId !== "string" || !Array.isArray(body.workspaces)) return problem(502, "INVALID_RESPONSE", "Workspace choices are unavailable.");
          body.workspaces = body.workspaces.filter((entry: { id?: string }) => entry.id === active!.workspaceId);
        }
        return Response.json(body, { headers: HEADERS });
      } catch {
        return timedOut ? problem(504, "TIMEOUT", "HEAT took too long to respond. Try again.") : problem(503, "UNAVAILABLE", "HEAT is temporarily unavailable.");
      } finally { clearTimeout(timeout); request.signal.removeEventListener("abort", cancel); }
    } catch { return problem(503, "UNAVAILABLE", "HEAT is temporarily unavailable."); }
  }
  return { connect, api };
}
