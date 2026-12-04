import { createHash } from "node:crypto";
import { GEOGRAPHIES, METRIC_DEFINITIONS, type MetricDefinitionId, type Metric, type SubjectType } from "@heat/intelligence";

const DAY = 86_400_000;
const MAX_VALUE = 1_000_000_000;
const MAX_BATCH_ROWS = 500;
const MAX_BATCH_BYTES = 512_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CITY_IDS = new Set(GEOGRAPHIES.filter(city => city.kind === "city").map(city => city.id));
const SOURCE_METRICS: Record<"tourify" | "flow", readonly Metric[]> = {
  tourify: ["tickets_sold", "ticket_capacity", "verified_attendance", "event_interest"],
  flow: ["listeners", "streams", "event_interest", "presence"],
};

export type EventTable = "events" | "events_v2" | "artist_events";
export interface EventReference { table: EventTable; id: string }
export type TicketPaymentStatus = "completed" | "partially_refunded" | "refunded" | "pending" | "failed" | "canceled" | "cancelled";

/** A current ticket_sales row, not a payment event or refund ledger entry. */
export interface TicketSaleRow {
  id: string;
  event_table: EventTable;
  event_id: string;
  quantity: number;
  payment_status: TicketPaymentStatus;
  created_at: string;
  /** The host must supply a verified quantity for partial refunds; money cannot imply it. */
  refunded_quantity?: number;
}

export interface AuthorizedTicketEvent {
  source: EventReference;
  /** Explicitly verified alias/promoted-event mapping, never guessed from equal IDs. */
  canonical: EventReference;
  geographyId: string | null;
  capacity: number | null;
  /** Optional sole reporting owner. Do not list all performers and fan out sales. */
  reportingArtistId?: string;
}

export interface TicketBridgeAuthority {
  workspaceId: string;
  /** Namespaced SOURCE event keys which the caller has verified it may export. */
  allowedEventKeys: readonly string[];
  /** Must agree with the provisioned connector's one subject namespace. */
  subjectType: "event" | "artist";
  subjectIds: readonly string[];
}

export interface CompleteTicketSnapshot {
  /** Only set after every page of this authorized, consistent snapshot was read. */
  complete: true;
  windowStart: string;
  windowEnd: string;
  observedAt: string;
  rows: readonly TicketSaleRow[];
}

export interface NativeAggregateInput {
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
  evidence: "observed" | "reported" | "estimated";
  metricDefinition?: MetricDefinitionId;
  coverage?: InventoryCoverage;
}
export interface InventoryCoverage { kind: "total" | "allocation"; id: string }
export interface NativeAggregateWithdrawal {
  sourceRecordId: string; metric: Metric; subjectType: SubjectType; subjectId: string; geographyId: string;
  periodStart: string; periodEnd: string; observedAt: string; reason: string; coverage?: InventoryCoverage;
}
export interface NativeAggregateBatch {
  workspaceId: string;
  sourceId: "tourify" | "flow";
  observations: NativeAggregateInput[];
  withdrawals?: NativeAggregateWithdrawal[];
}
export interface TicketBridgePlan {
  batches: NativeAggregateBatch[];
  diagnostics: {
    inputRows: number;
    duplicateRows: number;
    excludedUnpaidRows: number;
    missingGeographyEventKeys: string[];
    missingCapacityEventKeys: string[];
    dailySalesObservations: number;
    capacityObservations: number;
  };
}

