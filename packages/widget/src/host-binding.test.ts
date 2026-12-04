import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createHeatHostHandlers, type HeatHostOptions, type VerifiedHeatHostAccess } from "../../../integrations/flow/next-host/gateway.server";

const org = "a1111111-1111-4111-8111-111111111111";
const workspace = "b1111111-1111-4111-8111-111111111111";
const user = "c1111111-1111-4111-8111-111111111111";
const hostOrigin = "https://flow.test";
const apiOrigin = "https://heat-api.test";
const now = Date.now();
const access: VerifiedHeatHostAccess = { userId: user, orgId: org, scope: "organization", capabilities: ["tour.view", "ticketing.view"] };
const native = new URLSearchParams({ client_id: "heat-ios", redirect_uri: "heat://connect", code_challenge_method: "S256", code_challenge: createHash("sha256").update("B".repeat(43)).digest("base64url"), state: "native-state-unique-123456789" });
function fixture(overrides: Partial<HeatHostOptions> = {}) {
  const resolveAccess = vi.fn().mockResolvedValue(access);
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/identity/session")) return Response.json({ token: `heat_${"A".repeat(43)}`, userId: user, expiresAt: new Date(now + 3_600_000).toISOString() });
    if (url.endsWith("/identity/authorize")) return Response.json({ code: "C".repeat(43), expiresAt: new Date(now + 120_000).toISOString() });
    if (url.endsWith("/identity/revoke")) return new Response(null, { status: 204 });
    if (url.endsWith("/intelligence/workspaces")) return Response.json({ userId: user, workspaces: [{ id: workspace, name: "Fixture", subjects: [] }, { id: org, name: "Other", subjects: [] }] });
    return Response.json({ ok: true });
  });
  const handlers = createHeatHostHandlers({ hostOrigin, heatAPIOrigin: apiOrigin, issuer: "flow", secret: "fixture-server-identity-secret-".repeat(2), bindings: [{ orgId: org, workspaceId: workspace, label: "Fixture organization" }], resolveAccess, fetch: fetcher as unknown as typeof fetch, now: () => now, ...overrides });
  return { handlers, fetcher, resolveAccess };
}
async function consent(handlers: ReturnType<typeof createHeatHostHandlers>, params = new URLSearchParams()) {
  const response = await handlers.connect(new Request(`${hostOrigin}/heat/connect${params.size ? `?${params}` : ""}`));
  const html = await response.text();
  const proof = html.match(/name="proof" value="([^"]+)"/)?.[1];
  expect(response.status).toBe(200); expect(proof).toBeTruthy();
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  const form = new URLSearchParams(params); form.set("proof", proof!);
  return { form, cookie };
}
async function connectWeb(handlers: ReturnType<typeof createHeatHostHandlers>) {
  const { form, cookie } = await consent(handlers);
  const response = await handlers.connect(new Request(`${hostOrigin}/heat/connect`, { method: "POST", headers: { Origin: hostOrigin, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" }, body: form }));
  expect(response.status).toBe(303);
  const linkCookie = response.headers.getSetCookie().find(entry => entry.startsWith("heat_host_link="))!.split(";")[0]!;
  return { response, linkCookie };
}

describe("concrete host connection and native handoff", () => {
  it("redirects unauthenticated users only to the configured host login path", async () => {
    const { handlers } = fixture({ resolveAccess: async () => new Response(null, { status: 401 }) });
    const response = await handlers.connect(new Request(`${hostOrigin}/heat/connect?${native}`));
    const redirect = new URL(response.headers.get("location")!);
    expect(redirect.origin + redirect.pathname).toBe(`${hostOrigin}/login`);
    expect(redirect.searchParams.get("next")).toBe(`/heat/connect?${native}`);
  });
  it("shows explicit consent and never exchanges identity during GET", async () => {
    const { handlers, fetcher } = fixture();
    await consent(handlers, native);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("binds native consent to verifier challenge/state and sends only a short code to the exact callback", async () => {
    const { handlers, fetcher } = fixture();
    const { form, cookie } = await consent(handlers, native);
    const response = await handlers.connect(new Request(`${hostOrigin}/heat/connect`, { method: "POST", headers: { Origin: hostOrigin, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" }, body: form }));
    expect(response.status).toBe(303);
    const target = new URL(response.headers.get("location")!);
    expect(target.protocol).toBe("heat:"); expect(target.host).toBe("connect");
    expect(target.searchParams.get("state")).toBe(native.get("state"));
    expect(target.searchParams.get("code")).toBe("C".repeat(43));
    expect(target.searchParams.has("token")).toBe(false);
    expect(fetcher.mock.calls[0]![0].toString()).toBe(`${apiOrigin}/v1/identity/authorize`);
  });
  it("rejects cross-origin posts, altered state and changed users without minting credentials", async () => {
    const { handlers, fetcher, resolveAccess } = fixture();
    const { form, cookie } = await consent(handlers, native);
    const post = (origin = hostOrigin) => new Request(`${hostOrigin}/heat/connect`, { method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" }, body: form });
    expect((await handlers.connect(post("https://untrusted.test"))).status).toBe(403);
    form.set("state", "altered-state-123456789");
    expect((await handlers.connect(post())).status).toBe(403);
    form.set("state", native.get("state")!);
    resolveAccess.mockResolvedValue({ ...access, userId: "different-user" });
    expect((await handlers.connect(post())).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects unauthorized or project-only organization scope and custom native redirects", async () => {
    for (const changed of [{ ...access, scope: "tour_collaborator" as const }, { ...access, capabilities: ["tour.view"] }]) {
      const { handlers, fetcher } = fixture({ resolveAccess: async () => changed });
      expect((await handlers.connect(new Request(`${hostOrigin}/heat/connect`))).status).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
    }
    const { handlers } = fixture();
    const bad = new URLSearchParams(native); bad.set("redirect_uri", "https://untrusted.test");
    expect((await handlers.connect(new Request(`${hostOrigin}/heat/connect?${bad}`))).status).toBe(400);
  });
});

describe("same-origin host API gateway", () => {
  it("keeps a public map public, refuses unknown routes and requires connection for private data", async () => {
    const { handlers, resolveAccess } = fixture();
    expect((await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/map?layer=events&period=7d`))).status).toBe(200);
    expect(resolveAccess).not.toHaveBeenCalled();
    expect((await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/ingest`, { method: "POST", headers: { Origin: hostOrigin } }))).status).toBe(404);
    expect((await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/workspaces`))).status).toBe(409);
  });
  it("keeps tokens server-side, rechecks access on each request and filters the workspace directory", async () => {
    const { handlers, fetcher, resolveAccess } = fixture();
    const { response, linkCookie } = await connectWeb(handlers);
    expect(response.headers.get("set-cookie")).not.toContain("heat_AAAA");
    const request = () => new Request(`${hostOrigin}/api/heat/v1/intelligence/workspaces`, { headers: { Cookie: linkCookie } });
    const directory = await handlers.api(request());
    const body = await directory.json();
    expect(body.workspaces.map((entry: { id: string }) => entry.id)).toEqual([workspace]);
    expect(JSON.stringify(body)).not.toContain("heat_AAAA");
    const calls = fetcher.mock.calls as unknown as [URL, RequestInit][];
    const proxied = calls.find(([url]) => String(url).endsWith("/intelligence/workspaces"))!;
    expect(proxied[1].headers).toMatchObject({ Authorization: `Bearer heat_${"A".repeat(43)}` });
    expect(proxied[1]).toMatchObject({ redirect: "error", cache: "no-store" });
    resolveAccess.mockResolvedValue({ ...access, capabilities: [] });
    expect((await handlers.api(request())).status).toBe(403);
  });
  it("rejects wrong workspace queries, forged cookies and cross-origin mutation", async () => {
    const { handlers } = fixture();
    const { linkCookie } = await connectWeb(handlers);
    const wrongScope = new Request(`${hostOrigin}/api/heat/v1/intelligence/map?layer=listeners&period=30d&workspaceId=${org}&subjectType=artist`, { headers: { Cookie: linkCookie } });
    expect((await handlers.api(wrongScope)).status).toBe(403);
    expect((await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/workspaces`, { headers: { Cookie: "heat_host_link=forged.value" } }))).status).toBe(409);
    expect((await handlers.api(new Request(`${hostOrigin}/api/heat/v1/identity/logout`, { method: "POST", headers: { Cookie: linkCookie, Origin: "https://untrusted.test" } }))).status).toBe(403);
  });
  it("disconnects the member through revocation and clears the host link cookie", async () => {
    const { handlers, fetcher } = fixture();
    const { linkCookie } = await connectWeb(handlers);
    const response = await handlers.api(new Request(`${hostOrigin}/api/heat/v1/identity/logout`, { method: "POST", headers: { Cookie: linkCookie, Origin: hostOrigin } }));
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/identity/revoke"))).toBe(true);
  });

  it("forwards scoped source commands but leaves actual operator permission to the API", async () => {
    const { handlers, fetcher } = fixture();
    const { linkCookie } = await connectWeb(handlers);
    fetcher.mockImplementation(async () => Response.json({ error: { code: "WORKSPACE_ACCESS_DENIED", message: "Owner access required" } }, { status: 403 }));
    const response = await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/connections/tourify-primary?workspaceId=${workspace}`, { method: "DELETE", headers: { Cookie: linkCookie, Origin: hostOrigin } }));
    expect(response.status).toBe(403);
    expect(fetcher.mock.calls.at(-1)![0].toString()).toBe(`${apiOrigin}/v1/intelligence/connections/tourify-primary?workspaceId=${workspace}`);
    const outside = await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/connections/tourify-primary/sync?workspaceId=${org}`, { method: "POST", headers: { Cookie: linkCookie, Origin: hostOrigin } }));
    expect(outside.status).toBe(403);
  });

  it("preserves Retry-After and returns a typed timeout instead of a generic outage", async () => {
    const { handlers, fetcher } = fixture();
    fetcher.mockImplementation(async () => Response.json({ error: { code: "RATE_LIMITED", message: "Try later" } }, { status: 429, headers: { "Retry-After": "30" } }));
    const limited = await handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/map?layer=events`));
    expect(limited.status).toBe(429); expect(limited.headers.get("retry-after")).toBe("30");
    vi.useFakeTimers();
    try {
      fetcher.mockImplementation((...args: unknown[]) => new Promise((_resolve, reject) => {
        const signal = (args[1] as RequestInit).signal;
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }));
      const pending = handlers.api(new Request(`${hostOrigin}/api/heat/v1/intelligence/map?layer=events`));
      await vi.advanceTimersByTimeAsync(12_001);
      const timeout = await pending;
      expect(timeout.status).toBe(504);
      expect((await timeout.json()).error.code).toBe("TIMEOUT");
    } finally { vi.useRealTimers(); }
  });
});
