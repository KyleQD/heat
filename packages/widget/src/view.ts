import { LAYER_IDS, PERIODS, VIEWPORT_LIMITS, type LayerId, type Period } from "@heat/intelligence";
import type { HeatBounds, HeatMode, HeatTheme } from "./index.js";

export type HeatTask = "discover" | "audience" | "performance";
export type HeatSection = "explore" | "planner" | "saved" | "sources";

/** Selection identifiers are not authorization; every private read remains server checked. */
export interface HeatViewState {
  version: 2;
  task: HeatTask;
  section: HeatSection;
  layer: LayerId;
  period: Period;
  mode: HeatMode;
  theme: HeatTheme;
  /** Camera geography; may be wider than an API query. */
  bbox?: HeatBounds;
  /** Last requested result geography. Panning alone does not change it. */
  resultBounds?: HeatBounds;
  zoom?: number;
  search?: string;
  confidence?: "all" | "high";
  selection?: string;
  workspaceId?: string;
  subjectType?: "artist" | "event" | "venue" | "market";
  subjectId?: string;
  /** A shared private display preset requires the recipient's own workspace. */
  displayPreset?: boolean;
}

const KEYS = ["v", "task", "section", "layer", "period", "mode", "theme", "bbox", "resultBounds", "zoom", "search", "confidence", "selection", "workspaceId", "subjectType", "subjectId", "displayPreset"];
const EMBED_METADATA = ["embed", "size", "allowLocation", "expand"];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function enumValue<T extends string>(value: unknown, options: readonly T[], label: string): T {
  if (typeof value !== "string" || !options.includes(value as T)) throw new TypeError(`Invalid HEAT ${label}`);
  return value as T;
}

function bounds(value: HeatBounds | undefined, query: boolean): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)
    || value[0] < -VIEWPORT_LIMITS.longitude || value[2] > VIEWPORT_LIMITS.longitude || value[1] < -VIEWPORT_LIMITS.latitude || value[3] > VIEWPORT_LIMITS.latitude || value[0] >= value[2] || value[1] >= value[3]
    || (query && (value[2] - value[0] > VIEWPORT_LIMITS.privateLongitudeSpan || value[3] - value[1] > VIEWPORT_LIMITS.privateLatitudeSpan))) throw new TypeError("Invalid HEAT view bounds");
}

function check(view: HeatViewState): void {
  if (view.version !== 2) throw new TypeError("Unsupported HEAT view version");
  const objectKeys = KEYS.map(key => key === "v" ? "version" : key);
  if (Object.keys(view).some(key => !objectKeys.includes(key))) throw new TypeError("Unsupported HEAT view field");
  enumValue(view.task, ["discover", "audience", "performance"], "task");
  enumValue(view.section, ["explore", "planner", "saved", "sources"], "section");
  enumValue(view.layer, LAYER_IDS, "layer"); enumValue(view.period, PERIODS, "period");
  enumValue(view.mode, ["demo", "live"], "mode"); enumValue(view.theme, ["heat", "flow", "tourify"], "theme");
  bounds(view.bbox, false); bounds(view.resultBounds, true);
  if (view.zoom !== undefined && (!Number.isFinite(view.zoom) || view.zoom < VIEWPORT_LIMITS.minZoom || view.zoom > VIEWPORT_LIMITS.maxZoom)) throw new TypeError("Invalid HEAT zoom");
  if (view.search !== undefined && (typeof view.search !== "string" || view.search.length > 120 || /[\u0000-\u001f]/u.test(view.search))) throw new TypeError("Invalid HEAT result filter");
  if (view.confidence !== undefined) enumValue(view.confidence, ["all", "high"], "confidence filter");
  if (view.selection !== undefined && (typeof view.selection !== "string" || !ID.test(view.selection))) throw new TypeError("Invalid HEAT selection");
  if (view.workspaceId !== undefined && !UUID.test(view.workspaceId)) throw new TypeError("Invalid HEAT workspace ID");
  if (view.subjectType !== undefined) enumValue(view.subjectType, ["artist", "event", "venue", "market"], "subject type");
  if (view.subjectId !== undefined && (typeof view.subjectId !== "string" || !ID.test(view.subjectId) || !view.subjectType)) throw new TypeError("A HEAT subject ID requires its type");
  if (view.displayPreset !== undefined && typeof view.displayPreset !== "boolean") throw new TypeError("Invalid HEAT display preset");
}

export function serializeHeatView(view: HeatViewState): URLSearchParams {
  check(view);
  const params = new URLSearchParams({ v: "2", task: view.task, section: view.section, layer: view.layer, period: view.period, mode: view.mode, theme: view.theme });
  for (const key of ["bbox", "resultBounds"] as const) if (view[key]) params.set(key, view[key].join(","));
  for (const key of ["zoom", "search", "confidence", "selection", "workspaceId", "subjectType", "subjectId"] as const) {
    if (view[key] !== undefined) params.set(key, String(view[key]));
  }
  if (view.displayPreset) params.set("displayPreset", "1");
  return params;
}

