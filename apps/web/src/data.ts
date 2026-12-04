import { createDemoDataset, LAYER_IDS, PERIODS, type HeatDataset, type LayerId, type Period } from "@heat/intelligence";

export interface ViewState {
  layer: LayerId;
  period: Period;
  mode: "demo" | "live";
  theme: "heat" | "flow" | "tourify";
  embed: boolean;
  workspaceId: string | null;
  subjectId: string | null;
  subjectType: "artist" | "event" | "venue" | "market" | null;
}

export function initialView(): ViewState {
  const q = new URLSearchParams(window.location.search);
  const embed = q.get("embed") === "1";
  return {
    layer: LAYER_IDS.includes(q.get("layer") as LayerId) ? q.get("layer") as LayerId : "events",
    period: PERIODS.includes(q.get("period") as Period) ? q.get("period") as Period : "7d",
    mode: q.get("mode") === "demo" || (q.get("mode") !== "live" && !embed && import.meta.env.VITE_HEAT_DEMO === "true") ? "demo" : "live",
    theme: q.get("theme") === "flow" ? "flow" : q.get("theme") === "tourify" ? "tourify" : "heat",
    embed,
    workspaceId: q.get("workspaceId"),
    subjectId: q.get("subjectId"),
    subjectType: ["artist", "event", "venue", "market"].includes(q.get("subjectType") ?? "") ? q.get("subjectType") as ViewState["subjectType"] : null,
  };
}

export function updateViewUrl(view: ViewState): void {
  const url = new URL(window.location.href);
  url.searchParams.set("layer", view.layer);
  url.searchParams.set("period", view.period);
  url.searchParams.set("mode", view.mode);
  // Store display state only. Credentials never belong in links or browser storage.
  for (const key of ["token", "session", "authorization", "apiKey"]) url.searchParams.delete(key);
  window.history.replaceState({}, "", url);
}

