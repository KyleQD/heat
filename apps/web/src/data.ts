import { createDemoDataset, VIEWPORT_LIMITS, type EventEvidence, type Geography, type HeatDataset, type Period } from "@heat/intelligence";
import { HeatClientError, heatTransportError, readHeatError } from "@heat/widget";
import { summarize, type ViewState } from "./model";

export interface WorkspaceSubject { subjectType: "artist" | "event" | "venue" | "market"; subjectId: string; label: string }
export interface Workspace { id: string; name: string; role: string; subjects: WorkspaceSubject[] }
export interface SourceConnection {
  connectorId: string; sourceId: string; label: string;
  status: "configured" | "connected" | "syncing" | "partial" | "authorization_expired" | "error" | "revoked" | "not_connected";
  lastAttemptAt: string | null; lastSuccessfulSyncAt: string | null; watermarkAt: string | null; coverageStatus: string;
  counts: { received: number; accepted: number; unresolved: number }; errorCode: string | null; recoveryAction: string | null;
}
export const connectionLabels: Record<SourceConnection["status"], string> = {
  configured: "Configured · awaiting data", connected: "Connected", syncing: "Sync in progress", partial: "Partial import", authorization_expired: "Authorization expired",
  error: "Needs attention", revoked: "Disconnected", not_connected: "Not connected",
};
const apiBase = () => import.meta.env.VITE_HEAT_API_BASE ?? "";

async function requestJSON(path: string, signal: AbortSignal, init: RequestInit = {}): Promise<unknown> {
  let response: Response;
  try { response = await fetch(`${apiBase()}${path}`, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), credentials: "same-origin", redirect: "error", headers: { Accept: "application/json", ...init.headers }, cache: "no-store" }); }
  catch (error) { throw heatTransportError(error); }
  if (!response.ok) throw await readHeatError(response);
  if (response.status === 204) return null;
  if (!response.headers.get("content-type")?.includes("application/json")) throw new HeatClientError("INTELLIGENCE_NOT_READY", "The live HEAT service is not connected at this address. Review the source setup or explore sample data.", 503);
  return response.json();
}

