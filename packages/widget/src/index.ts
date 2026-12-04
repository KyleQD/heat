import { LAYER_IDS, PERIODS, VIEWPORT_LIMITS, type HeatDataset, type LayerId, type Period } from "@heat/intelligence";
import { HeatClientError, heatTransportError, readHeatError } from "./errors.js";
import { parseHeatView, serializeHeatView, type HeatTask, type HeatSection } from "./view.js";
export { HeatClientError, heatErrorFromPayload, heatTransportError, readHeatError, type HeatErrorCode, type HeatRecoveryAction } from "./errors.js";
export { parseHeatView, serializeHeatView, buildShareURL, buildExpandURL, type HeatViewState, type HeatTask, type HeatSection } from "./view.js";

export type { HeatDataset, HeatPoint, HeatLayer, HeatSource, LayerId, Period } from "@heat/intelligence";
export type HeatTheme = "heat" | "flow" | "tourify";
export type HeatMode = "live" | "demo";
export type HeatBounds = readonly [west: number, south: number, east: number, north: number];

export interface HeatMapQuery {
  layer?: LayerId;
  period?: Period;
  bbox?: HeatBounds;
  zoom?: number;
  workspaceId?: string;
  subjectId?: string;
  subjectType?: "artist" | "event" | "venue" | "market";
}

export interface HeatEmbedOptions extends HeatMapQuery {
  theme?: HeatTheme;
  size?: "compact" | "full";
  /** Explicit demo selection is required; live is always the default. */
  mode?: HeatMode;
  task?: HeatTask;
  section?: HeatSection;
  resultBounds?: HeatBounds;
  search?: string;
  confidence?: "all" | "high";
  selection?: string;
  /** Capabilities must be granted deliberately by the host, never inferred from the theme. */
  capabilities?: { location?: boolean; expand?: boolean };
}

const QUERY_KEYS = ["layer", "period", "bbox", "zoom", "workspaceId", "subjectId", "subjectType"] as const;
const EMBED_KEYS = [...QUERY_KEYS, "theme", "size", "mode", "task", "section", "resultBounds", "search", "confidence", "selection", "capabilities"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowedKeys(value: object, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`Unsupported HEAT option: ${key}`);
  }
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], label: string): asserts value is T {
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new TypeError(`Invalid HEAT ${label}`);
}

function safeBaseURL(input: string): URL {
  const url = new URL(input);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new TypeError("HEAT URLs require HTTPS (local development may use HTTP).");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new TypeError("Use a clean HEAT URL without credentials, query parameters or fragments.");
  }
  return url;
}

/** Accept only known map parameters. Unknown fields (including tokens) fail closed. */
export function serializeHeatMapQuery(query: HeatMapQuery = {}): URLSearchParams {
  allowedKeys(query, QUERY_KEYS);
  const layer = query.layer ?? "events", period = query.period ?? "7d";
  enumValue(layer, LAYER_IDS, "layer");
  enumValue(period, PERIODS, "period");
  if (layer === "events" && (query.workspaceId !== undefined || query.subjectId !== undefined || query.subjectType !== undefined)) {
    throw new TypeError("The public event layer does not accept private workspace or subject filters.");
  }
  if (query.subjectId !== undefined && query.subjectType === undefined) throw new TypeError("HEAT subject ID requires its subject type.");
  const params = new URLSearchParams({ layer, period });
  if (query.bbox !== undefined) {
    const b = query.bbox;
    const width = layer === "events" ? VIEWPORT_LIMITS.eventsLongitudeSpan : VIEWPORT_LIMITS.privateLongitudeSpan;
    const height = layer === "events" ? VIEWPORT_LIMITS.eventsLatitudeSpan : VIEWPORT_LIMITS.privateLatitudeSpan;
    if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)
      || b[0] < -VIEWPORT_LIMITS.longitude || b[2] > VIEWPORT_LIMITS.longitude || b[1] < -VIEWPORT_LIMITS.latitude || b[3] > VIEWPORT_LIMITS.latitude || b[0] >= b[2] || b[1] >= b[3]
      || b[2] - b[0] > width || b[3] - b[1] > height) {
      throw new TypeError(`Invalid HEAT bounds; use an ordered region within ${width}° longitude and ${height}° latitude, between ±${VIEWPORT_LIMITS.latitude}° latitude.`);
    }
    params.set("bbox", b.join(","));
  }
  if (query.zoom !== undefined) {
    if (!Number.isFinite(query.zoom) || query.zoom < VIEWPORT_LIMITS.minZoom || query.zoom > VIEWPORT_LIMITS.maxZoom) throw new TypeError("Invalid HEAT zoom");
    params.set("zoom", String(query.zoom));
  }
  if (query.workspaceId !== undefined) {
    if (!UUID.test(query.workspaceId)) throw new TypeError("Invalid HEAT workspace ID");
    params.set("workspaceId", query.workspaceId);
  }
  if (query.subjectId !== undefined) {
    if (typeof query.subjectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(query.subjectId)) {
      throw new TypeError("Invalid HEAT subject ID");
    }
    params.set("subjectId", query.subjectId);
  }
  if (query.subjectType !== undefined) {
    enumValue(query.subjectType, ["artist", "event", "venue", "market"], "subject type");
    params.set("subjectType", query.subjectType);
  }
  return params;
}

