import { describe, expect, it } from "vitest";
import { createDemoDataset, type HeatPoint } from "@heat/intelligence";
import { addPlanStop, canRank, canonicalView, filterPoints, hasVerifiedPrivateScope, isMarketPlan, movePlanStop, newPlan, observationExport, observationsCSV, planExport, readStored, readView, resolvePlanStops, sanitizeSavedView, savedEventPoint, scopeKey, STORAGE_KEYS, summarize, toCSV, viewURL, writeStored } from "./model";

const view = readView("https://heat.example/?mode=demo&layer=listeners&task=audience");
const audience = createDemoDataset({ layer: "listeners", period: "7d" });
const opportunity = createDemoDataset({ layer: "opportunity", period: "7d" });

describe("durable view and scope adapters", () => {
  it("restores a direct planner URL as a city-planning destination", () => {
    const plan = readView("https://heat.example/?section=planner&mode=demo");
    expect(plan.section).toBe("planner"); expect(plan.task).toBe("audience"); expect(plan.layer).toBe("opportunity");
    expect(readView(viewURL("https://heat.example/", plan)).section).toBe("planner");
  });
  it("round-trips camera, independent query area, filters, selection and navigation", () => {
    const next = { ...view, section: "planner" as const, bbox: [-125, 30, -110, 50] as const, resultBounds: [-123, 47, -122, 48] as const, zoom: 8, search: "Seattle", confidence: "high" as const, selection: "us-wa-seattle" };
    const restored = readView(viewURL("https://heat.example/", next));
    expect(restored).toEqual(next);
    const { bbox: _camera, resultBounds: _query, zoom: _zoom, ...cleared } = next;
    const reset = viewURL("https://heat.example/?bbox=1,2,3,4&zoom=5", cleared);
    expect(reset.searchParams.has("bbox")).toBe(false); expect(reset.searchParams.has("resultBounds")).toBe(false); expect(reset.searchParams.has("zoom")).toBe(false);
  });
  it("projects embed capability metadata out of canonical saved state", () => {
    const embedded = readView("https://heat.example/?embed=1&mode=demo&size=compact&allowLocation=0&expand=1");
    expect(embedded.allowLocation).toBe(false); expect(canonicalView(embedded)).not.toHaveProperty("embed");
    expect(viewURL("https://heat.example/", embedded).searchParams.get("allowLocation")).toBe("0");
    const granted = readView("https://heat.example/?embed=1&mode=demo&allowLocation=1");
    expect(readView(viewURL("https://heat.example/", granted)).allowLocation).toBe(true);
  });
  it("fails closed on credentials instead of saving them", () => {
    expect(() => readView("https://heat.example/?token=secret&mode=live")).toThrow();
  });
  it("does not persist inherited private references in public or sample views and plans", () => {
    const inherited = { ...view, workspaceId: "11111111-1111-4111-8111-111111111111", subjectType: "artist" as const, subjectId: "artist-one" };
    expect(sanitizeSavedView(canonicalView(inherited))).not.toHaveProperty("workspaceId");
    expect(newPlan(inherited, "sample", undefined, "alice").scope).toEqual({ mode: "demo" });
    expect(scopeKey(inherited, "alice")).toBe(scopeKey(view));
  });
  it("separates private plans by verified user, workspace and typed subject", () => {
    const scoped = { ...view, mode: "live" as const, workspaceId: "11111111-1111-4111-8111-111111111111", subjectType: "artist" as const, subjectId: "artist-one" };
    expect(scopeKey(scoped, "alice")).not.toBe(scopeKey(scoped, "bob"));
    expect(scopeKey(scoped, "alice")).not.toBe(scopeKey({ ...scoped, subjectType: "event" }, "alice"));
    expect(scopeKey(scoped, "alice")).not.toBe(scopeKey(scoped));
    expect(newPlan(scoped, "plan", undefined, "alice").scope.ownerId).toBe("alice");
  });
});

describe("verified scope transitions", () => {
  it("hides private state during revalidation, lost membership, and identity removal", () => {
    const scoped = { ...view, mode: "live" as const, workspaceId: "workspace-a", subjectType: "artist" as const };
    expect(hasVerifiedPrivateScope(scoped, "alice", ["workspace-a"], false)).toBe(true);
    expect(hasVerifiedPrivateScope(scoped, "alice", ["workspace-a"], true)).toBe(false);
    expect(hasVerifiedPrivateScope(scoped, "alice", [], false)).toBe(false);
    expect(hasVerifiedPrivateScope(scoped, undefined, ["workspace-a"], false)).toBe(false);
    expect(hasVerifiedPrivateScope(view, undefined, [], true)).toBe(true);
  });
});

