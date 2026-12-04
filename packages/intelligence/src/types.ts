export const LAYER_IDS = ["events", "tickets", "listeners", "momentum", "opportunity", "presence"] as const;
export type LayerId = (typeof LAYER_IDS)[number];
export const PERIODS = ["24h", "7d", "30d"] as const;
export type Period = (typeof PERIODS)[number];
export const METRICS = ["listeners", "streams", "views", "tickets_sold", "ticket_capacity", "event_interest", "verified_attendance", "presence"] as const;
export type Metric = (typeof METRICS)[number];
export type EvidenceType = "observed" | "reported" | "estimated";
export type SubjectType = "artist" | "event" | "venue" | "market";
export type Confidence = "high" | "medium" | "low" | "unavailable";
export type Freshness = "fresh" | "stale";

/** Only canonical public city/venue centers belong here; never individual coordinates. */
export interface Geography {
  id: string;
  label: string;
  lat: number;
  lng: number;
  kind: "city" | "venue";
  countryCode: string;
  timezone: string;
  parentId?: string;
}

/** An aggregate for one source, subject, geography and non-overlapping time window. */
export interface AggregateObservation {
  id: string;
  workspaceId: string;
  sourceId: string;
  sourceRecordId: string;
  metric: Metric;
  subjectType: SubjectType;
  subjectId: string;
  geographyId: string;
  periodStart: string;
  periodEnd: string;
  observedAt: string;
  value: number;
  sampleSize: number | null;
  evidence: EvidenceType;
}
export type NormalizedAggregateObservation = AggregateObservation;

export interface HeatSource {
  id: string;
  label: string;
  kind: "native" | "import" | "public" | "demo";
  status: "connected" | "demo" | "unavailable" | "stale";
  metrics: Metric[];
  lastUpdatedAt: string | null;
  attribution: string | null;
}

export interface HeatLayer {
  id: LayerId;
  label: string;
  description: string;
  unit: string;
  color: string;
  access: "public" | "workspace";
  metrics: Metric[];
  minimumSampleSize: number;
}

export interface HeatPoint {
  id: string;
  label: string;
  lat: number;
  lng: number;
  value: number | null;
  score: number | null;
  unit: string;
  confidence: Confidence;
  freshness: Freshness;
  observedAt: string;
  /** Actual measured bounds for this value; independent of the response generation time. */
  periodStart?: string;
  periodEnd?: string;
  sampleSize: number | null;
  trendPct: number | null;
  reasons: string[];
  metrics: Record<string, number | null>;
  sourceIds: string[];
}

export interface HeatSummary {
  visibleMarkets: number;
  totalValue: number | null;
  unit: string;
  strongestMarket: string | null;
  lastObservedAt: string | null;
  suppressedCount: number;
}

export interface HeatDataset {
  mode: "live" | "demo";
  generatedAt: string;
  layer: LayerId;
  period: Period;
  points: HeatPoint[];
  sources: HeatSource[];
  notices: string[];
  summary: HeatSummary;
  modelVersion: string;
}

export interface BuildHeatDatasetInput {
  observations: readonly AggregateObservation[];
  workspaceId: string;
  layer: LayerId;
  period: Period;
  /** When set, requires subjectType=artist AND this subjectId. */
  artistId?: string;
  subjectType?: SubjectType;
  subjectId?: string;
  asOf?: Date | string;
  mode?: "live" | "demo";
  sources?: readonly HeatSource[];
  geographies?: readonly Geography[];
}

export interface DemoDatasetOptions {
  layer?: LayerId;
  period?: Period;
  asOf?: Date | string;
  artistId?: string;
}

export interface PaceProjection {
  dailyPace: number;
  projectedAdditionalSales: number;
  projectedTotalSales: number;
  daysOfHistory: number;
  model: "linear-current-pace-v1";
  caveat: string;
}

export interface PaceProjectionInput {
  dailySales: readonly { date: string; sold: number }[];
  soldToDate: number;
  capacity: number | null;
  daysUntilEvent: number;
  asOf?: Date | string;
}