/** Server proxy parsing: duplicate and unrecognized query keys are rejected. */
export function parseHeatMapQuery(params: URLSearchParams): HeatMapQuery {
  for (const key of new Set(params.keys())) {
    if (!(QUERY_KEYS as readonly string[]).includes(key) || params.getAll(key).length !== 1) {
      throw new TypeError("Invalid or repeated HEAT query parameter");
    }
  }
  const query: HeatMapQuery = {};
  if (params.has("layer")) query.layer = params.get("layer") as LayerId;
  if (params.has("period")) query.period = params.get("period") as Period;
  if (params.has("workspaceId")) query.workspaceId = params.get("workspaceId")!;
  if (params.has("subjectId")) query.subjectId = params.get("subjectId")!;
  if (params.has("subjectType")) query.subjectType = params.get("subjectType") as HeatMapQuery["subjectType"] & string;
  if (params.has("zoom")) {
    const raw = params.get("zoom")!;
    if (!/^\d{1,2}(?:\.\d+)?$/u.test(raw)) throw new TypeError("Invalid HEAT zoom");
    query.zoom = Number(raw);
  }
  if (params.has("bbox")) {
    const raw = params.get("bbox")!.split(",");
    if (raw.length !== 4 || raw.some(part => !part.trim())) throw new TypeError("Invalid HEAT bounds");
    query.bbox = raw.map(Number) as unknown as HeatBounds;
  }
  serializeHeatMapQuery(query);
  if ((query.layer ?? "events") !== "events" && query.subjectType === undefined) throw new TypeError("Private HEAT maps require a subject type.");
  return query;
}

/** Public URL contains display choices and identifiers only; never auth material. */
export function buildHeatEmbedURL(baseURL: string, options: HeatEmbedOptions = {}): string {
  allowedKeys(options, EMBED_KEYS);
  const { theme = "heat", size = "compact", mode = "live", task, section, resultBounds, search, confidence, selection, capabilities = {}, ...query } = options;
  enumValue(theme, ["heat", "flow", "tourify"], "theme");
  enumValue(size, ["compact", "full"], "size");
  enumValue(mode, ["live", "demo"], "mode");
  if (mode === "live" && (query.layer ?? "events") !== "events" && query.subjectType === undefined) {
    throw new TypeError("Private live HEAT widgets require a subject type.");
  }
  allowedKeys(capabilities, ["location", "expand"]);
  if (Object.values(capabilities).some(value => typeof value !== "boolean")) throw new TypeError("Invalid HEAT host capability");
  const view = parseHeatView(serializeHeatMapQuery(query));
  Object.assign(view, { theme, mode }, task === undefined ? {} : { task }, section === undefined ? {} : { section },
    resultBounds === undefined ? {} : { resultBounds }, search === undefined ? {} : { search },
    confidence === undefined ? {} : { confidence }, selection === undefined ? {} : { selection });
  const url = safeBaseURL(baseURL);
  url.search = serializeHeatView(view).toString();
  url.searchParams.set("embed", "1");
  url.searchParams.set("theme", theme);
  url.searchParams.set("size", size);
  url.searchParams.set("mode", mode);
  url.searchParams.set("allowLocation", capabilities.location === true ? "1" : "0");
  url.searchParams.set("expand", capabilities.expand === false ? "0" : "1");
  return url.toString();
}

export interface HeatWidgetHandle {
  readonly element: HTMLIFrameElement;
  update(options: HeatEmbedOptions): void;
  destroy(): void;
}

/**
 * Framework-independent iframe lifecycle. Private live data must be hosted on
 * the application's own origin behind its authenticated proxy; no bearer is
 * passed via URL, postMessage or a browser-exposed SDK configuration.
 */
