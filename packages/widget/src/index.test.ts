import { describe, expect, it, vi } from "vitest";
import { assertLiveHeatDataset, buildHeatEmbedURL, createHeatClient, mountHeatWidget, parseHeatMapQuery, serializeHeatMapQuery, type HeatEmbedOptions } from "./index.js";
import { createFlowHeatProxy, type FlowHeatProxyDependencies } from "../../../integrations/flow/heat-proxy.server.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const dataset = (layer = "events", mode = "live") => ({
  mode, generatedAt: "2026-12-04T00:00:00Z", layer, period: "7d", points: [], sources: [], notices: [],
  summary: { visibleMarkets: 0, totalValue: null, unit: "events", strongestMarket: null, lastObservedAt: null, suppressedCount: 0 },
  modelVersion: "test",
});

describe("embed boundaries", () => {
  it("defaults to live and serializes only supported display settings", () => {
    const url = new URL(buildHeatEmbedURL("https://heat.test/", { theme: "flow" }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ v: "2", task: "discover", section: "explore", layer: "events", period: "7d", embed: "1", theme: "flow", size: "compact", mode: "live", allowLocation: "0", expand: "1" });
  });
  it("requires explicit demo selection", () => {
    expect(new URL(buildHeatEmbedURL("https://heat.test/", { mode: "demo", layer: "listeners" })).searchParams.get("mode")).toBe("demo");
  });
  it.each(["https://secret@heat.test", "https://heat.test/?token=secret", "https://heat.test/#secret", "javascript:alert(1)", "http://heat.test/"])("rejects unsafe base URL %s", url => {
    expect(() => buildHeatEmbedURL(url)).toThrow();
  });
  it("rejects extra credential options even after a TypeScript cast", () => {
    expect(() => buildHeatEmbedURL("https://heat.test", { token: "secret" } as HeatEmbedOptions)).toThrow("Unsupported HEAT option");
  });
  it("permits local development without allowing arbitrary insecure hosts", () => {
    expect(buildHeatEmbedURL("http://localhost:5173/")).toContain("http://localhost:5173/");
  });
  function container() {
    const frame = { style: {}, setAttribute: vi.fn(), remove: vi.fn(), src: "" };
    const append = vi.fn();
    const host = { ownerDocument: { createElement: () => frame, location: { origin: "https://flow.test" } }, append } as unknown as HTMLElement;
    return { frame, host, append };
  }
  it("blocks cross-origin private live iframe mounts", () => {
    const { host, append } = container();
    expect(() => mountHeatWidget(host, "https://heat.test", { layer: "listeners", workspaceId, subjectType: "artist" })).toThrow("same-origin");
    expect(append).not.toHaveBeenCalled();
  });
  it("updates a same-origin widget and cleans up exactly once", () => {
    const { host, frame, append } = container();
    const handle = mountHeatWidget(host, "https://flow.test/heat/", { layer: "listeners", workspaceId, subjectType: "artist" });
    expect(append).toHaveBeenCalledOnce();
    expect(frame.setAttribute).toHaveBeenCalledWith("allow", "geolocation 'none'; camera 'none'; microphone 'none'");
    handle.update({ layer: "tickets", workspaceId, subjectType: "event", theme: "tourify", size: "full" });
    expect(new URL(frame.src).searchParams.get("layer")).toBe("tickets");
    handle.destroy(); handle.destroy();
    expect(frame.remove).toHaveBeenCalledOnce();
    expect(() => handle.update({})).toThrow("destroyed");
  });
  it("allows explicit cross-origin demos without credential transport", () => {
    const { host, frame } = container();
    mountHeatWidget(host, "https://heat.test", { layer: "listeners", mode: "demo" });
    expect(new URL(frame.src).searchParams.get("mode")).toBe("demo");
  });
});

