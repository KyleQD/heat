import { GEOGRAPHIES, type HeatDataset, type HeatPoint, type HeatSummary, type LayerId } from "@heat/intelligence";
import { parseHeatView, serializeHeatView, type HeatViewState } from "@heat/widget";

export type Bounds = [number, number, number, number];
export type Task = "discover" | "audience" | "performance";
export type Section = "explore" | "planner" | "saved" | "sources";
export interface ViewState extends HeatViewState {
  embed: boolean;
  size: "compact" | "full";
  allowLocation: boolean;
  expand: boolean;
}
export const TASKS: Record<Task, { label: string; shortLabel: string; description: string; defaultLayer: LayerId; layers: LayerId[] }> = {
  discover: { label: "Discover", shortLabel: "Discover", description: "Find an upcoming event, then make a plan to be there.", defaultLayer: "events", layers: ["events"] },
  audience: { label: "Audience & markets", shortLabel: "Audience", description: "Compare complete source reports and choose markets worth exploring.", defaultLayer: "listeners", layers: ["listeners", "opportunity", "momentum", "tickets", "presence"] },
  performance: { label: "Event performance", shortLabel: "Performance", description: "Review reported demand, capacity and the evidence behind your event.", defaultLayer: "tickets", layers: ["tickets", "momentum", "presence"] },
};

export function readView(input: URL | string, defaultDemo = false): ViewState {
  const url = input instanceof URL ? input : new URL(input, "https://heat.invalid");
  const parsed = parseHeatView(url);
  const embed = url.searchParams.get("embed") === "1";
  const requestedTask = url.searchParams.has("task") ? parsed.task : parsed.layer === "events" ? "discover" : parsed.layer === "tickets" ? "performance" : "audience";
  const task = parsed.section === "planner" && requestedTask === "discover" ? "audience" : requestedTask;
  const layer = parsed.section === "planner" && requestedTask === "discover" ? "opportunity" : TASKS[task].layers.includes(parsed.layer) ? parsed.layer : TASKS[task].defaultLayer;
  return { ...parsed, task, layer, mode: !url.searchParams.has("mode") && defaultDemo && !embed ? "demo" : parsed.mode,
    embed, size: url.searchParams.get("size") === "full" ? "full" : "compact",
    allowLocation: embed ? url.searchParams.get("allowLocation") === "1" : url.searchParams.get("allowLocation") !== "0", expand: url.searchParams.get("expand") !== "0" };
}

export function canonicalView(view: ViewState): HeatViewState {
  const { embed: _embed, size: _size, allowLocation: _location, expand: _expand, ...canonical } = view;
  return canonical;
}
export function viewURL(base: string, view: ViewState): URL {
  const url = new URL(base);
  url.search = serializeHeatView(canonicalView(view)).toString();
  if (view.embed) { url.searchParams.set("embed", "1"); url.searchParams.set("size", view.size); url.searchParams.set("allowLocation", view.allowLocation ? "1" : "0"); url.searchParams.set("expand", view.expand ? "1" : "0"); }
  url.hash = "";
  return url;
}
export function scopeKey(view: Pick<ViewState, "mode" | "workspaceId" | "subjectType" | "subjectId">, ownerId?: string): string {
  if (view.mode === "demo") return "demo|sample|public|none|all";
  return [view.mode, view.mode === "live" ? ownerId ?? "unverified" : "sample", view.workspaceId ?? "public", view.subjectType ?? "none", view.subjectId ?? "all"].join("|");
}
export function hasVerifiedPrivateScope(view: Pick<ViewState, "mode" | "workspaceId" | "subjectType">, identity: string | undefined, memberWorkspaceIds: readonly string[], checking: boolean): boolean {
  return view.mode === "demo" || (!checking && !!identity && !!view.workspaceId && !!view.subjectType && memberWorkspaceIds.includes(view.workspaceId));
}
export function boundsEqual(a?: readonly number[], b?: readonly number[], tolerance = 0.001): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((value, i) => Math.abs(value - b[i]!) < tolerance));
}
export function geographyBounds(id: string): Bounds | undefined {
  const geography = GEOGRAPHIES.find(g => g.id === id);
  if (!geography) return undefined;
  const b = geography.bounds;
  return b ? [b.west, b.south, b.east, b.north] : [geography.lng - 0.42, geography.lat - 0.24, geography.lng + 0.42, geography.lat + 0.24];
}
export function filterPoints(dataset: HeatDataset | null, search = "", confidence = "all"): HeatPoint[] {
  const query = search.trim().toLocaleLowerCase();
  const points = (dataset?.points ?? []).filter(point => point.label.toLocaleLowerCase().includes(query) && (confidence !== "high" || point.confidence === "high"));
  // A numeric order across incompatible reports implies a ranking that the evidence cannot support.
  return points.sort(canRank(points, dataset?.layer) ? (a, b) => (b.score ?? -1) - (a.score ?? -1) || a.label.localeCompare(b.label) : (a, b) => a.label.localeCompare(b.label));
}
export function canRank(points: readonly HeatPoint[], layer?: LayerId): boolean {
  if (!points.length) return false;
  if (layer === "events" && points.every(point => !point.comparison)) return true;
  const keys = new Set(points.map(point => point.comparison?.key));
  return keys.size === 1 && points.every(point => point.comparison?.eligible === true && point.comparison.key !== null);
}
export function summarize(dataset: HeatDataset, points: HeatPoint[]): HeatSummary {
  const additive = dataset.layer === "events" || (dataset.layer === "tickets" && new Set(points.map(point => point.unit)).size <= 1 && new Set(points.map(point => point.metricDefinition ?? "unspecified")).size <= 1);
  const values = points.flatMap(point => point.value === null ? [] : [point.value]);
  const strongest = canRank(points, dataset.layer) ? [...points].filter(point => point.score !== null).sort((a, b) => b.score! - a.score!)[0] : undefined;
  return { ...dataset.summary, visibleMarkets: points.length, totalValue: additive && values.length ? values.reduce((a, b) => a + b, 0) : null,
    strongestMarket: strongest?.label ?? null, lastObservedAt: points.length ? points.map(p => p.observedAt).sort().at(-1)! : null,
    // Suppression is a property of the authorized query; do not invent a per-filter allocation.
    suppressedCount: dataset.summary.suppressedCount };
}