export async function loadDataset(view: ViewState, signal: AbortSignal): Promise<HeatDataset> {
  const bbox = view.resultBounds;
  if (view.mode === "demo") {
    const data = createDemoDataset({ layer: view.layer, period: view.period });
    if (!bbox) return data;
    const points = data.points.filter(point => point.lng >= bbox[0] && point.lng <= bbox[2] && point.lat >= bbox[1] && point.lat <= bbox[3]);
    return { ...data, points, summary: summarize(data, points) };
  }
  if (view.layer !== "events" && !view.workspaceId) throw new HeatClientError("WORKSPACE_REQUIRED", "Choose an authorized workspace and subject to view private analytics.", 409);
  if (view.layer !== "events" && !view.subjectType) throw new HeatClientError("SUBJECT_TYPE_REQUIRED", "Choose an artist, event, venue, or market scope.", 409);
  const q = new URLSearchParams({ layer: view.layer, period: view.period });
  if (view.layer !== "events") {
    q.set("workspaceId", view.workspaceId!); q.set("subjectType", view.subjectType!);
    if (view.subjectId) q.set("subjectId", view.subjectId);
  }
  if (bbox) {
    if (view.layer === "events" && (bbox[2] - bbox[0] > VIEWPORT_LIMITS.eventsLongitudeSpan || bbox[3] - bbox[1] > VIEWPORT_LIMITS.eventsLatitudeSpan))
      throw new HeatClientError("QUERY_TOO_BROAD", "Zoom in to a city or region, then update the results for this area.", 422);
    q.set("bbox", bbox.map(n => n.toFixed(5)).join(","));
  }
  if (view.zoom !== undefined) q.set("zoom", String(view.zoom));
  let data: unknown;
  const endpoint = import.meta.env.VITE_HEAT_MAP_ENDPOINT;
  if (endpoint) {
    let response: Response;
    try { response = await fetch(`${endpoint}?${q}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), credentials: "same-origin", redirect: "error", headers: { Accept: "application/json" }, cache: "no-store" }); }
    catch (error) { throw heatTransportError(error); }
    if (!response.ok) throw await readHeatError(response);
    if (!response.headers.get("content-type")?.includes("application/json")) throw new HeatClientError("INTELLIGENCE_NOT_READY", "The live HEAT service is not connected at this address.", 503);
    data = await response.json();
  } else data = await requestJSON(`/v1/intelligence/map?${q}`, signal);
  if (!isHeatDataset(data, view)) throw new HeatClientError("INVALID_RESPONSE", "This source returned an unsupported map response. Refresh the view to try again.", 502);
  return data;
}

export function isHeatDataset(value: unknown, view: Pick<ViewState, "layer" | "period">): value is HeatDataset {
  if (!value || typeof value !== "object") return false;
  const d = value as HeatDataset;
  return d.mode === "live" && d.layer === view.layer && d.period === view.period && Array.isArray(d.points) && d.points.length <= 2000 &&
    Array.isArray(d.sources) && d.sources.every(s => s && typeof s.id === "string" && typeof s.label === "string" && typeof s.status === "string") &&
    Array.isArray(d.notices) && d.notices.every(n => typeof n === "string") && !!d.summary && typeof d.modelVersion === "string" &&
    d.points.every(p => p && typeof p.id === "string" && typeof p.label === "string" && typeof p.unit === "string" && Number.isFinite(Date.parse(p.observedAt)) &&
      (!p.periodStart || Number.isFinite(Date.parse(p.periodStart))) && (!p.periodEnd || Number.isFinite(Date.parse(p.periodEnd))) &&
      ["high", "medium", "low", "unavailable"].includes(p.confidence) && ["fresh", "stale"].includes(p.freshness) && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180 &&
      (p.value === null || Number.isFinite(p.value)) && (p.score === null || (Number.isFinite(p.score) && p.score >= 0 && p.score <= 100)) && (p.trendPct === null || Number.isFinite(p.trendPct)) &&
      p.metrics && typeof p.metrics === "object" && Object.values(p.metrics).every(v => v === null || Number.isFinite(v)) && Array.isArray(p.reasons) && p.reasons.every(r => typeof r === "string") && Array.isArray(p.sourceIds));
}
export async function loadWorkspaces(signal: AbortSignal): Promise<{ userId: string; workspaces: Workspace[] }> {
  const data = await requestJSON("/v1/intelligence/workspaces", signal) as { userId?: string; workspaces?: Workspace[] };
  if (typeof data.userId !== "string" || !Array.isArray(data.workspaces) || !data.workspaces.every(w => typeof w.id === "string" && typeof w.name === "string" && Array.isArray(w.subjects))) throw new HeatClientError("INVALID_RESPONSE", "Workspace choices could not be loaded. Try again.", 502);
  return { userId: data.userId, workspaces: data.workspaces };
}
export async function loadConnections(workspaceId: string, signal: AbortSignal): Promise<SourceConnection[]> {
  const data = await requestJSON(`/v1/intelligence/connections?${new URLSearchParams({ workspaceId })}`, signal) as { connections?: SourceConnection[] };
  if (!Array.isArray(data.connections)) throw new HeatClientError("INVALID_RESPONSE", "Connection health could not be loaded.", 502);
  return data.connections;
}
export async function setEventStar(id: string, saved: boolean, signal: AbortSignal): Promise<void> {
  await requestJSON(`/v1/events/${encodeURIComponent(id)}/star`, signal, { method: saved ? "PUT" : "DELETE" });
}
export interface PublicEventDetail {
  id: string; title: string; description: string | null; status: string; startsAt: string | null; endsAt: string | null; localDate?: string | null;
  startsAtPrecision: EventEvidence["timePrecision"]; timezone: string; ticketUrl: string | null; priceMin: number | null; priceMax: number | null; currency: string | null; ageRestriction: string | null;
  venue: { name: string | null; address: string | null } | null; routeDestination: { lat: number; lng: number }; canEdit: boolean;
}
export async function loadEventDetail(id: string, signal: AbortSignal): Promise<PublicEventDetail> {
  const data = await requestJSON(`/v1/events/${encodeURIComponent(id)}`, signal) as PublicEventDetail;
  if (!data || data.id !== id || typeof data.title !== "string" || !["exact", "date_only", "time_tbd", "date_tbd"].includes(data.startsAtPrecision)) throw new HeatClientError("INVALID_RESPONSE", "Event details could not be verified. Use the published listing to confirm logistics.", 502);
  return data;
}
export async function loadGeographies(query: string, signal: AbortSignal): Promise<Geography[]> {
  const data = await requestJSON(`/v1/intelligence/geographies?${new URLSearchParams({ q: query })}`, signal) as { geographies?: Geography[] };
  if (!Array.isArray(data.geographies)) throw new HeatClientError("INVALID_RESPONSE", "Supported places could not be loaded.", 502);
  return data.geographies;
}
export async function changeConnection(workspaceId: string, connectorId: string, action: "revoke" | "sync", signal: AbortSignal): Promise<void> {
  await requestJSON(`/v1/intelligence/connections/${encodeURIComponent(connectorId)}${action === "sync" ? "/sync" : ""}?${new URLSearchParams({ workspaceId })}`, signal, { method: action === "sync" ? "POST" : "DELETE" });
}
export function safeDestination(raw: string | null | undefined, origin = window.location.origin): string | null {
  if (!raw) return null;
  try { const url = new URL(raw, origin); return !url.username && !url.password && (url.protocol === "https:" || (url.protocol === "http:" && url.origin === origin)) ? url.toString() : null; }
  catch { return null; }
}
export const hostSignInURL = () => safeDestination(import.meta.env.VITE_HEAT_HOST_SIGN_IN_URL);
export const sourceSettingsURL = () => safeDestination(import.meta.env.VITE_HEAT_SOURCE_SETTINGS_URL);
export function measuredPeriod(start?: string | null, end?: string | null): string {
  if (!start || !end || !Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end))) return "Measured interval unavailable";
  const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  return `${format.format(new Date(start))} – ${format.format(new Date(end))} UTC`;
}
export function eventSchedule(event?: EventEvidence): { date: string; time: string } {
  if (!event || event.timePrecision === "date_tbd") return { date: "Date to be announced", time: "Check the organizer’s listing before traveling." };
  if (event.timePrecision !== "exact" || !event.startsAt) {
    const date = event.localDate && /^\d{4}-\d{2}-\d{2}$/.test(event.localDate) ? new Date(`${event.localDate}T12:00:00Z`) : null;
    return { date: date ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date) : "Date to be announced", time: "Time to be announced" };
  }
  try {
    const date = new Date(event.startsAt);
    return { date: new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: event.timezone }).format(date),
      time: new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: event.timezone }).format(date) };
  } catch { return { date: "Event date needs verification", time: "Check the organizer’s listing." }; }
}
export const periodLabel: Record<Period, string> = { "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
export const compactNumber = (value: number | null | undefined): string => value == null ? "—" : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
export const fullNumber = (value: number | null | undefined): string => value == null ? "Unavailable" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
export function relativeTime(date?: string | null): string {
  if (!date) return "Not reported";
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000));
  if (!Number.isFinite(mins)) return "Unknown update time";
  if (mins < 1) return "Less than a minute ago";
  if (mins < 60) return `${mins} minutes ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)} hours ago`;
  return `${Math.floor(mins / 1440)} days ago`;
}
export function absoluteTime(date?: string | null): string {
  if (!date || !Number.isFinite(Date.parse(date))) return "Not reported";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(date)) + " UTC";
}
export function downloadFile(content: string, name: string, type = "application/json"): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