export function mountHeatWidget(container: HTMLElement, baseURL: string, options: HeatEmbedOptions = {}): HeatWidgetHandle {
  const frame = container.ownerDocument.createElement("iframe");
  frame.title = "HEAT map";
  frame.loading = "lazy";
  frame.referrerPolicy = "no-referrer";
  // This is a trusted HEAT application frame, not an untrusted HTML sandbox.
  // Permissions are restricted; location must be explicitly delegated by the host.
  frame.style.width = "100%";
  frame.style.border = "0";
  frame.style.display = "block";
  let destroyed = false;
  function update(next: HeatEmbedOptions): void {
    if (destroyed) throw new Error("HEAT widget has been destroyed");
    const url = new URL(buildHeatEmbedURL(baseURL, next));
    if ((next.mode ?? "live") === "live" && (next.layer ?? "events") !== "events"
      && url.origin !== container.ownerDocument.location.origin) {
      throw new TypeError("Private live HEAT widgets require an authenticated same-origin host.");
    }
    frame.setAttribute("allow", `geolocation ${next.capabilities?.location === true ? url.origin : "'none'"}; camera 'none'; microphone 'none'`);
    frame.style.height = next.size === "full" ? "min(80vh, 800px)" : "360px";
    frame.style.minHeight = next.size === "full" ? "480px" : "360px";
    if (frame.src !== url.toString()) frame.src = url.toString();
  }
  update(options);
  container.append(frame);
  return {
    element: frame,
    update,
    destroy() { if (!destroyed) { destroyed = true; frame.remove(); } },
  };
}

export interface HeatClientOptions {
  /** Browser route backed by the host application's session + workspace check. */
  endpoint?: string;
  /** Explicit origin is useful in tests/SSR. It is never forwarded in a query. */
  origin?: string;
  fetch?: typeof globalThis.fetch;
}

/** Shared response guard also used by the integration proxy. No demo fallback. */
export function assertLiveHeatDataset(value: unknown, query: HeatMapQuery): asserts value is HeatDataset {
  if (!value || typeof value !== "object") throw new HeatClientError("INVALID_RESPONSE", "HEAT returned an invalid response.", 502);
  const x = value as Partial<HeatDataset>;
  if (x.mode !== "live" || x.layer !== (query.layer ?? "events") || x.period !== (query.period ?? "7d")
    || !Array.isArray(x.points) || !Array.isArray(x.sources) || !Array.isArray(x.notices)
    || !x.summary || typeof x.summary.visibleMarkets !== "number" || !Number.isFinite(x.summary.visibleMarkets)
    || typeof x.generatedAt !== "string" || !Number.isFinite(Date.parse(x.generatedAt))) {
    throw new HeatClientError("INVALID_RESPONSE", "HEAT returned a different or invalid map.", 502);
  }
  if (x.points.some(p => !p || typeof p.id !== "string" || typeof p.label !== "string"
    || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || p.lat < -90 || p.lat > 90 || p.lng < -180 || p.lng > 180
    || (p.score !== null && (!Number.isFinite(p.score) || p.score < 0 || p.score > 100)))) {
    throw new HeatClientError("INVALID_RESPONSE", "HEAT returned invalid geographic data.", 502);
  }
}

export function createHeatClient(options: HeatClientOptions = {}) {
  const origin = options.origin ?? globalThis.location?.origin;
  if (!origin) throw new TypeError("A host application origin is required.");
  const base = safeBaseURL(origin);
  const endpoint = safeBaseURL(new URL(options.endpoint ?? "/api/heat/map", base).toString());
  if (endpoint.origin !== base.origin) throw new TypeError("Use a same-origin authenticated HEAT proxy.");
  const fetcher = options.fetch ?? globalThis.fetch;
  return {
    async map(query: HeatMapQuery = {}, signal?: AbortSignal): Promise<HeatDataset> {
      const params = serializeHeatMapQuery(query);
      if ((query.layer ?? "events") !== "events" && !query.workspaceId) {
        throw new HeatClientError("WORKSPACE_REQUIRED", "Choose a workspace to view this layer.", 400);
      }
      if ((query.layer ?? "events") !== "events" && !query.subjectType) {
        throw new HeatClientError("SUBJECT_TYPE_REQUIRED", "Choose an artist, event, venue or market scope.", 400);
      }
      const url = new URL(endpoint);
      url.search = params.toString();
      let response: Response;
      try {
        response = await fetcher(url, {
          method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          headers: { Accept: "application/json" }, ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw heatTransportError(error);
      }
      if (!response.ok) throw await readHeatError(response);
      let body: unknown;
      try { body = await response.json(); }
      catch { throw new HeatClientError("INVALID_RESPONSE", "HEAT returned an unsupported response.", 502); }
      assertLiveHeatDataset(body, query);
      return body;
    },
  };
}