describe("plans survive query transitions", () => {
  it("retains saved event logistics outside an upcoming query without reusing an old index", () => {
    const point = createDemoDataset({ layer: "events" }).points[0]!;
    const restored = savedEventPoint({ id: point.id, label: point.label, mode: "live", savedAt: point.observedAt, observedAt: point.observedAt, lat: point.lat, lng: point.lng, event: point.event });
    expect(restored?.event).toEqual(point.event); expect(restored?.score).toBeNull(); expect(restored?.value).toBeNull(); expect(restored?.freshness).toBe("stale");
  });
  it("retains every ordered stop when a new layer or geographic query lacks its evidence", () => {
    let plan = newPlan(view, "plan");
    for (const point of audience.points.slice(0, 8)) plan = addPlanStop(plan, point).plan;
    expect(plan.stops).toHaveLength(8);
    expect(resolvePlanStops(plan, { ...audience, points: [] }).every(stop => stop.status === "outside_current_query")).toBe(true);
    const exported = planExport(plan, { ...audience, points: [] });
    expect(exported.plan.stops).toHaveLength(8); expect(exported.plan.stops.map(stop => stop.order)).toEqual([1,2,3,4,5,6,7,8]);
    expect(exported.plan.stops.every(stop => stop.evidence === null)).toBe(true);
    expect(isMarketPlan(plan)).toBe(true);
  });
  it("gives explicit limit feedback and permits removal/reordering without the current map", () => {
    let plan = newPlan(view, "plan");
    for (const point of audience.points.slice(0, 8)) plan = addPlanStop(plan, point).plan;
    expect(addPlanStop(plan, audience.points[8]!).error).toMatch(/8 stops/);
    const last = plan.stops[7]!.id;
    plan = movePlanStop(plan, last, -1); expect(plan.stops[6]!.id).toBe(last);
    const reduced = { ...plan, stops: plan.stops.filter(stop => stop.id !== last) };
    expect(addPlanStop(reduced, audience.points[8]!).plan.stops).toHaveLength(8);
  });
  it("does not store private aggregate values in persistent stop records", () => {
    const plan = addPlanStop(newPlan(view, "plan"), audience.points[0]!).plan;
    expect(plan.stops[0]).not.toHaveProperty("score"); expect(plan.stops[0]).not.toHaveProperty("metrics"); expect(plan.stops[0]).not.toHaveProperty("value");
    const event = createDemoDataset({ layer: "events" }).points[0]!;
    expect(addPlanStop(plan, event).error).toMatch(/contain cities/);
  });
  it("reports device-storage failure without claiming persistence", () => {
    expect(writeStored({ getItem: () => null, setItem: () => { throw new Error("quota"); } }, STORAGE_KEYS.plans, [])).toBe(false);
    expect(readStored({ getItem: () => "invalid", setItem() {} }, STORAGE_KEYS.plans, isMarketPlan)).toEqual([]);
  });
});

describe("truthful filtered evidence and comparison", () => {
  it("recomputes a one-city export and removes dangling comparison/source references", () => {
    const points = filterPoints(opportunity, "Seattle");
    expect(points).toHaveLength(1);
    const exported = observationExport(opportunity, points, { ...view, layer: "opportunity", search: "Seattle" });
    expect(exported.dataset.summary.visibleMarkets).toBe(1);
    expect(["Seattle", null]).toContain(exported.dataset.summary.strongestMarket);
    expect(exported.dataset.comparison?.groups.flatMap(group => group.pointIds).every(id => id === points[0]!.id)).toBe(true);
    expect(exported.scope.filter.search).toBe("Seattle");
    expect(exported.dataset.sources.every(source => points[0]!.sourceIds.includes(source.id))).toBe(true);
  });
  it("does not add listener cohorts or unlike ticket definitions into a combined total", () => {
    expect(summarize(audience, audience.points).totalValue).toBeNull();
    const tickets = createDemoDataset({ layer: "tickets" });
    const p = tickets.points[0]!;
    expect(summarize(tickets, [p, { ...p, id: "other", metricDefinition: "other-definition", unit: "different ticket cohort" }]).totalValue).toBeNull();
  });
  it("orders incompatible reports alphabetically and refuses a strongest-market ranking", () => {
    const base = audience.points[0]!;
    const points: HeatPoint[] = [{ ...base, id: "z", label: "Z city", score: 100, comparison: { eligible: true, key: "30d", reasons: [], components: ["listeners"] } }, { ...base, id: "a", label: "A city", score: 5, comparison: { eligible: true, key: "1d", reasons: [], components: ["listeners"] } }];
    expect(canRank(points, "listeners")).toBe(false);
    expect(filterPoints({ ...audience, points }).map(point => point.id)).toEqual(["a", "z"]);
    expect(summarize(audience, points).strongestMarket).toBeNull();
  });
  it("allows compatible selected peers even when another market has a different interval", () => {
    const peers = opportunity.points.filter(point => ["Austin", "Denver", "Las Vegas"].includes(point.label));
    expect(peers).toHaveLength(3); expect(canRank(peers, "opportunity")).toBe(true);
  });
  it("exports complete reasons, definitions, measured bounds and explicit CSV scope", () => {
    const point = { ...audience.points[0]!, reasons: ["One", "Two", "Three", "Four", "Stale critical caveat at position five"] };
    const exported = observationExport(audience, [point], view);
    expect(exported.dataset.points[0]!.reasons).toHaveLength(5);
    const csv = observationsCSV(audience, [point], view, "comparison");
    expect(csv).toContain("Explicitly selected comparison markets"); expect(csv).toContain("measuredStart"); expect(csv).toContain("sourceObservedAt"); expect(csv).toContain("metricDefinition");
  });
  it("neutralizes spreadsheet formulas in provider labels and user notes", () => {
    expect(toCSV([{ label: '=HYPERLINK("https://example.test")', note: "+command" }])).toContain("'=HYPERLINK");
    expect(toCSV([{ note: "safe, quoted\nline" }])).toContain('"safe, quoted\nline"');
  });
});
