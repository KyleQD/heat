import { describe, expect, it, vi } from "vitest";
import { buildExpandURL, buildShareURL, buildHeatEmbedURL, createHeatClient, heatErrorFromPayload,
  parseHeatView, serializeHeatView, mountHeatWidget, type HeatViewState } from "./index.js";
import { createFlowHeatProxy } from "../../../integrations/flow/heat-proxy.server.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const view: HeatViewState = { version: 2, task: "audience", section: "explore", mode: "live", theme: "flow",
  layer: "listeners", period: "30d", bbox: [-170, -60, 170, 80], resultBounds: [-125, 25, -66, 50], zoom: 4.25,
  search: "Las Vegas", confidence: "high", selection: "us-nv-las-vegas", workspaceId, subjectType: "artist", subjectId: "artist:verified-1" };

describe("canonical view state", () => {
  it("round-trips camera, results, task, filter and typed scope without conflating viewport intent", () => {
    expect(parseHeatView(serializeHeatView(view))).toEqual(view);
    expect(parseHeatView(buildExpandURL("https://flow.test/heat/", view))).toEqual(view);
  });
  it("removes cleared query fields rather than retaining old search or selection", () => {
    const { selection: _selection, search: _search, ...cleared } = view;
    const query = serializeHeatView(cleared);
    expect(query.has("selection")).toBe(false); expect(query.has("search")).toBe(false);
    expect(parseHeatView(query).selection).toBeUndefined();
  });
  it("converts legacy bbox to both camera and result bounds", () => {
    const parsed = parseHeatView("layer=listeners&bbox=-120,30,-110,40");
    expect(parsed.bbox).toEqual(parsed.resultBounds);
    expect(parsed.mode).toBe("live");
  });
  it("makes an explicit public display preset without exposing private identifiers", () => {
    const url = buildShareURL("https://heat.test/", view);
    const result = parseHeatView(url);
    expect(result).toMatchObject({ displayPreset: true, layer: "listeners", task: "audience", mode: "live" });
    for (const key of ["workspaceId", "subjectType", "subjectId", "selection"]) expect(new URL(url).searchParams.has(key)).toBe(false);
    expect(url).not.toContain(workspaceId); expect(url).not.toContain("verified-1");
  });
  it("preserves access-gated workspace context only on an explicit workspace share", () => {
    expect(parseHeatView(buildShareURL("https://flow.test/heat/", view, { visibility: "workspace" }))).toEqual(view);
    const { workspaceId: _workspace, ...unlinked } = view;
    expect(() => buildShareURL("https://heat.test/", unlinked, { visibility: "workspace" })).toThrow("Choose a workspace");
  });
  it("allows a typed all-artists report and clears stale preset flags on authorized sharing", () => {
    const { subjectId: _subject, ...allArtists } = view;
    expect(parseHeatView(serializeHeatView(allArtists)).subjectType).toBe("artist");
    expect(parseHeatView(buildShareURL("https://flow.test/heat/", { ...allArtists, displayPreset: true }, { visibility: "workspace" })).displayPreset).toBeUndefined();
  });
  it.each(["token=secret", "workspaceId=one&workspaceId=two", "v=3", "zoom=", "bbox=0,,20,30", "resultBounds=-170,-60,170,80", "subjectId=artist-1", "expandURL=https://evil.test", "search=%00", "allowLocation=true", "expand=evil", "embed=2", "size=unsupported"]) ("rejects unsafe or ambiguous view %s", query => {
    expect(() => parseHeatView(query)).toThrow();
  });
  it.each(["https://secret@heat.test", "javascript:alert(1)", "https://heat.test?token=secret", "https://heat.test#fragment"]) ("rejects unsafe share/expand destinations %s", base => {
    expect(() => buildShareURL(base, view)).toThrow(); expect(() => buildExpandURL(base, view)).toThrow();
  });
  it("makes expansion a nonembedded view preserving intent without capability query carryover", () => {
    const parsed = parseHeatView("v=2&layer=events&embed=1&size=compact&allowLocation=0&expand=1");
    const result = new URL(buildExpandURL("https://heat.test/", parsed));
    expect(result.searchParams.has("embed")).toBe(false); expect(result.searchParams.has("allowLocation")).toBe(false);
  });
});