export interface SavedView { version: 2; id: string; name: string; savedAt: string; view: HeatViewState; ownerId?: string }
export interface SavedEvent { id: string; label: string; mode: "demo" | "live"; savedAt: string; event: HeatPoint["event"]; lat?: number; lng?: number; observedAt?: string; sourceIds?: string[] }
export interface PlanScope { mode: "demo" | "live"; ownerId?: string; workspaceId?: string; subjectType?: string; subjectId?: string }
export interface PlanStop { id: string; label: string; lat: number; lng: number; addedAt: string; note: string; targetDate: string; venueCapacity: number | null }
export interface PlanConstraints { startDate: string; endDate: string; targetCapacity: number | null; budget: number | null; maxLegMiles: number | null; notes: string }
export interface MarketPlan { version: 2; id: string; name: string; scopeKey: string; scope: PlanScope; updatedAt: string; stops: PlanStop[]; constraints: PlanConstraints }
export interface ResolvedStop extends PlanStop { status: "available" | "outside_current_query"; evidence: HeatPoint | null }
export const PLAN_LIMIT = 8;
export const COMPARE_LIMIT = 5;
export const STORAGE_KEYS = { views: "heat.saved-views.v2", plans: "heat.market-plans.v2", events: "heat.saved-events.v2" } as const;
export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
export function readStored<T>(storage: StorageLike | undefined, key: string, validate: (value: unknown) => value is T): T[] {
  try { const values: unknown = JSON.parse(storage?.getItem(key) ?? "[]"); return Array.isArray(values) ? values.filter(validate) : []; } catch { return []; }
}
export function writeStored(storage: StorageLike | undefined, key: string, values: unknown): boolean {
  try { if (!storage) return false; storage.setItem(key, JSON.stringify(values)); return true; } catch { return false; }
}
export function isSavedView(value: unknown): value is SavedView {
  if (!value || typeof value !== "object") return false;
  const item = value as SavedView;
  return item.version === 2 && typeof item.id === "string" && typeof item.name === "string" && typeof item.savedAt === "string" && !!item.view && item.view.version === 2;
}
export function isSavedEvent(value: unknown): value is SavedEvent {
  if (!value || typeof value !== "object") return false;
  const item = value as SavedEvent;
  return typeof item.id === "string" && typeof item.label === "string" && ["demo", "live"].includes(item.mode) && typeof item.savedAt === "string" &&
    (item.lat === undefined || (Number.isFinite(item.lat) && Math.abs(item.lat) <= 85)) && (item.lng === undefined || (Number.isFinite(item.lng) && Math.abs(item.lng) <= 180));
}
export function savedEventPoint(item: SavedEvent): HeatPoint | null {
  if (item.lat === undefined || item.lng === undefined || !item.event) return null;
  return { id: item.id, label: item.label, lat: item.lat, lng: item.lng, value: null, score: null, unit: "events", confidence: "unavailable", freshness: "stale",
    observedAt: item.observedAt ?? item.savedAt, sampleSize: null, trendPct: null, metrics: {}, sourceIds: item.sourceIds ?? [], event: item.event,
    reasons: ["Saved listing is outside the current upcoming map response. Its index is unavailable; event details refresh independently when opened.", "Confirm current event status and logistics before making plans."] };
}
export function isMarketPlan(value: unknown): value is MarketPlan {
  if (!value || typeof value !== "object") return false;
  const item = value as MarketPlan;
  return item.version === 2 && typeof item.id === "string" && typeof item.name === "string" && typeof item.scopeKey === "string" && !!item.scope && !!item.constraints &&
    Array.isArray(item.stops) && item.stops.length <= PLAN_LIMIT && item.stops.every(stop => typeof stop.id === "string" && typeof stop.label === "string" &&
      Number.isFinite(stop.lat) && Math.abs(stop.lat) <= 85 && Number.isFinite(stop.lng) && Math.abs(stop.lng) <= 180 && typeof stop.note === "string");
}
export function sanitizeSavedView(view: HeatViewState): HeatViewState {
  const value = { ...view };
  if (value.layer === "events" || value.mode === "demo") { delete value.workspaceId; delete value.subjectType; delete value.subjectId; }
  return parseHeatView(serializeHeatView(value));
}
export function newPlan(view: ViewState, id: string, now = new Date().toISOString(), ownerId?: string): MarketPlan {
  const scope: PlanScope = view.mode === "demo" ? { mode: "demo" } : { mode: view.mode, ...(ownerId ? { ownerId } : {}), ...(view.workspaceId ? { workspaceId: view.workspaceId } : {}), ...(view.subjectType ? { subjectType: view.subjectType } : {}), ...(view.subjectId ? { subjectId: view.subjectId } : {}) };
  return { version: 2, id, name: "Market plan", scopeKey: scopeKey(view, ownerId), scope, updatedAt: now, stops: [], constraints: { startDate: "", endDate: "", targetCapacity: null, budget: null, maxLegMiles: null, notes: "" } };
}
export function addPlanStop(plan: MarketPlan, point: HeatPoint, now = new Date().toISOString()): { plan: MarketPlan; error: string | null } {
  if (point.event) return { plan, error: "Market plans contain cities. Save this event from its detail card instead." };
  if (plan.stops.some(stop => stop.id === point.id)) return { plan, error: null };
  if (plan.stops.length >= PLAN_LIMIT) return { plan, error: `This plan has ${PLAN_LIMIT} stops. Remove a stop before adding another market.` };
  return { plan: { ...plan, updatedAt: now, stops: [...plan.stops, { id: point.id, label: point.label, lat: point.lat, lng: point.lng, addedAt: now, note: "", targetDate: "", venueCapacity: null }] }, error: null };
}
export function movePlanStop(plan: MarketPlan, id: string, delta: -1 | 1): MarketPlan {
  const stops = [...plan.stops], from = stops.findIndex(stop => stop.id === id), to = from + delta;
  if (from < 0 || to < 0 || to >= stops.length) return plan;
  [stops[from], stops[to]] = [stops[to]!, stops[from]!];
  return { ...plan, stops, updatedAt: new Date().toISOString() };
}
export function resolvePlanStops(plan: MarketPlan, dataset: HeatDataset | null): ResolvedStop[] {
  return plan.stops.map(stop => { const evidence = dataset?.points.find(point => point.id === stop.id && !point.event) ?? null; return { ...stop, evidence, status: evidence ? "available" : "outside_current_query" }; });
}
export function straightLineMiles(points: readonly Pick<HeatPoint, "lat" | "lng">[]): number {
  const rad = (n: number) => n * Math.PI / 180;
  return points.slice(1).reduce((total, point, index) => {
    const previous = points[index]!;
    const a = Math.sin(rad(point.lat - previous.lat) / 2) ** 2 + Math.cos(rad(previous.lat)) * Math.cos(rad(point.lat)) * Math.sin(rad(point.lng - previous.lng) / 2) ** 2;
    return total + 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }, 0);
}
export function observationExport(dataset: HeatDataset, points: HeatPoint[], view: ViewState, now = new Date().toISOString()) {
  return { schemaVersion: "heat.observations.v2", exportedAt: now, scope: { task: view.task, mode: view.mode, layer: view.layer, period: view.period,
    workspaceId: view.workspaceId ?? null, subjectType: view.subjectType ?? null, subjectId: view.subjectId ?? null, resultBounds: view.resultBounds ?? null,
    filter: { search: view.search ?? "", confidence: view.confidence ?? "all" }, summaryBasis: "Filtered points; suppression remains the full authorized query count", coverageBasis: "Full authorized query coverage; filters do not reclassify missing or suppressed regions" },
    dataset: { ...dataset, points, sources: dataset.sources.filter(source => points.some(point => point.sourceIds.includes(source.id))), summary: summarize(dataset, points),
      ...(dataset.comparison ? { comparison: { ...dataset.comparison, eligible: canRank(points, dataset.layer), groups: dataset.comparison.groups.map(group => ({ ...group, pointIds: group.pointIds.filter(id => points.some(point => point.id === id)) })).filter(group => group.pointIds.length > 0) } } : {}) } };
}
export function planExport(plan: MarketPlan, dataset: HeatDataset | null, now = new Date().toISOString()) {
  return { schemaVersion: "heat.market-plan.v2", exportedAt: now, plan: { ...plan, stops: resolvePlanStops(plan, dataset).map((stop, index) => ({ order: index + 1, ...stop })) },
    evidenceContext: dataset ? { layer: dataset.layer, period: dataset.period, mode: dataset.mode, modelVersion: dataset.modelVersion, generatedAt: dataset.generatedAt } : null,
    route: { kind: "straight-line-sketch", distanceMiles: Math.round(straightLineMiles(plan.stops)), drivingDistance: null, venueAvailability: null, costEstimate: null },
    caveats: ["City stops and notes are saved on this device for the declared scope.", "Unresolved stops remain in order. Reopen their authorized source query to refresh evidence.", "Distance is straight-line, not a road route; costs and venue availability are unverified."] };
}
function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  // Spreadsheet consumers must not execute user notes or provider labels as formulas.
  if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
