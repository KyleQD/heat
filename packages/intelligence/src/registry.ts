import type { Geography, HeatLayer, LayerId, Metric, Period } from "./types.js";

export const MODEL_VERSION = "heat-intelligence-v2.0.0";
export const GEOGRAPHY_REGISTRY_VERSION = "heat-geographies-v1";
export const DAY_MS = 86_400_000;
export const PERIOD_DAYS: Readonly<Record<Period, number>> = { "24h": 1, "7d": 7, "30d": 30 };
export const PRIVACY_THRESHOLDS = { audience: 20, presence: 50 } as const;
export const FRESHNESS_THRESHOLD_MS: Readonly<Record<Period, number>> = { "24h": 6 * 3_600_000, "7d": 2 * DAY_MS, "30d": 7 * DAY_MS };

export function getFreshnessThresholdMs(period: Period, metric?: Metric): number {
  // A month-long analytics view must not make yesterday's crowd snapshot "fresh".
  return metric === "presence" ? 2 * 3_600_000 : FRESHNESS_THRESHOLD_MS[period];
}

export const LAYERS: readonly HeatLayer[] = [
  { id: "events", label: "Upcoming events", description: "Published events in the upcoming period. Event counts are separate from measured interest.", unit: "events", color: "#ff873f", access: "public", metrics: [], minimumSampleSize: 0, measurementKind: "listing", timeDirection: "future" },
  { id: "tickets", label: "Ticket demand", description: "Source-reported ticket quantities. Inspect the metric definition to distinguish order cohorts from payment completion.", unit: "reported ticket quantity", color: "#ff604f", access: "workspace", metrics: ["tickets_sold", "ticket_capacity"], minimumSampleSize: 0 },
  { id: "listeners", label: "Audience", description: "Reported listener cohorts by market. Plays and video views remain separate metrics.", unit: "source-reported listeners", color: "#a78bfa", access: "workspace", metrics: ["listeners", "streams", "views"], minimumSampleSize: PRIVACY_THRESHOLDS.audience },
  { id: "momentum", label: "Momentum", description: "Change against the preceding comparable period using the same source and measured coverage.", unit: "% change", color: "#f472b6", access: "workspace", metrics: ["tickets_sold", "listeners", "event_interest", "streams", "views"], minimumSampleSize: 0 },
  { id: "opportunity", label: "Tour opportunity", description: "A comparable planning index requires audience, ticket demand and event interest. Partial evidence stays visible without a composite score.", unit: "opportunity index", color: "#e7bd63", access: "workspace", metrics: ["listeners", "streams", "views", "tickets_sold", "event_interest"], minimumSampleSize: 0 },
  { id: "presence", label: "Area activity", description: "Thresholded aggregate activity or verified attendance. No individual locations or travel paths.", unit: "reported aggregate count", color: "#46c9d1", access: "workspace", metrics: ["presence", "verified_attendance"], minimumSampleSize: PRIVACY_THRESHOLDS.presence },
];

/** Public market centers. Private imports accept these cities, never arbitrary coordinates. */
export const GEOGRAPHIES: readonly Geography[] = [
  { id: "us-nv-las-vegas", label: "Las Vegas", lat: 36.1699, lng: -115.1398, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
  { id: "us-ca-los-angeles", label: "Los Angeles", lat: 34.0522, lng: -118.2437, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
  { id: "us-az-phoenix", label: "Phoenix", lat: 33.4484, lng: -112.0740, kind: "city", countryCode: "US", timezone: "America/Phoenix" },
  { id: "us-ca-san-diego", label: "San Diego", lat: 32.7157, lng: -117.1611, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
  { id: "us-co-denver", label: "Denver", lat: 39.7392, lng: -104.9903, kind: "city", countryCode: "US", timezone: "America/Denver" },
  { id: "us-ca-san-francisco", label: "San Francisco", lat: 37.7749, lng: -122.4194, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
  { id: "us-tx-austin", label: "Austin", lat: 30.2672, lng: -97.7431, kind: "city", countryCode: "US", timezone: "America/Chicago" },
  { id: "us-or-portland", label: "Portland", lat: 45.5152, lng: -122.6784, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
  { id: "us-wa-seattle", label: "Seattle", lat: 47.6062, lng: -122.3321, kind: "city", countryCode: "US", timezone: "America/Los_Angeles" },
];

export function getLayer(id: LayerId): HeatLayer {
  const layer = LAYERS.find((candidate) => candidate.id === id);
  if (!layer) throw new Error("Unknown HEAT layer");
  return layer;
}

export function getGeography(id: string): Geography | undefined {
  return GEOGRAPHIES.find((geography) => geography.id === id);
}

/** Fixed anchors make scores stable when the query viewport or comparison set changes. */
export const SCORE_ANCHORS: Readonly<Record<Period, Readonly<Partial<Record<Metric, number>>>>> = {
  "24h": { listeners: 1_200, streams: 8_000, views: 20_000, tickets_sold: 250, event_interest: 500, presence: 500, verified_attendance: 500 },
  "7d": { listeners: 5_000, streams: 40_000, views: 100_000, tickets_sold: 1_500, event_interest: 2_500, presence: 500, verified_attendance: 3_000 },
  "30d": { listeners: 15_000, streams: 150_000, views: 400_000, tickets_sold: 5_000, event_interest: 10_000, presence: 500, verified_attendance: 10_000 },
};
