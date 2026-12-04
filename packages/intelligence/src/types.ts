export const LAYER_IDS = [
  "events",
  "tickets",
  "listeners",
  "momentum",
  "opportunity",
  "presence",
] as const;
export type LayerId = (typeof LAYER_IDS)[number];
export const PERIODS = ["24h", "7d", "30d"] as const;
export type Period = (typeof PERIODS)[number];
export const METRICS = [
  "listeners",
  "streams",
  "views",
  "tickets_sold",
  "ticket_capacity",
  "event_interest",
  "verified_attendance",
  "presence",
] as const;
export type Metric = (typeof METRICS)[number];
export type EvidenceType = "observed" | "reported" | "estimated";
export type SubjectType = "artist" | "event" | "venue" | "market";
export type Confidence = "high" | "medium" | "low" | "unavailable";
export type Freshness = "fresh" | "stale";
export type MeasurementKind =
  "listing" | "flow" | "cohort" | "stock" | "index" | "change";
export interface InventoryCoverage {
  kind: "total" | "allocation";
  id: string;
}
export interface ComparisonEvidence {
  eligible: boolean;
  key: string | null;
  reasons: string[];
  components: string[];
}
export interface EventEvidence {
  id: string;
  startsAt: string | null;
  endsAt: string | null;
  localDate: string | null;
  timePrecision: "exact" | "time_tbd" | "date_tbd" | "date_only";
  timezone: string;
  status: string;
  venueId: string | null;
  venueName: string | null;
  venueAddress: string | null;
  ticketUrl: string | null;
  detailUrl: string | null;
  logisticsStatus?: "published" | "review_pending";
}
export interface EvidenceProvenance {
  sourceObservedAt: string | null;
  sourceSyncedAt: string | null;
  scoreCalculatedAt: string | null;
  scoreModelVersion: string;
  observationIds: string[];
  metricDefinitions: string[];
}
export interface GeographyCoverage {
  geographyId: string;
  status:
    | "measured"
    | "measured_zero"
    | "suppressed"
    | "missing"
    | "unsupported"
    | "unresolved";
  reason: string;
}
export interface DatasetCoverage {
  registryVersion: string;
  geographies: GeographyCoverage[];
  sourceConnected: boolean;
  truncated?: boolean;
  limit?: number;
  bbox?: { west: number; south: number; east: number; north: number };
  periodStart?: string;
  periodEnd?: string;
}
export interface MeasurementDefinition {
  kind: MeasurementKind;
  timeDirection: "future" | "past" | "snapshot";
  periodStart: string;
  periodEnd: string;
  unit: string;
  scoreModelVersion: string;
}

/** Only canonical public city/venue centers belong here; never individual coordinates. */
export interface Geography {
  id: string;
  label: string;
  lat: number;
  lng: number;
  kind: "city" | "metro" | "venue";
  countryCode: string;
  timezone: string;
  parentId?: string;
  version?: string;
  bounds?: { west: number; south: number; east: number; north: number };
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
  metricDefinition?: string;
  coverage?: InventoryCoverage;
  /** Trusted connector configuration, never a browser-supplied authority claim. */
  authorityPriority?: number;
  sourceSyncedAt?: string;
  withdrawnAt?: string | null;
}
export type NormalizedAggregateObservation = AggregateObservation;

export interface HeatSource {
  id: string;
  label: string;
  kind: "native" | "import" | "public" | "demo";
  status: "connected" | "demo" | "unavailable" | "stale";
  metrics: Array<Metric | "events">;
  lastUpdatedAt: string | null;
  attribution: string | null;
  connectionStatus?:
    | "configured"
    | "connected"
    | "syncing"
    | "partial"
    | "authorization_expired"
    | "error"
    | "revoked"
    | "not_connected";
  evidenceFreshness?: Freshness | "unavailable";
  lastAttemptAt?: string | null;
  lastSuccessfulSyncAt?: string | null;
  selectedEvidenceAt?: string | null;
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
  measurementKind?: MeasurementKind;
  timeDirection?: "future" | "past" | "snapshot";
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
  metricDefinition?: string;
  event?: EventEvidence;
  comparison?: ComparisonEvidence;
  provenance?: EvidenceProvenance;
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
  measurement?: MeasurementDefinition;
  coverage?: DatasetCoverage;
  comparison?: {
    eligible: boolean;
    groups: { key: string; pointIds: string[] }[];
    reasons: string[];
  };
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