export function toCSV(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
  return [keys.map(csvCell).join(","), ...rows.map(row => keys.map(key => csvCell(row[key])).join(","))].join("\r\n");
}
export function observationsCSV(dataset: HeatDataset, points: HeatPoint[], view?: ViewState, basis: "filtered" | "comparison" = "filtered"): string {
  return toCSV(points.map(point => ({ id: point.id, label: point.label, layer: dataset.layer, mode: dataset.mode, value: point.value, unit: point.unit, score: point.score,
    scopeBasis: basis === "comparison" ? "Explicitly selected comparison markets" : "Filtered query results", workspaceId: view?.workspaceId, subjectType: view?.subjectType, subjectId: view?.subjectId, resultBounds: view?.resultBounds,
    resultFilter: basis === "filtered" ? view?.search ?? "" : "Explicit selection", confidenceFilter: basis === "filtered" ? view?.confidence ?? "all" : "Explicit selection",
    confidence: point.confidence, freshness: point.freshness, measuredStart: point.periodStart, measuredEnd: point.periodEnd,
    sourceObservedAt: point.provenance?.sourceObservedAt ?? point.observedAt, sourceSyncedAt: point.provenance?.sourceSyncedAt, scoreCalculatedAt: point.provenance?.scoreCalculatedAt,
    modelVersion: point.provenance?.scoreModelVersion ?? dataset.modelVersion, metricDefinition: point.metricDefinition, sourceIds: point.sourceIds,
    comparisonEligible: point.comparison?.eligible ?? null, comparisonKey: point.comparison?.key ?? null, reasons: point.reasons, metrics: point.metrics })));
}
export function planCSV(plan: MarketPlan, dataset: HeatDataset | null): string {
  return toCSV(resolvePlanStops(plan, dataset).map((stop, index) => ({ order: index + 1, market: stop.label, geographyId: stop.id, status: stop.status, targetDate: stop.targetDate,
    venueCapacity: stop.venueCapacity, note: stop.note, score: stop.evidence?.score ?? null, unit: stop.evidence?.unit ?? null, confidence: stop.evidence?.confidence ?? "unavailable",
    measuredStart: stop.evidence?.periodStart, measuredEnd: stop.evidence?.periodEnd, workspaceId: plan.scope.workspaceId, subjectId: plan.scope.subjectId,
    targetCapacity: plan.constraints.targetCapacity, budgetUSD: plan.constraints.budget, planStart: plan.constraints.startDate, planEnd: plan.constraints.endDate,
    maxStraightLineLegMiles: plan.constraints.maxLegMiles, drivingDistance: "Unavailable", venueAvailability: "Unverified", costEstimate: "Unavailable" })));
}