export async function loadDataset(view: ViewState, signal: AbortSignal, bbox?: [number, number, number, number], zoom?: number): Promise<HeatDataset> {
  if (view.mode === "demo") {
    const data = createDemoDataset({ layer: view.layer, period: view.period });
    if (!bbox) return data;
    const points = data.points.filter(p => p.lng >= bbox[0] && p.lng <= bbox[2] && p.lat >= bbox[1] && p.lat <= bbox[3]);
    const strongest = [...points].sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0];
    return { ...data, points, summary: { ...data.summary, visibleMarkets: points.length,
      strongestMarket: strongest?.label ?? null,
      totalValue: data.summary.totalValue === null || !points.some(p => p.value !== null) ? null : points.reduce((sum, p) => sum + (p.value ?? 0), 0),
      lastObservedAt: points.length ? points.map(p => p.observedAt).sort().at(-1)! : null,
    } };
  }
  if (view.layer !== "events" && !view.workspaceId) {
    throw new Error("Open HEAT from your Flow or Tourify workspace to view private audience and sales data.");
  }
  const q = new URLSearchParams({ layer: view.layer, period: view.period });
  if (view.layer !== "events") {
    if (view.workspaceId) q.set("workspaceId", view.workspaceId);
    if (!view.subjectType) throw new Error("This workspace link is missing the type of artist, event, venue, or market to display. Reopen HEAT from your workspace.");
    q.set("subjectType", view.subjectType);
    if (view.subjectId) q.set("subjectId", view.subjectId);
  }
  if (bbox) q.set("bbox", bbox.map(n => n.toFixed(5)).join(","));
  if (zoom !== undefined) q.set("zoom", String(zoom));
  if (view.layer === "events" && bbox && (bbox[2] - bbox[0] > 45 || bbox[3] - bbox[1] > 15)) throw new Error("Zoom in to a region or city, then choose Search this area.");
  const base = import.meta.env.VITE_HEAT_API_BASE ?? "";
  const endpoint = import.meta.env.VITE_HEAT_MAP_ENDPOINT ?? `${base}/v1/intelligence/map`;
  const response = await fetch(`${endpoint}?${q}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), credentials: "same-origin", redirect: "error", headers: { Accept: "application/json" }, cache: "no-store" });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("This workspace needs an authorized Flow or Tourify session. Your private analytics stay protected.");
    if (response.status === 503) throw new Error("This data connection is not enabled yet. Your workspace will appear here once its source is connected.");
    if (response.status === 404) throw new Error("The live HEAT service has not been connected to this review app yet.");
    throw new Error("HEAT could not refresh this layer. Please try again.");
  }
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("The live HEAT service has not been connected to this review app yet.");
  const data: unknown = await response.json();
  if (!isHeatDataset(data, view)) throw new Error("This source returned an unsupported map response.");
  return data;
}

function isHeatDataset(value: unknown, view: ViewState): value is HeatDataset {
  if (!value || typeof value !== "object") return false;
  const d = value as HeatDataset;
  return d.mode === "live" && d.layer === view.layer && d.period === view.period && Array.isArray(d.points) && d.points.length <= 2000 &&
    Array.isArray(d.sources) && d.sources.every(s => s && typeof s.id === "string" && typeof s.label === "string" && typeof s.status === "string") &&
    Array.isArray(d.notices) && d.notices.every(n => typeof n === "string") && typeof d.summary === "object" && d.summary !== null &&
    d.points.every(p => p && (!p.periodStart || Number.isFinite(Date.parse(p.periodStart))) && (!p.periodEnd || Number.isFinite(Date.parse(p.periodEnd)))) &&
    d.points.every(p => typeof p.id === "string" && typeof p.label === "string" && typeof p.unit === "string" && typeof p.observedAt === "string" && Number.isFinite(Date.parse(p.observedAt)) && ["high", "medium", "low", "unavailable"].includes(p.confidence) && ["fresh", "stale"].includes(p.freshness) && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180 && (p.value === null || Number.isFinite(p.value)) && (p.score === null || (Number.isFinite(p.score) && p.score >= 0 && p.score <= 100)) && (p.trendPct === null || Number.isFinite(p.trendPct)) && p.metrics && typeof p.metrics === "object" && Array.isArray(p.reasons) && p.reasons.every(r => typeof r === "string") && Array.isArray(p.sourceIds));
}

export function initialBounds(): [number, number, number, number] | undefined {
  const raw = new URLSearchParams(window.location.search).get("bbox");
  if (!raw) return undefined;
  const values = raw.split(",").map(Number);
  if (values.length !== 4 || !values.every(Number.isFinite)) return undefined;
  const [w, s, e, n] = values as [number, number, number, number];
  if (w < -180 || e > 180 || s < -85 || n > 85 || w >= e || s >= n || e - w > 100 || n - s > 65) return undefined;
  return [w, s, e, n];
}

export function initialZoom(): number | undefined {
  const raw = new URLSearchParams(window.location.search).get("zoom");
  if (raw === null || raw.trim() === "") return undefined;
  const zoom = Number(raw);
  return Number.isFinite(zoom) && zoom >= 0 && zoom <= 22 ? zoom : undefined;
}

export function measuredPeriod(start: string, end: string): string {
  const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  return `${format.format(new Date(start))} – ${format.format(new Date(end))} UTC`;
}

export const periodLabel: Record<Period, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
export const compactNumber = (value: number | null): string => value === null ? "—" : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
export const fullNumber = (value: number | null): string => value === null ? "Unavailable" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
export function relativeTime(date: string | null): string {
  if (!date) return "No observations";
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000));
  if (!Number.isFinite(mins)) return "Unknown update time";
  if (mins < 1) return "Just updated";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h ago`;
  return `${Math.floor(mins / 1440)}d ago`;
}

export interface SavedView { id: string; name: string; layer: LayerId; period: Period; mode: "demo" | "live"; savedAt: string }
const SAVED_KEY = "heat.saved-views.v1";
export function readSavedViews(): SavedView[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]");
    if (!Array.isArray(data)) return [];
    return data.filter((v): v is SavedView => v && typeof v.id === "string" && typeof v.name === "string" && LAYER_IDS.includes(v.layer) && PERIODS.includes(v.period) && ["demo", "live"].includes(v.mode)).slice(0, 30);
  } catch { return []; }
}
export function saveViews(views: SavedView[]): boolean {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(views.slice(0, 30))); return true; } catch { return false; }
}
