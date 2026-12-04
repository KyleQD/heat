/**
 * Framework-neutral Next.js App Router adapter. Keep this file server-only.
 * Host callbacks deliberately require real auth and membership implementations;
 * there is no guessed Flow schema, shared service-token fallback, or default allow.
 */
import { assertLiveHeatDataset, parseHeatMapQuery, serializeHeatMapQuery, readHeatError } from "@heat/widget";

export interface FlowHeatProxyDependencies {
  heatAPIOrigin: string;
  /** Verify the session on the server, e.g. Supabase auth.getUser(). */
  getSession(request: Request): Promise<{ userId: string } | null>;
  /** Resolve current membership/analytics entitlement from trusted host data. */
  canReadWorkspace(userId: string, workspaceId: string): Promise<boolean>;
  /**
   * Read a per-member HEAT session from a server vault after an account-linking
   * flow has established HEAT's active workspace membership. Never use an ingest
   * credential or a common workspace owner token here.
   */
  getHeatSession(userId: string, workspaceId: string): Promise<{
    token: string;
    flowUserId: string;
    workspaceId: string;
  } | null>;
  fetch?: typeof globalThis.fetch;
}

const RESPONSE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "Vary": "Cookie, Authorization",
  "X-Content-Type-Options": "nosniff",
};

function problem(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers: RESPONSE_HEADERS });
}

export function createFlowHeatProxy(deps: FlowHeatProxyDependencies) {
  if (typeof window !== "undefined") throw new Error("The HEAT proxy must only run on the server.");
  const base = new URL(deps.heatAPIOrigin);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if ((base.protocol !== "https:" && !(base.protocol === "http:" && local))
    || base.username || base.password || base.search || base.hash || base.pathname !== "/") {
    throw new TypeError("Configure a fixed HTTPS HEAT API origin without credentials or a path.");
  }
  const fetcher = deps.fetch ?? globalThis.fetch;

  return async function GET(request: Request): Promise<Response> {
    if (request.method !== "GET") return problem(405, "METHOD_NOT_ALLOWED", "Use GET.");
    try {
      const session = await deps.getSession(request);
      if (!session?.userId) return problem(401, "AUTH_REQUIRED", "Sign in to view this map.");
      let query;
      try { query = parseHeatMapQuery(new URL(request.url).searchParams); }
      catch { return problem(400, "INVALID_REQUEST", "Invalid map filters."); }

      const headers: Record<string, string> = { Accept: "application/json" };
      if ((query.layer ?? "events") !== "events") {
        if (!query.workspaceId) return problem(400, "WORKSPACE_REQUIRED", "Choose a workspace.");
        if (!await deps.canReadWorkspace(session.userId, query.workspaceId)) {
          return problem(403, "FORBIDDEN", "This workspace is unavailable.");
        }
        const link = await deps.getHeatSession(session.userId, query.workspaceId);
        if (!link || link.flowUserId !== session.userId || link.workspaceId !== query.workspaceId
          || !link.token.startsWith("heat_") || /\s/u.test(link.token)) {
          return problem(409, "CONNECTION_REQUIRED", "Connect your HEAT workspace.");
        }
        headers.Authorization = `Bearer ${link.token}`;
      }

      const upstream = new URL("/v1/intelligence/map", base);
      upstream.search = serializeHeatMapQuery(query).toString();
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (request.signal.aborted) controller.abort();
      request.signal.addEventListener("abort", abort, { once: true });
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; abort(); }, 12_000);
      try {
        const response = await fetcher(upstream, {
          method: "GET", headers, signal: controller.signal, redirect: "error", cache: "no-store",
        });
        if (!response.ok) {
          const error = await readHeatError(response);
          const status = [400, 401, 403, 409, 422, 429, 503, 504].includes(response.status) ? response.status : 502;
          const reply = problem(status, error.code, error.message);
          if (error.retryAfterSeconds !== undefined) reply.headers.set("Retry-After", String(error.retryAfterSeconds));
          return reply;
        }
        const body: unknown = await response.json();
        assertLiveHeatDataset(body, query);
        // Do not forward upstream cookies, authentication headers or error text.
        return new Response(JSON.stringify(body), { status: 200, headers: RESPONSE_HEADERS });
      } catch {
        return timedOut ? problem(504, "TIMEOUT", "HEAT took too long to respond. Try again.")
          : problem(502, "UPSTREAM_UNAVAILABLE", "The connected HEAT service is temporarily unavailable.");
      } finally {
        clearTimeout(timeout);
        request.signal.removeEventListener("abort", abort);
      }
    } catch {
      // Error text may contain provider URLs/headers. Return a stable public error.
      return problem(502, "UNAVAILABLE", "HEAT is temporarily unavailable.");
    }
  };
}