describe("map query contract", () => {
  it("round-trips typed subjects and safely encodes reserved characters", () => {
    const params = serializeHeatMapQuery({ layer: "listeners", workspaceId, subjectType: "artist", subjectId: "artist:verified-1", bbox: [-125, 25, -66, 50], zoom: 4 });
    expect(params.getAll("workspaceId")).toEqual([workspaceId]);
    expect(parseHeatMapQuery(params).subjectId).toBe("artist:verified-1");
    expect(() => serializeHeatMapQuery({ layer: "listeners", subjectType: "artist", subjectId: "artist&workspaceId=evil" })).toThrow();
  });
  it("rejects subject IDs without their domain", () => {
    expect(() => serializeHeatMapQuery({ layer: "listeners", subjectId: "artist-1" })).toThrow();
  });
  it("allows a type-only report but rejects untyped private requests", () => {
    expect(parseHeatMapQuery(new URLSearchParams({ layer: "listeners", subjectType: "artist" }))).toEqual({ layer: "listeners", subjectType: "artist" });
    expect(() => parseHeatMapQuery(new URLSearchParams({ layer: "listeners" }))).toThrow("subject type");
  });
  it("rejects private filters on public events", () => {
    expect(() => serializeHeatMapQuery({ layer: "events", workspaceId })).toThrow();
  });
  it("accepts the API's supported finite zoom range including fractional zoom", () => {
    expect(parseHeatMapQuery(serializeHeatMapQuery({ zoom: 11.25 })).zoom).toBe(11.25);
    expect(parseHeatMapQuery(serializeHeatMapQuery({ zoom: 22 })).zoom).toBe(22);
  });
  it.each(["token=secret", "layer=events&layer=listeners", "zoom=", "bbox=,0,1,2", "bbox=10,20,0,30", "zoom=23", "bbox=-180,0,180,20", "bbox=-10,-40,10,40", "bbox=0,80,10,86"])("rejects ambiguous query %s", raw => {
    expect(() => parseHeatMapQuery(new URLSearchParams(raw))).toThrow();
  });
});

describe("authenticated client", () => {
  it("will not send credentials to a different origin", () => {
    expect(() => createHeatClient({ origin: "https://flow.test", endpoint: "https://elsewhere.test/map" })).toThrow("same-origin");
  });
  it("uses same-origin cookies, disables redirects/cache and preserves an abort signal", async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(dataset("listeners"))));
    const client = createHeatClient({ origin: "https://flow.test", fetch: fetcher });
    const signal = new AbortController().signal;
    await client.map({ layer: "listeners", workspaceId, subjectType: "artist" }, signal);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ credentials: "same-origin", cache: "no-store", redirect: "error", signal });
    expect(String(fetcher.mock.calls[0]?.[0])).not.toContain("token");
    expect(fetcher.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Authorization");
  });
  it("rejects demo or wrong-layer replies to a live query", () => {
    expect(() => assertLiveHeatDataset(dataset("events", "demo"), {})).toThrow();
    expect(() => assertLiveHeatDataset(dataset("tickets"), { layer: "listeners" })).toThrow();
  });
  it("does not fetch private data without a workspace", async () => {
    const fetcher = vi.fn();
    const client = createHeatClient({ origin: "https://flow.test", fetch: fetcher });
    await expect(client.map({ layer: "listeners" })).rejects.toMatchObject({ code: "WORKSPACE_REQUIRED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Flow server authorization adapter", () => {
  const request = (query = `layer=listeners&workspaceId=${workspaceId}&subjectType=artist`) => new Request(`https://flow.test/api/heat/map?${query}`);
  function setup(overrides: Partial<FlowHeatProxyDependencies> = {}) {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(dataset("listeners"))));
    const deps: FlowHeatProxyDependencies = {
      heatAPIOrigin: "https://api.heat.test",
      getSession: async () => ({ userId: "flow-user-1" }),
      canReadWorkspace: async () => true,
      getHeatSession: async () => ({ token: "heat_member-session", flowUserId: "flow-user-1", workspaceId }),
      fetch: fetcher, ...overrides,
    };
    return { handler: createFlowHeatProxy(deps), fetcher };
  }
  it("requires verified sign-in before an upstream fetch", async () => {
    const { handler, fetcher } = setup({ getSession: async () => null });
    expect((await handler(request())).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("checks workspace authorization before reading a credential", async () => {
    const readLink = vi.fn();
    const { handler, fetcher } = setup({ canReadWorkspace: async () => false, getHeatSession: readLink });
    expect((await handler(request())).status).toBe(403);
    expect(readLink).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not substitute another user's HEAT session", async () => {
    const { handler, fetcher } = setup({ getHeatSession: async () => ({ token: "heat_other", flowUserId: "different-user", workspaceId }) });
    expect((await handler(request())).status).toBe(409);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("forwards per-member tokens only in headers and returns private no-store data", async () => {
    const { handler, fetcher } = setup();
    const response = await handler(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("private, no-store");
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "Bearer heat_member-session" });
    expect(String(fetcher.mock.calls[0]?.[0])).not.toContain("heat_member-session");
    expect(await response.text()).not.toContain("heat_member-session");
  });
  it("rejects unknown query fields without forwarding them", async () => {
    const { handler, fetcher } = setup();
    expect((await handler(request("layer=listeners&token=secret"))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects demo data from a live upstream", async () => {
    const { handler } = setup({ fetch: async () => new Response(JSON.stringify(dataset("listeners", "demo"))) });
    expect((await handler(request())).status).toBe(502);
  });
});