/** Parse a URL or query. Unknown/duplicate fields fail closed instead of carrying secrets onward. */
export function parseHeatView(input: URL | URLSearchParams | string): HeatViewState {
  const q = input instanceof URLSearchParams ? input : input instanceof URL ? input.searchParams
    : /^[a-z][a-z\d+.-]*:/i.test(input) ? new URL(input).searchParams : new URLSearchParams(input.replace(/^\?/, ""));
  for (const key of new Set(q.keys())) {
    if ((!KEYS.includes(key) && !EMBED_METADATA.includes(key)) || q.getAll(key).length !== 1) throw new TypeError("Invalid or repeated HEAT view field");
  }
  if (q.has("embed") && q.get("embed") !== "1") throw new TypeError("Invalid HEAT embed flag");
  if (q.has("size")) enumValue(q.get("size"), ["compact", "full"], "embed size");
  for (const key of ["allowLocation", "expand"]) if (q.has(key)) enumValue(q.get(key), ["0", "1"], "host capability");
  if (q.has("v") && q.get("v") !== "2") throw new TypeError("Unsupported HEAT view version");
  const layer = enumValue(q.get("layer") ?? "events", LAYER_IDS, "layer");
  const view: HeatViewState = {
    version: 2, task: enumValue(q.get("task") ?? (layer === "events" ? "discover" : layer === "tickets" ? "performance" : "audience"), ["discover", "audience", "performance"], "task"),
    section: enumValue(q.get("section") ?? "explore", ["explore", "planner", "saved", "sources"], "section"),
    layer, period: enumValue(q.get("period") ?? "7d", PERIODS, "period"),
    mode: enumValue(q.get("mode") ?? "live", ["demo", "live"], "mode"),
    theme: enumValue(q.get("theme") ?? "heat", ["heat", "flow", "tourify"], "theme"),
  };
  for (const key of ["bbox", "resultBounds"] as const) {
    const raw = q.get(key);
    if (raw !== null) {
      if (raw.split(",").some(part => !part.trim())) throw new TypeError("Invalid HEAT view bounds");
      view[key] = raw.split(",").map(Number) as unknown as HeatBounds;
    }
  }
  // Previous links used bbox for both camera and query. New v2 links keep them separate.
  if (!q.has("v") && view.bbox && !view.resultBounds) view.resultBounds = view.bbox;
  if (q.has("zoom")) { if (!q.get("zoom")?.trim()) throw new TypeError("Invalid HEAT zoom"); view.zoom = Number(q.get("zoom")); }
  if (q.has("search")) view.search = q.get("search")!;
  if (q.has("confidence")) view.confidence = enumValue(q.get("confidence"), ["all", "high"], "confidence filter");
  if (q.has("selection")) view.selection = q.get("selection")!;
  if (q.has("workspaceId")) view.workspaceId = q.get("workspaceId")!;
  if (q.has("subjectType")) view.subjectType = enumValue(q.get("subjectType"), ["artist", "event", "venue", "market"], "subject type");
  if (q.has("subjectId")) view.subjectId = q.get("subjectId")!;
  if (q.has("displayPreset")) { if (q.get("displayPreset") !== "1") throw new TypeError("Invalid HEAT display preset"); view.displayPreset = true; }
  check(view);
  return view;
}

function cleanDestination(baseURL: string): URL {
  const url = new URL(baseURL);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash) throw new TypeError("Use an approved clean HTTPS HEAT destination");
  return url;
}

export function buildShareURL(baseURL: string, view: HeatViewState, options: { visibility?: "public" | "workspace" } = {}): string {
  check(view);
  const copy = { ...view };
  enumValue(options.visibility ?? "public", ["public", "workspace"], "share visibility");
  if ((options.visibility ?? "public") === "public") {
    delete copy.workspaceId; delete copy.subjectType; delete copy.subjectId;
    if (copy.mode === "live" && copy.layer !== "events") { delete copy.selection; copy.displayPreset = true; }
  } else {
    if (copy.mode === "live" && copy.layer !== "events" && (!copy.workspaceId || !copy.subjectType)) throw new TypeError("Choose a workspace before sharing this private view");
    delete copy.displayPreset;
  }
  const url = cleanDestination(baseURL); url.search = serializeHeatView(copy).toString(); return url.toString();
}

/** The app supplies its trusted destination; URLs from query parameters are never used as redirects. */
export function buildExpandURL(baseURL: string, view: HeatViewState): string {
  const url = cleanDestination(baseURL); url.search = serializeHeatView(view).toString(); return url.toString();
}