export class TicketBridgeError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = "TicketBridgeError"; }
}
function invalid(code: string, message: string): never { throw new TicketBridgeError(code, message); }
function identifier(value: unknown): asserts value is string {
  if (typeof value !== "string" || !ID.test(value)) invalid("INVALID_IDENTIFIER", "Use stable non-personal source identifiers.");
}
function count(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_VALUE) invalid("INVALID_COUNT", "Counts must be bounded non-negative integers.");
}
function timestamp(value: string): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    invalid("INVALID_TIME", "Use an explicit ISO timestamp with timezone.");
  }
  const fields = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/u)!;
  const [year, month, day, hour, minute, second] = fields.slice(1).map(Number) as [number, number, number, number, number, number];
  const calendar = new Date(0); calendar.setUTCFullYear(year, month - 1, day); calendar.setUTCHours(hour, minute, second, 0);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day
    || hour > 23 || minute > 59 || second > 59) invalid("INVALID_TIME", "Use a valid calendar date and time.");
  const time = Date.parse(value);
  if (!Number.isFinite(time)) invalid("INVALID_TIME", "Invalid observation time.");
  return time;
}
const iso = (time: number) => new Date(time).toISOString();
const digest = (fields: readonly unknown[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const compareIds = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function eventKey(event: EventReference): string {
  if (!["events", "events_v2", "artist_events"].includes(event.table)) invalid("INVALID_EVENT_TABLE", "An explicit event-table namespace is required.");
  identifier(event.id);
  const key = `${event.table}:${event.id}`;
  identifier(key);
  return key;
}

function netQuantity(row: TicketSaleRow): number {
  count(row.quantity);
  if (row.refunded_quantity !== undefined) {
    count(row.refunded_quantity);
    if (row.refunded_quantity > row.quantity) invalid("INVALID_REFUND", "Refunded quantity exceeds the purchased quantity.");
  }
  switch (row.payment_status) {
    case "completed": return row.quantity - (row.refunded_quantity ?? 0);
    case "partially_refunded":
      if (row.refunded_quantity === undefined || row.refunded_quantity <= 0) invalid("MISSING_REFUND_QUANTITY", "Partial refunds need a verified refunded ticket quantity.");
      return row.quantity - row.refunded_quantity;
    case "refunded":
      if (row.refunded_quantity !== undefined && row.refunded_quantity !== row.quantity) invalid("INVALID_REFUND", "Full refund status conflicts with the refunded quantity.");
      return 0;
    case "pending": case "failed": case "canceled": case "cancelled": return 0;
    default: return invalid("UNKNOWN_PAYMENT_STATUS", "Map unsupported payment states explicitly before exporting.");
  }
}

/**
 * Pure conversion of a complete host-authorized snapshot. No database reads,
 * geocoding, IP lookup, listener inference, network access or clock mutation.
 * Daily counts mean current net paid ticket quantities for orders CREATED in
 * that UTC day; payment-completion timestamps are not available in this shape.
 */
export function buildTicketAggregatePlan(input: {
  authority: TicketBridgeAuthority;
  events: readonly AuthorizedTicketEvent[];
  snapshot: CompleteTicketSnapshot;
  /** Explicit trusted clock makes backfill/revision tests reproducible. */
  now: string;
}): TicketBridgePlan {
  const { authority, events, snapshot } = input;
  if (!UUID.test(authority.workspaceId)) invalid("INVALID_WORKSPACE", "A valid workspace is required.");
  if (authority.subjectType !== "event" && authority.subjectType !== "artist") invalid("INVALID_SUBJECT_TYPE", "Ticket exports require an event or reporting-artist scope.");
  if (snapshot.complete !== true) invalid("INCOMPLETE_SNAPSHOT", "Do not publish partial pages as complete aggregate windows.");
  if (events.length > 500 || snapshot.rows.length > 100_000 || authority.subjectIds.length > 500) invalid("INPUT_TOO_LARGE", "Narrow the authorized event/time slice before exporting.");
  const start = timestamp(snapshot.windowStart), end = timestamp(snapshot.windowEnd);
  const observed = timestamp(snapshot.observedAt), now = timestamp(input.now);
  if (start % DAY !== 0 || end % DAY !== 0 || start >= end || end - start > 31 * DAY
    || end > observed || observed > now || start < now - 400 * DAY) {
    invalid("INVALID_WINDOW", "Use completed UTC day windows, at most 31 days and within 400 days.");
  }
  const allowedEvents = new Set(authority.allowedEventKeys);
  const allowedSubjects = new Set(authority.subjectIds);
  for (const subject of allowedSubjects) identifier(subject);
  const aliases = new Map<string, AuthorizedTicketEvent>();
  const canonicalEvents = new Map<string, AuthorizedTicketEvent>();
  for (const event of events) {
    const sourceKey = eventKey(event.source), canonicalKey = eventKey(event.canonical);
    if (!allowedEvents.has(sourceKey)) invalid("EVENT_SCOPE_DENIED", "An event is outside the verified export scope.");
    const subject = authority.subjectType === "event" ? canonicalKey : event.reportingArtistId;
    if (!subject || !allowedSubjects.has(subject)) invalid("SUBJECT_SCOPE_DENIED", "An event is outside the connector's verified subject scope.");
    identifier(subject);
    if (event.capacity !== null) count(event.capacity);
    if (event.geographyId !== null && !CITY_IDS.has(event.geographyId)) invalid("UNKNOWN_GEOGRAPHY", "Resolve the event to an approved canonical city before exporting.");
    const priorAlias = aliases.get(sourceKey);
    if (priorAlias && eventKey(priorAlias.canonical) !== canonicalKey) invalid("CONFLICTING_EVENT_MAPPING", "One source event cannot map to multiple canonical events.");
    const priorCanonical = canonicalEvents.get(canonicalKey);
    if (priorCanonical && (priorCanonical.geographyId !== event.geographyId || priorCanonical.capacity !== event.capacity
      || priorCanonical.reportingArtistId !== event.reportingArtistId)) {
      invalid("CONFLICTING_EVENT_MAPPING", "Aliases must agree on geography, capacity and reporting owner.");
    }
    aliases.set(sourceKey, event);
    canonicalEvents.set(canonicalKey, event);
  }

  const diagnostics: TicketBridgePlan["diagnostics"] = {
    inputRows: snapshot.rows.length, duplicateRows: 0, excludedUnpaidRows: 0,
    missingGeographyEventKeys: [], missingCapacityEventKeys: [], dailySalesObservations: 0, capacityObservations: 0,
  };
  type Group = { subjectId: string; geographyId: string; eventKeys: string[]; daily: Map<number, number>; capacity: number | null };
  const groups = new Map<string, Group>();
  const canonicalToGroup = new Map<string, Group>();
  for (const [key, event] of [...canonicalEvents].sort(([a], [b]) => compareIds(a, b))) {
    if (event.geographyId === null) { diagnostics.missingGeographyEventKeys.push(key); continue; }
    if (event.capacity === null) diagnostics.missingCapacityEventKeys.push(key);
    const subjectId = authority.subjectType === "event" ? key : event.reportingArtistId!;
    const groupKey = JSON.stringify([subjectId, event.geographyId]);
    let group = groups.get(groupKey);
    if (!group) {
      group = { subjectId, geographyId: event.geographyId, eventKeys: [], daily: new Map(), capacity: 0 };
      for (let day = start; day < end; day += DAY) group.daily.set(day, 0);
      groups.set(groupKey, group);
    }
    group.eventKeys.push(key);
    // Artist capacity is unknown if ANY owned event's capacity is missing.
    group.capacity = group.capacity === null || event.capacity === null ? null : group.capacity + event.capacity;
    if (group.capacity !== null) count(group.capacity);
    canonicalToGroup.set(key, group);
  }

  const seenTransactions = new Map<string, string>();
  for (const row of snapshot.rows) {
    identifier(row.id);
    const sourceKey = eventKey({ table: row.event_table, id: row.event_id });
    if (!allowedEvents.has(sourceKey)) invalid("EVENT_SCOPE_DENIED", "A ticket row is outside the verified event scope.");
    const event = aliases.get(sourceKey);
    if (!event) invalid("MISSING_EVENT_MAPPING", "Every ticket row needs an explicit authorized event mapping.");
    const canonicalKey = eventKey(event.canonical);
    const created = timestamp(row.created_at);
    if (created < start || created >= end) invalid("ROW_OUTSIDE_WINDOW", "A ticket row is outside the declared complete snapshot window.");
    const net = netQuantity(row);
    const signature = JSON.stringify([canonicalKey, created, row.quantity, row.payment_status, row.refunded_quantity ?? null]);
    const seen = seenTransactions.get(row.id);
    if (seen !== undefined) {
      if (seen !== signature) invalid("CONFLICTING_TRANSACTION", "Duplicate transaction IDs disagree; supply one consistent current snapshot.");
      diagnostics.duplicateRows += 1;
      continue;
    }
    seenTransactions.set(row.id, signature);
    if (!["completed", "partially_refunded", "refunded"].includes(row.payment_status)) diagnostics.excludedUnpaidRows += 1;
    const group = canonicalToGroup.get(canonicalKey);
    if (!group) continue; // Missing geography is unknown, not a fabricated city or zero.
    const day = Math.floor(created / DAY) * DAY;
    const next = group.daily.get(day)! + net;
    count(next);
    group.daily.set(day, next);
  }

  const observations: NativeAggregateInput[] = [];
  function add(group: Group, metric: "tickets_sold" | "ticket_capacity", day: number, value: number): void {
    const periodStart = iso(day), periodEnd = iso(day + DAY), observedAt = iso(observed);
    const evidence = metric === "tickets_sold" ? "observed" : "reported";
    // Window identity survives corrections; immutable receipt revision changes.
    // Canonical table namespaces are included in the digest even for artist groups.
    const identity = [authority.workspaceId, "tourify", metric, authority.subjectType, group.subjectId, group.geographyId, periodStart, periodEnd];
    const metricDefinition: MetricDefinitionId = metric === "tickets_sold" ? "net-paid-orders-created-v1" : "ticket-capacity-snapshot-v1";
    const coverage: InventoryCoverage = { kind: "total", id: "canonical" };
    const revision = digest([...identity, group.eventKeys, observedAt, value, evidence, metricDefinition, coverage]);
    observations.push({ sourceRecordId: `tourify-ts-v1:${digest(identity).slice(0, 24)}:${revision.slice(0, 40)}`,
      metric, subjectType: authority.subjectType, subjectId: group.subjectId, geographyId: group.geographyId,
      periodStart, periodEnd, observedAt, value, sampleSize: null, evidence, metricDefinition, coverage });
  }
  for (const group of [...groups.values()].sort((a, b) => compareIds(JSON.stringify([a.subjectId, a.geographyId]), JSON.stringify([b.subjectId, b.geographyId])))) {
    for (const [day, quantity] of group.daily) { add(group, "tickets_sold", day, quantity); diagnostics.dailySalesObservations += 1; }
    // Capacity is one current reported snapshot, never a count added per day.
    if (group.capacity !== null) { add(group, "ticket_capacity", end - DAY, group.capacity); diagnostics.capacityObservations += 1; }
  }
  const batches: NativeAggregateBatch[] = [];
  for (let index = 0; index < observations.length; index += MAX_BATCH_ROWS) {
    batches.push({ workspaceId: authority.workspaceId, sourceId: "tourify", observations: observations.slice(index, index + MAX_BATCH_ROWS) });
  }
  return { batches, diagnostics };
}

export interface NativeIngestScope {
  sourceId: "tourify" | "flow";
  workspaceId: string;
  subjectType: SubjectType;
  subjectIds: readonly string[];
  /** Only IDs provisioned on this connector; never inferred from event names. */
  allocationIds?: readonly string[];
}
export interface NativeIngestCredential extends NativeIngestScope { token: string }
export interface NativeIngestResult { accepted: number; duplicates: number; corrected: number; withdrawn: number; receivedAt: string; sourceId: string; workspaceId: string }

/** Strict sender validator rejects extra fields, including raw user/coordinate payloads. */
export function validateNativeAggregateBatch(batch: NativeAggregateBatch, credential: NativeIngestScope, now: string): void {
  const keys = (value: object, expected: readonly string[]) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !expected.includes(key))) invalid("UNAPPROVED_FIELD", "Only approved aggregate fields may be transmitted.");
  };
  keys(batch, ["workspaceId", "sourceId", "observations", "withdrawals"]);
  if (!UUID.test(batch.workspaceId) || batch.workspaceId !== credential.workspaceId || batch.sourceId !== credential.sourceId
    || !Object.hasOwn(SOURCE_METRICS, batch.sourceId)) invalid("CONNECTOR_SCOPE_DENIED", "The batch does not match the provisioned connector scope.");
  if (!Array.isArray(batch.observations) || (batch.withdrawals !== undefined && !Array.isArray(batch.withdrawals))) invalid("INVALID_BATCH", "Supply arrays of approved observations and withdrawals.");
  const operations = [...batch.observations, ...(batch.withdrawals ?? [])];
  if (operations.length < 1 || operations.length > MAX_BATCH_ROWS) invalid("BATCH_TOO_LARGE", "Send between 1 and 500 total observations and withdrawals per atomic request.");
  const nowMs = timestamp(now), sources = new Set<string>(), natural = new Set<string>();
  for (const row of operations) {
    const withdrawal = "reason" in row;
    if (withdrawal ? !batch.withdrawals?.includes(row) : !batch.observations.includes(row)) invalid("INVALID_BATCH", "Keep observation and withdrawal operations in their respective arrays.");
    const identityFields = ["sourceRecordId", "metric", "subjectType", "subjectId", "geographyId", "periodStart", "periodEnd", "observedAt", "coverage"];
    keys(row, [...identityFields, ...(withdrawal ? ["reason"] : ["value", "sampleSize", "evidence", "metricDefinition"])]);
    identifier(row.sourceRecordId); identifier(row.subjectId);
    if (!["artist", "event", "venue", "market"].includes(row.subjectType)
      || row.subjectType !== credential.subjectType || !credential.subjectIds.includes(row.subjectId) || !SOURCE_METRICS[batch.sourceId].includes(row.metric)) {
      invalid("CONNECTOR_SCOPE_DENIED", "The aggregate is outside the connector's subject or metric scope.");
    }
    if (!CITY_IDS.has(row.geographyId)) invalid("UNKNOWN_GEOGRAPHY", "Only approved canonical cities may be transmitted.");
    if (row.coverage !== undefined) {
      keys(row.coverage, ["kind", "id"]); identifier(row.coverage.id);
      if (row.coverage.kind === "total" ? row.coverage.id !== "canonical"
        : row.coverage.kind !== "allocation" || !credential.allocationIds?.includes(row.coverage.id)) {
        invalid("COVERAGE_SCOPE_DENIED", "Totals use canonical coverage; allocations require explicitly provisioned IDs.");
      }
    }
    if (withdrawal) {
      if (typeof row.reason !== "string" || row.reason.trim().length < 1 || row.reason.trim().length > 240) invalid("INVALID_WITHDRAWAL", "Supply a brief non-personal reason for this withdrawal.");
    } else {
      count(row.value);
      if (row.sampleSize !== null) count(row.sampleSize);
      if (!["observed", "reported", "estimated"].includes(row.evidence)) invalid("INVALID_EVIDENCE", "An explicit evidence type is required.");
      if (row.metricDefinition !== undefined && !METRIC_DEFINITIONS.some(def => def.id === row.metricDefinition && def.metric === row.metric)) invalid("INVALID_METRIC_DEFINITION", "The registered definition must match the metric.");
      if ((row.metric === "listeners" || row.metric === "presence") && row.sampleSize === null) invalid("MISSING_SAMPLE", "Audience aggregates need a supporting sample size.");
    }
    const start = timestamp(row.periodStart), end = timestamp(row.periodEnd), observed = timestamp(row.observedAt);
    if (start >= end || end > observed || observed > nowMs || end - start > 31 * DAY || start < nowMs - 400 * DAY) invalid("INVALID_WINDOW", "Invalid or incomplete aggregate window.");
    if (row.metric === "presence" && (start % 3_600_000 !== 0 || end % 3_600_000 !== 0 || end - start !== 3_600_000)) invalid("INVALID_WINDOW", "Presence requires exactly one completed UTC hour.");
    const key = aggregateKey(row);
    if (sources.has(row.sourceRecordId) || natural.has(key)) invalid("DUPLICATE_AGGREGATE", "Each receipt and natural aggregate window may occur only once in a batch.");
    sources.add(row.sourceRecordId); natural.add(key);
  }
}