describe("explicit iframe capabilities", () => {
  it("disables denied capabilities and reserves the documented compact minimum", () => {
    const frame = { src: "", style: {} as Record<string, string>, setAttribute: vi.fn(), remove: vi.fn() };
    const host = { ownerDocument: { createElement: () => frame, location: { origin: "https://flow.test" } }, append: vi.fn() } as unknown as HTMLElement;
    const handle = mountHeatWidget(host, "https://flow.test/heat/", { capabilities: { expand: false } });
    expect(frame.style.minHeight).toBe("360px"); expect(frame.style.height).toBe("360px");
    expect(new URL(frame.src).searchParams.get("expand")).toBe("0");
    expect(new URL(frame.src).searchParams.get("allowLocation")).toBe("0");
    handle.update({ capabilities: { location: true } });
    expect(frame.setAttribute).toHaveBeenCalledWith("allow", "geolocation https://flow.test; camera 'none'; microphone 'none'");
    expect(new URL(frame.src).searchParams.get("allowLocation")).toBe("1");
  });
  it("rejects unexpected capabilities and nonboolean grants", () => {
    expect(() => buildHeatEmbedURL("https://heat.test", { capabilities: { camera: true } } as never)).toThrow();
    expect(() => buildHeatEmbedURL("https://heat.test", { capabilities: { location: "yes" } } as never)).toThrow();
  });
});

describe("typed recoverable failures", () => {
  it.each([[409, "CONNECTION_REQUIRED", "connect"], [422, "VIEWPORT_TOO_BROAD", "narrow-query"], [422, "INVALID_VIEWPORT", "narrow-query"], [429, "RATE_LIMITED", "wait"], [401, "AUTH_REQUIRED", "sign-in"]])("preserves %s %s without provider text", (status, code, recovery) => {
    const result = heatErrorFromPayload(Number(status), { error: { code, message: "private-token provider-stack https://secret.test" } }, "120");
    expect(result.code).toBe(code); expect(result.recovery).toBe(recovery); expect(result.retryAfterSeconds).toBe(120);
    expect(result.message).not.toMatch(/private-token|provider-stack|secret.test/);
  });
  it("returns safe defaults for unknown error text and bounds retry delays", () => {
    const result = heatErrorFromPayload(500, { error: { code: "PRIVATE_STACK", message: "token" } }, "9999");
    expect(result.code).toBe("UNAVAILABLE"); expect(result.retryAfterSeconds).toBe(3600);
  });
  it("retains a typed connection error through the SDK fetch path", async () => {
    const client = createHeatClient({ origin: "https://flow.test", fetch: vi.fn(async () => new Response(JSON.stringify({ error: { code: "CONNECTION_REQUIRED", message: "secret" } }), { status: 409 })) });
    await expect(client.map({ layer: "listeners", workspaceId, subjectType: "artist" })).rejects.toMatchObject({ code: "CONNECTION_REQUIRED", status: 409, recovery: "connect" });
  });
  it("preserves viewport errors and retry-after through the host proxy", async () => {
    const proxy = createFlowHeatProxy({ heatAPIOrigin: "https://api.heat.test", getSession: async () => ({ userId: "user-1" }),
      canReadWorkspace: async () => true, getHeatSession: async () => ({ token: "heat_session", flowUserId: "user-1", workspaceId }),
      fetch: vi.fn(async () => new Response(JSON.stringify({ error: { code: "VIEWPORT_TOO_BROAD", message: "secret" } }), { status: 422, headers: { "Retry-After": "12" } })) });
    const response = await proxy(new Request(`https://flow.test/api/heat/map?layer=listeners&workspaceId=${workspaceId}&subjectType=artist`));
    expect(response.status).toBe(422); expect(response.headers.get("Retry-After")).toBe("12");
    expect(await response.json()).toMatchObject({ error: { code: "VIEWPORT_TOO_BROAD" } });
  });
  it("turns the bounded host timeout into a retryable 504, without an automatic retry", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("private-text", "AbortError")), { once: true });
      }));
      const proxy = createFlowHeatProxy({ heatAPIOrigin: "https://api.heat.test", getSession: async () => ({ userId: "user-1" }), canReadWorkspace: async () => false, getHeatSession: async () => null, fetch: fetcher });
      const pending = proxy(new Request("https://flow.test/api/heat/map"));
      await vi.advanceTimersByTimeAsync(12_001);
      const response = await pending;
      expect(response.status).toBe(504); expect(await response.json()).toMatchObject({ error: { code: "TIMEOUT" } });
      expect(fetcher).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
});
