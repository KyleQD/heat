import { z } from "zod";
import { GEOGRAPHIES, LAYER_IDS, METRICS, PERIODS } from "@heat/intelligence";
import { invalidRequest } from "../../lib/errors.js";

const identifier = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const timestamp = z.string().datetime({ offset: true });
const privateCityIds = new Set(GEOGRAPHIES.filter((g) => g.kind === "city").map((g) => g.id));
const DAY = 86_400_000;

export interface Bounds { west: number; south: number; east: number; north: number }
export const DEFAULT_EVENT_BOUNDS: Bounds = { west: -115.40, south: 35.95, east: -114.90, north: 36.40 };

export const mapQuerySchema = z.object({
  layer: z.enum(LAYER_IDS).default("events"),
  period: z.enum(PERIODS).default("7d"),
  workspaceId: z.string().uuid().optional(),
  subjectId: identifier.optional(),
  subjectType: z.enum(["artist", "event", "venue", "market"]).optional(),
  bbox: z.string().max(150).optional(),
  zoom: z.coerce.number().finite().min(0).max(22).default(10),
}).strict();

export type IntelligenceMapQuery = z.infer<typeof mapQuerySchema>;

export function parseBounds(value: string | undefined): Bounds | undefined {
  if (value === undefined) return undefined;
  const pieces = value.split(",");
  if (pieces.length !== 4 || pieces.some((v) => !v.trim())) throw invalidRequest("bbox must be west,south,east,north");
  const [west, south, east, north] = pieces.map(Number) as [number, number, number, number];
  if (![west, south, east, north].every(Number.isFinite) || west < -180 || east > 180 || south < -85 || north > 85 || west >= east || south >= north) {
    throw invalidRequest("bbox must contain ordered finite coordinates within supported map bounds");
  }
  if (east - west > 100 || north - south > 65) throw invalidRequest("bbox too large; choose a continent or smaller area");
  return { west, south, east, north };
}

/** Requests contain aggregate city statistics only, never user IDs or arbitrary coordinates. */
export const observationInputSchema = z.object({
  sourceRecordId: identifier,
  metric: z.enum(METRICS),
  subjectType: z.enum(["artist", "event", "venue", "market"]),
  subjectId: identifier,
  geographyId: z.string().refine((value) => privateCityIds.has(value), "Unknown or non-city geographyId"),
  periodStart: timestamp,
  periodEnd: timestamp,
  observedAt: timestamp,
  value: z.number().finite().int().min(0).max(1_000_000_000),
  sampleSize: z.number().finite().int().min(0).max(1_000_000_000).nullable(),
  evidence: z.enum(["observed", "reported", "estimated"]),
}).strict();

export const ingestSchema = z.object({
  workspaceId: z.string().uuid(),
  sourceId: z.string().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/),
  observations: z.array(observationInputSchema).min(1).max(500),
}).strict();

export type ObservationInput = z.infer<typeof observationInputSchema>;
export type IngestBatch = z.infer<typeof ingestSchema>;

export function validateObservationTimes(batch: IngestBatch, now: Date): void {
  const sourceKeys = new Set<string>();
  const naturalKeys = new Set<string>();
  for (const row of batch.observations) {
    const start = Date.parse(row.periodStart);
    const end = Date.parse(row.periodEnd);
    const observed = Date.parse(row.observedAt);
    if (![start, end, observed].every(Number.isFinite) || start >= end || end > observed || observed > now.getTime() || end > now.getTime()) {
      throw invalidRequest("Observation windows must be ordered, completed, and not in the future");
    }
    if (end - start > 31 * DAY || start < now.getTime() - 400 * DAY) {
      throw invalidRequest("Observation windows must be at most 31 days and within 400 days of ingestion");
    }
    // Fixed UTC periods prevent callers from probing arbitrary sub-hour location windows.
    if (row.metric === "presence" && (start % 3_600_000 !== 0 || end % 3_600_000 !== 0 || end - start !== 3_600_000)) {
      throw invalidRequest("Presence requires exactly one completed UTC hour bucket");
    }
    if ((row.metric === "listeners" || row.metric === "presence") && row.sampleSize == null) {
      throw invalidRequest("Listener and presence aggregates require a sampleSize");
    }
    const naturalKey = [row.metric, row.subjectType, row.subjectId, row.geographyId, start, end].join("|");
    if (sourceKeys.has(row.sourceRecordId) || naturalKeys.has(naturalKey)) throw invalidRequest("A batch may include each source record and aggregate window only once");
    sourceKeys.add(row.sourceRecordId);
    naturalKeys.add(naturalKey);
  }
}

export function periodDuration(period: IntelligenceMapQuery["period"]): number {
  return period === "24h" ? DAY : period === "7d" ? 7 * DAY : 30 * DAY;
}