function aggregateKey(row: NativeAggregateInput | NativeAggregateWithdrawal): string {
  return JSON.stringify([row.metric, row.subjectType, row.subjectId, row.geographyId, timestamp(row.periodStart), timestamp(row.periodEnd), row.coverage?.kind ?? "total", row.coverage?.id ?? "canonical"]);
}

/**
 * An atomic replacement of an explicitly supplied, trusted export slice.
 * Previous rows must come from the host's persisted successful export ledger;
 * replacements must be a complete recomputation of the same authorized slice.
 * Removed natural keys become permanent tombstones, not measured zeroes. Keep
 * the exact returned batch for retries. Restoring a withdrawn key is unsupported.
 */
export function buildAggregateRemap(input: {
  previous: readonly NativeAggregateBatch[];
  replacement: readonly NativeAggregateBatch[];
  authority: NativeIngestScope;
  observedAt: string;
  reason: string;
  now: string;
}): NativeAggregateBatch {
  const observed = timestamp(input.observedAt), now = timestamp(input.now);
  if (observed > now || !input.reason.trim() || input.reason.trim().length > 240) invalid("INVALID_WITHDRAWAL", "Supply a completed revision time and a brief non-personal reason.");
  if (!input.previous.length) invalid("MISSING_EXPORT_LEDGER", "A remap needs the exact previously acknowledged aggregate slice.");
  const old = new Map<string, NativeAggregateInput>(), replacement = new Map<string, NativeAggregateInput>();
  for (const [batches, target] of [[input.previous, old], [input.replacement, replacement]] as const) {
    for (const batch of batches) {
      if (batch.withdrawals?.length) invalid("INVALID_REMAP", "Supply current aggregate rows, not a prior withdrawal batch.");
      validateNativeAggregateBatch(batch, input.authority, input.now);
      for (const row of batch.observations) {
        const key = aggregateKey(row);
        if (target.has(key)) invalid("DUPLICATE_AGGREGATE", "The export slice contains duplicate current aggregates.");
        if (target === old && timestamp(row.observedAt) >= observed) invalid("STALE_REVISION", "A remap must be strictly later than every previous observation.");
        if (target === replacement && timestamp(row.observedAt) !== observed) invalid("REVISION_MISMATCH", "Recompute replacement observations at the declared remap time.");
        target.set(key, row);
      }
    }
  }
  const withdrawals: NativeAggregateWithdrawal[] = [];
  for (const [key, row] of [...old].sort(([a], [b]) => compareIds(a, b))) {
    if (replacement.has(key)) continue;
    const observedAt = iso(observed), reason = input.reason.trim();
    const identity = [input.authority.workspaceId, input.authority.sourceId, key, row.sourceRecordId, observedAt, reason];
    withdrawals.push({ sourceRecordId: `withdraw-v1:${digest(identity)}`, metric: row.metric,
      subjectType: row.subjectType, subjectId: row.subjectId, geographyId: row.geographyId,
      periodStart: row.periodStart, periodEnd: row.periodEnd, observedAt, reason,
      coverage: row.coverage ?? { kind: "total", id: "canonical" } });
  }
  const batch: NativeAggregateBatch = { workspaceId: input.authority.workspaceId, sourceId: input.authority.sourceId,
    observations: [...replacement].sort(([a], [b]) => compareIds(a, b)).map(([, row]) => ({ ...row, ...(row.coverage ? { coverage: { ...row.coverage } } : {}) })), withdrawals };
  validateNativeAggregateBatch(batch, input.authority, input.now);
  if (new TextEncoder().encode(JSON.stringify(batch)).byteLength > MAX_BATCH_BYTES) invalid("BATCH_TOO_LARGE", "The atomic remap exceeds the API byte limit. Narrow the explicit ledger slice.");
  return batch;
}

/** No automatic retries. Re-send the exact prepared batch after a transient failure. */
export function createNativeAggregateSender(config: {
  apiOrigin: string; credential: NativeIngestCredential; fetch?: typeof globalThis.fetch; timeoutMs?: number;
  now?: () => string;
}) {
  if (typeof window !== "undefined") invalid("SERVER_ONLY", "Aggregate ingestion must run on the server.");
  // Capture scope once; callers cannot mutate an already-created sender into a
  // different tenant/credential while an export is in progress.
  const credential: NativeIngestCredential = { ...config.credential, subjectIds: [...config.credential.subjectIds],
    ...(config.credential.allocationIds ? { allocationIds: [...config.credential.allocationIds] } : {}) };
  const origin = new URL(config.apiOrigin);
  if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) {
    invalid("INVALID_ORIGIN", "Configure a fixed HTTPS API origin without credentials, path or query.");
  }
  if (!/^[\x21-\x7e]{32,512}$/u.test(credential.token) || !UUID.test(credential.workspaceId)
    || !Object.hasOwn(SOURCE_METRICS, credential.sourceId) || !["artist", "event", "venue", "market"].includes(credential.subjectType)
    || credential.allocationIds?.some(id => !ID.test(id))
    || credential.subjectIds.length < 1 || credential.subjectIds.length > 500 || credential.subjectIds.some(id => !ID.test(id))) {
    invalid("INVALID_CREDENTIAL", "A provisioned server connector credential with explicit scope is required.");
  }
  const timeoutMs = config.timeoutMs ?? 12_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) invalid("INVALID_TIMEOUT", "Use a bounded timeout between 100 and 30000 milliseconds.");
  const fetcher = config.fetch ?? globalThis.fetch;
  return async function send(batch: NativeAggregateBatch): Promise<NativeIngestResult> {
    validateNativeAggregateBatch(batch, credential, config.now?.() ?? new Date().toISOString());
    const body = JSON.stringify(batch);
    if (new TextEncoder().encode(body).byteLength > MAX_BATCH_BYTES) invalid("BATCH_TOO_LARGE", "Encoded aggregate batch exceeds the API's byte limit.");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(new URL("/v1/intelligence/ingest", origin), {
        method: "POST", body, redirect: "error", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${credential.token}` },
      });
      if (!response.ok) invalid(response.status === 409 ? "INGEST_CONFLICT" : "INGEST_REJECTED", "HEAT rejected the aggregate batch. Review scope or revision metadata before an explicit retry.");
      const result = await response.json() as NativeIngestResult;
      if (result.workspaceId !== batch.workspaceId || result.sourceId !== batch.sourceId
        || ![result.accepted, result.duplicates, result.corrected, result.withdrawn].every(value => Number.isSafeInteger(value) && value >= 0)
        || result.accepted + result.withdrawn + result.duplicates !== batch.observations.length + (batch.withdrawals?.length ?? 0) || result.corrected > result.accepted
        || !Number.isFinite(Date.parse(result.receivedAt))) invalid("INVALID_RECEIPT", "HEAT returned an invalid ingestion receipt.");
      return { accepted: result.accepted, duplicates: result.duplicates, corrected: result.corrected, withdrawn: result.withdrawn,
        receivedAt: result.receivedAt, sourceId: result.sourceId, workspaceId: result.workspaceId };
    } catch (error) {
      if (error instanceof TicketBridgeError) throw error;
      invalid(controller.signal.aborted ? "INGEST_TIMEOUT" : "INGEST_UNAVAILABLE", "Aggregate delivery was not confirmed. Keep the exact batch for an explicit retry.");
    } finally { clearTimeout(timeout); }
  };
}
