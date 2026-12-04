import {
  DAY_MS,
  GEOGRAPHIES,
  GEOGRAPHY_REGISTRY_VERSION,
  MODEL_VERSION,
  PERIOD_DAYS,
  PRIVACY_THRESHOLDS,
  SCORE_ANCHORS,
  getFreshnessThresholdMs,
  getLayer,
} from "./registry.js";
import { metricDefinitionFor } from "./definitions.js";
import { METRICS, PERIODS } from "./types.js";
import type {
  AggregateObservation,
  BuildHeatDatasetInput,
  Confidence,
  Freshness,
  HeatDataset,
  HeatPoint,
  HeatSource,
  Metric,
  PaceProjection,
  PaceProjectionInput,
  Period,
} from "./types.js";

type Observation = AggregateObservation & {
  startMs: number;
  endMs: number;
  observedMs: number;
};
type MetricAggregate = {
  value: number;
  rows: Observation[];
  omittedOverlap: boolean;
  conflicts?: string[];
};
const COHORT_METRICS = new Set<Metric>(["listeners", "verified_attendance"]);
const AUDIENCE_METRICS = new Set<Metric>(["listeners", "streams", "views"]);

const round = (n: number, digits = 1): number =>
  Math.round(n * 10 ** digits) / 10 ** digits;
const sourceSubjectKey = (row: Observation): string =>
  JSON.stringify([row.sourceId, row.subjectType, row.subjectId]);
const isCount = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= Number.MAX_SAFE_INTEGER;

function instant(value: Date | string | undefined): number {
  const ms =
    value instanceof Date
      ? value.getTime()
      : value === undefined
        ? Date.now()
        : Date.parse(value);
  if (!Number.isFinite(ms))
    throw new Error("A valid asOf timestamp is required");
  return ms;
}

function parseObservation(
  row: AggregateObservation,
  asOf: number,
): Observation | undefined {
  const strings = [
    row.id,
    row.workspaceId,
    row.sourceId,
    row.sourceRecordId,
    row.subjectId,
    row.geographyId,
  ];
  if (
    strings.some(
      (value) => typeof value !== "string" || value.trim().length === 0,
    )
  )
    return;
  if (
    !METRICS.includes(row.metric) ||
    !["artist", "event", "venue", "market"].includes(row.subjectType)
  )
    return;
  if (!["observed", "reported", "estimated"].includes(row.evidence)) return;
  if (
    !isCount(row.value) ||
    (row.sampleSize !== null &&
      (!isCount(row.sampleSize) || !Number.isInteger(row.sampleSize)))
  )
    return;
  const startMs = Date.parse(row.periodStart);
  const endMs = Date.parse(row.periodEnd);
  const observedMs = Date.parse(row.observedAt);
  if (![startMs, endMs, observedMs].every(Number.isFinite)) return;
  // Forecasts need their own explicit contract. This dataset accepts completed observations only.
  if (
    startMs >= endMs ||
    endMs > asOf ||
    observedMs > asOf ||
    observedMs < endMs
  )
    return;
  if (
    row.metric === "presence" &&
    (startMs % 3_600_000 !== 0 ||
      endMs % 3_600_000 !== 0 ||
      endMs - startMs !== 3_600_000)
  )
    return;
  return { ...row, startMs, endMs, observedMs };
}

/** Stable latest-write resolution, independent of response order. */
function newest(a: Observation, b: Observation): Observation {
  if (a.observedMs !== b.observedMs) return a.observedMs > b.observedMs ? a : b;
  // A tie is deterministic. The ingest API rejects conflicting same-timestamp revisions.
  return a.id.localeCompare(b.id) >= 0 ? a : b;
}

function deduplicate(rows: readonly Observation[]): Observation[] {
  const records = new Map<string, Observation>();
  for (const row of rows) {
    const key = JSON.stringify([row.sourceId, row.sourceRecordId]);
    const prior = records.get(key);
    records.set(key, prior ? newest(prior, row) : row);
  }
  const windows = new Map<string, Observation>();
  for (const row of records.values()) {
    const key = JSON.stringify([
      row.sourceId,
      row.subjectType,
      row.subjectId,
      row.geographyId,
      row.metric,
      row.startMs,
      row.endMs,
      row.coverage?.kind ?? "total",
      row.coverage?.id ?? "canonical",
    ]);
    const prior = windows.get(key);
    windows.set(key, prior ? newest(prior, row) : row);
  }
  return [...windows.values()].filter((row) => !row.withdrawnAt);
}

function isSuppressed(row: Observation): boolean {
  if (AUDIENCE_METRICS.has(row.metric)) {
    return (
      row.sampleSize === null ||
      row.sampleSize < PRIVACY_THRESHOLDS.audience ||
      (row.metric === "listeners" && row.value < PRIVACY_THRESHOLDS.audience)
    );
  }
  if (row.metric === "presence" || row.metric === "verified_attendance") {
    return (
      row.sampleSize === null ||
      row.sampleSize < PRIVACY_THRESHOLDS.presence ||
      row.value < PRIVACY_THRESHOLDS.presence
    );
  }
  return false;
}

function aggregateMetric(
  rows: readonly Observation[],
  metric: Metric,
  start: number,
  end: number,
): MetricAggregate | undefined {
  const duration = end - start;
  const candidates = rows.filter(
    (row) =>
      row.metric === metric &&
      row.endMs > start &&
      row.endMs <= end &&
      // Keep the latest completed source report of the requested duration even when
      // publication lags the rolling cutoff. Unique cohorts must never be prorated.
      (row.startMs >= start || row.endMs - row.startMs === duration),
  );
  if (!candidates.length) return;
  if (metric === "ticket_capacity") {
    // Capacity is a stock per canonical subject. Keep the latest snapshot across
    // sources for that subject, then add distinct events/venues in an explicit
    // same-namespace report. Never add daily snapshots of the same capacity.
    const bySubject = new Map<string, Observation>();
    const ordered = [...candidates].sort(
      (a, b) =>
        b.endMs - a.endMs ||
        b.observedMs - a.observedMs ||
        a.id.localeCompare(b.id),
    );
    for (const row of ordered) {
      const key = JSON.stringify([row.subjectType, row.subjectId]);
      if (!bySubject.has(key)) bySubject.set(key, row);
    }
    const selected = [...bySubject.values()];
    const value = selected.reduce((sum, row) => sum + row.value, 0);
    return isCount(value)
      ? {
          value,
          rows: selected,
          omittedOverlap: selected.length < candidates.length,
        }
      : undefined;
  }
  if (metric === "presence") {
    // A presence snapshot is a stock, not a stream to be summed across time or providers.
    const latest = [...candidates].sort(
      (a, b) =>
        b.endMs - a.endMs ||
        b.observedMs - a.observedMs ||
        a.id.localeCompare(b.id),
    )[0];
    return latest
      ? {
          value: latest.value,
          rows: [latest],
          omittedOverlap: candidates.length > 1,
        }
      : undefined;
  }
  if (COHORT_METRICS.has(metric)) {
    // Unique listeners cannot be added across days, artists or providers. Prefer the widest
    // reported cohort, then the largest same-duration source report, never a made-up union.
    const selected = [...candidates].sort(
      (a, b) =>
        b.endMs - b.startMs - (a.endMs - a.startMs) ||
        b.endMs - a.endMs ||
        b.value - a.value ||
        b.observedMs - a.observedMs ||
        a.id.localeCompare(b.id),
    )[0];
    return selected
      ? {
          value: selected.value,
          rows: [selected],
          omittedOverlap: candidates.length > 1,
        }
      : undefined;
  }
  const accepted = new Map<string, Observation[]>();
  let omittedOverlap = false;
  const ordered = [...candidates].sort(
    (a, b) =>
      b.endMs - b.startMs - (a.endMs - a.startMs) ||
      b.endMs - a.endMs ||
      b.observedMs - a.observedMs ||
      a.id.localeCompare(b.id),
  );
  for (const row of ordered) {
    const key = JSON.stringify([
      sourceSubjectKey(row),
      row.metricDefinition ?? metricDefinitionFor(metric).id,
      row.coverage?.kind ?? "total",
      row.coverage?.id ?? "canonical",
    ]);
    const group = accepted.get(key) ?? [];
    if (
      group.some(
        (existing) =>
          existing.endMs - existing.startMs === duration ||
          (row.startMs < existing.endMs && existing.startMs < row.endMs),
      )
    ) {
      omittedOverlap = true;
      continue;
    }
    group.push(row);
    accepted.set(key, group);
  }
  let selected = [...accepted.values()].flat();
  const conflicts: string[] = [];
  if (metric === "tickets_sold" || metric === "event_interest") {
    // A provider report is not a new inventory. Reconcile totals per subject;
    // add allocations only when no total exists and their IDs are distinct.
    const subjects = new Map<string, Observation[]>();
    for (const row of selected) {
      const key = JSON.stringify([row.subjectType, row.subjectId]);
      subjects.set(key, [...(subjects.get(key) ?? []), row]);
    }
    selected = [];
    for (const subjectRows of subjects.values()) {
      const totals = subjectRows.filter(
        (row) => row.coverage?.kind !== "allocation",
      );
      const covered = totals.length ? totals : subjectRows;
      const allocations = new Map<string, Observation[]>();
      for (const row of covered) {
        const key = totals.length ? "canonical-total" : row.coverage!.id;
        allocations.set(key, [...(allocations.get(key) ?? []), row]);
      }
      for (const allocationRows of allocations.values()) {
        const providers = new Map<string, Observation[]>();
        for (const row of allocationRows) {
          const key = JSON.stringify([
            row.sourceId,
            row.metricDefinition ?? metricDefinitionFor(metric).id,
          ]);
          providers.set(key, [...(providers.get(key) ?? []), row]);
        }
        const reports = [...providers.values()].sort(
          (a, b) =>
            Math.max(...b.map((row) => row.authorityPriority ?? 0)) -
              Math.max(...a.map((row) => row.authorityPriority ?? 0)) ||
            b.reduce((sum, row) => sum + row.endMs - row.startMs, 0) -
              a.reduce((sum, row) => sum + row.endMs - row.startMs, 0) ||
            Math.max(...b.map((row) => row.endMs)) -
              Math.max(...a.map((row) => row.endMs)) ||
            a[0]!.sourceId.localeCompare(b[0]!.sourceId),
        );
        const chosen = reports[0]!;
        selected.push(...chosen);
        if (reports.length > 1) {
          omittedOverlap = true;
          const value = chosen.reduce((sum, row) => sum + row.value, 0);
          const definition =
            chosen[0]!.metricDefinition ?? metricDefinitionFor(metric).id;
          if (
            reports
              .slice(1)
              .some(
                (report) =>
                  report.reduce((sum, row) => sum + row.value, 0) !== value ||
                  (report[0]!.metricDefinition ??
                    metricDefinitionFor(metric).id) !== definition,
              )
          ) {
            conflicts.push(
              `Providers disagree on ${metric.replaceAll("_", " ")} for ${chosen[0]!.subjectId}; one configured source is shown pending reconciliation.`,
            );
          }
        }
      }
    }
  }
  const value = selected.reduce((sum, row) => sum + row.value, 0);
  if (!isCount(value)) return;
  return { value, rows: selected, omittedOverlap, conflicts };
}

function comparableTrend(
  current: MetricAggregate | undefined,
  allRows: readonly Observation[],
  metric: Metric,
  periodStart: number,
  duration: number,
): number | null {
  if (!current) return null;
  const sourceKeys = new Set(current.rows.map(sourceSubjectKey));
  const baseline = aggregateMetric(
    allRows.filter((row) => sourceKeys.has(sourceSubjectKey(row))),
    metric,
    periodStart - duration,
    periodStart,
  );
  if (!baseline) return null;
  // Both provider mix and exact measured coverage must match. Partial windows are never
  // compared with full windows, and switching providers cannot manufacture a trend.
  const coverage = (rows: Observation[], offset: number): string =>
    rows
      .map((row) =>
        JSON.stringify([
          row.sourceId,
          row.subjectType,
          row.subjectId,
          row.metricDefinition ?? metricDefinitionFor(metric).id,
          row.coverage ?? { kind: "total", id: "canonical" },
          row.startMs - offset,
          row.endMs - offset,
        ]),
      )
      .sort()
      .join(";");
  if (
    coverage(current.rows, periodStart) !==
    coverage(baseline.rows, periodStart - duration)
  )
    return null;
  if (baseline.value === 0) return current.value === 0 ? 0 : null;
  return round(((current.value - baseline.value) / baseline.value) * 100);
}

function normalized(value: number, metric: Metric, period: Period): number {
  const anchor = SCORE_ANCHORS[period][metric];
  if (!anchor) return 0;
  return round(
    Math.max(0, Math.min(100, (Math.log1p(value) / Math.log1p(anchor)) * 100)),
  );
}

function evidenceQuality(
  rows: readonly Observation[],
  asOf: number,
  period: Period,
): {
  confidence: Confidence;
  freshness: Freshness;
  sampleSize: number | null;
  observedAt: string;
} {
  const sourceLatest = new Map<
    string,
    { measuredMs: number; metric: Metric }
  >();
  for (const row of rows) {
    const key = JSON.stringify([row.sourceId, row.metric, row.geographyId]);
    sourceLatest.set(key, {
      measuredMs: Math.max(
        sourceLatest.get(key)?.measuredMs ?? 0,
        Math.min(row.observedMs, row.endMs),
      ),
      metric: row.metric,
    });
  }
  const freshness: Freshness = [...sourceLatest.values()].some(
    ({ measuredMs, metric }) =>
      asOf - measuredMs > getFreshnessThresholdMs(period, metric),
  )
    ? "stale"
    : "fresh";
  const knownSamples = rows.flatMap((row) =>
    row.sampleSize === null ? [] : [row.sampleSize],
  );
  // This is a conservative supporting cohort size, never a sum of unique people.
  const sampleSize = knownSamples.length ? Math.min(...knownSamples) : null;
  let confidence: Confidence = "medium";
  if (freshness === "stale" || rows.some((row) => row.evidence === "estimated"))
    confidence = "low";
  else if (
    rows.every((row) => row.evidence === "observed") &&
    sampleSize !== null &&
    sampleSize >= 100
  )
    confidence = "high";
  const observedAt = new Date(
    Math.max(...rows.map((row) => row.observedMs)),
  ).toISOString();
  return { confidence, freshness, sampleSize, observedAt };
}

export function buildHeatDataset(input: BuildHeatDatasetInput): HeatDataset {
  const layer = getLayer(input.layer);
  if (!PERIODS.includes(input.period)) throw new Error("Unknown HEAT period");
  if (typeof input.workspaceId !== "string" || !input.workspaceId.trim())
    throw new Error("workspaceId is required");
  const asOf = instant(input.asOf);
  const duration = PERIOD_DAYS[input.period] * DAY_MS;
  const periodStart = asOf - duration;
  const geographies = input.geographies ?? GEOGRAPHIES;
  const geographyMap = new Map(
    geographies
      .filter(
        (geo) =>
          Number.isFinite(geo.lat) &&
          Number.isFinite(geo.lng) &&
          Math.abs(geo.lat) <= 90 &&
          Math.abs(geo.lng) <= 180,
      )
      .map((geo) => [geo.id, geo]),
  );
  const allowedMetrics = new Set(layer.metrics);
  const notices = new Set<string>();
  const parsed: Observation[] = [];
  for (const row of input.observations) {
    if (row.workspaceId !== input.workspaceId) continue;
    if (
      input.artistId !== undefined &&
      (row.subjectType !== "artist" || row.subjectId !== input.artistId)
    )
      continue;
    if (
      input.subjectType !== undefined &&
      row.subjectType !== input.subjectType
    )
      continue;
    if (input.subjectId !== undefined && row.subjectId !== input.subjectId)
      continue;
    if (!allowedMetrics.has(row.metric)) continue;
    const valid = parseObservation(row, asOf);
    if (!valid) {
      notices.add("Invalid or future-dated observations were excluded.");
      continue;
    }
    if (!geographyMap.has(row.geographyId)) {
      notices.add(
        "Observations without a supported public geography were excluded.",
      );
      continue;
    }
    if (valid.endMs <= periodStart - duration || valid.startMs >= asOf)
      continue;
    parsed.push(valid);
  }
  // Resolve corrections before suppression: an older, larger cohort must not survive a
  // later correction which falls below the privacy threshold.
  const deduped = deduplicate(parsed);
  const suppressed = deduped.filter(isSuppressed);
  const mixedNamespaces =
    input.artistId === undefined &&
    input.subjectType === undefined &&
    new Set(deduped.map((row) => row.subjectType)).size > 1;
  const admitted = mixedNamespaces
    ? []
    : deduped.filter((row) => !isSuppressed(row));
  if (mixedNamespaces)
    notices.add(
      "Choose one subject type before aggregating this workspace. Artist, event, venue and market reports can overlap and cannot be combined into a reliable total.",
    );
  if (suppressed.length)
    notices.add(
      "Small or unverified audience cohorts were suppressed before aggregation (audience 20; area activity 50). Missing values are not zero.",
    );
  if (input.mode === "demo")
    notices.add(
      "Demonstration data only. Every displayed observation is synthetic and is not connected to an artist, venue or ticketing account.",
    );
  const groups = new Map<string, Observation[]>();
  for (const row of admitted) {
    const group = groups.get(row.geographyId) ?? [];
    group.push(row);
    groups.set(row.geographyId, group);
  }
  const points: HeatPoint[] = [];
  const selectedBySource = new Map<string, Observation[]>();
  for (const [geographyId, rows] of groups) {
    const geography = geographyMap.get(geographyId);
    if (!geography) continue;
    const aggregates = new Map<Metric, MetricAggregate>();
    const metrics: Record<string, number | null> = {};
    for (const metric of layer.metrics) {
      const aggregate = aggregateMetric(rows, metric, periodStart, asOf);
      metrics[metric] = aggregate?.value ?? null;
      if (aggregate) {
        aggregates.set(metric, aggregate);
        if (aggregate.omittedOverlap)
          notices.add(
            "Overlapping source windows and repeated cohort reports are not added together.",
          );
      }
    }
    if (!aggregates.size) continue;
    const reasons: string[] = [];
    const comparisonReasons: string[] = [];
    let selectedRows: Observation[] = [];
    let value: number | null = null;
    let score: number | null = null;
    let trendPct: number | null = null;
    let unit = layer.unit;
    const use = (metric: Metric): MetricAggregate | undefined => {
      const aggregate = aggregates.get(metric);
      if (aggregate) selectedRows.push(...aggregate.rows);
      return aggregate;
    };
    if (
      input.layer === "events" ||
      input.layer === "tickets" ||
      input.layer === "listeners"
    ) {
      const primaryMetric: Metric =
        input.layer === "events"
          ? "event_interest"
          : input.layer === "tickets"
            ? "tickets_sold"
            : "listeners";
      const primary = use(primaryMetric);
      if (!primary && input.layer === "listeners") continue;
      if (!primary && input.layer === "events") continue;
      if (primary) {
        value = primary.value;
        score = normalized(value, primaryMetric, input.period);
        trendPct = comparableTrend(
          primary,
          rows,
          primaryMetric,
          periodStart,
          duration,
        );
        unit = metricDefinitionFor(
          primaryMetric,
          primary.rows[0]?.metricDefinition,
        ).unit;
      }
      if (input.layer === "listeners") {
        reasons.push(
          "One reported listener cohort is shown for this market; overlapping provider audiences and time windows are not added.",
        );
        if (aggregates.has("streams") || aggregates.has("views"))
          reasons.push(
            "Streams and video views are separate context, not unique listeners.",
          );
      }
      if (input.layer === "events")
        reasons.push(
          "Event interest reflects source activity, not verified attendance.",
        );
      if (input.layer === "tickets") {
        const capacity = use("ticket_capacity");
        if (capacity)
          reasons.push(
            "Capacity uses the latest snapshot per selected subject, summed across distinct subjects only; repeated providers and periods are not added.",
          );
        if (capacity && primary) {
          const subjects = (values: Observation[]) =>
            new Set(
              values.map((row) =>
                JSON.stringify([row.subjectType, row.subjectId]),
              ),
            );
          const salesSubjects = subjects(primary.rows);
          const capacitySubjects = subjects(capacity.rows);
          if (
            salesSubjects.size !== capacitySubjects.size ||
            [...salesSubjects].some((id) => !capacitySubjects.has(id))
          )
            reasons.push(
              "Sales and capacity cover different subjects; these values cannot be used to infer a sell-through percentage.",
            );
        }
        reasons.push(
          "Sales sum disjoint source windows. They do not represent unique buyers or a sellout forecast.",
        );
        if (!primary)
          reasons.push(
            "No measured ticket sales for this window. Missing sales are not treated as zero.",
          );
      }
    } else if (input.layer === "presence") {
      const metric: Metric = aggregates.has("presence")
        ? "presence"
        : "verified_attendance";
      const primary = use(metric);
      if (!primary) continue;
      value = primary.value;
      score = normalized(value, metric, input.period);
      unit =
        metric === "presence"
          ? "reported aggregate presence"
          : "verified attendance count";
      reasons.push(
        metric === "presence"
          ? "Latest qualifying regional snapshot. Counts are not summed across timestamps or providers."
          : "One qualifying attendance cohort. A scan count is not a current crowd estimate.",
      );
      reasons.push(
        "Only public geographic centers are shown; individual positions and movements are not included.",
      );
    } else if (input.layer === "momentum") {
      let chosen: Metric | undefined;
      for (const metric of [
        "tickets_sold",
        "listeners",
        "event_interest",
        "streams",
        "views",
      ] as const) {
        const candidate = aggregates.get(metric);
        if (!candidate) continue;
        const change = comparableTrend(
          candidate,
          rows,
          metric,
          periodStart,
          duration,
        );
        if (change !== null) {
          chosen = metric;
          trendPct = change;
          use(metric);
          break;
        }
      }
      if (chosen !== undefined && trendPct !== null) {
        value = trendPct;
        score = round(Math.max(0, Math.min(100, 50 + trendPct / 2)));
        reasons.push(
          `Change in ${chosen.replaceAll("_", " ")} against the preceding ${input.period}, using identical source mix and measured coverage.`,
        );
      } else {
        reasons.push(
          "No comparable preceding period is available. Growth from a zero baseline is not expressed as a percentage.",
        );
      }
    } else if (input.layer === "opportunity") {
      const components: {
        label: string;
        metric: Metric;
        weight: number;
        normalized: number;
      }[] = [];
      const audienceMetric = (["listeners", "streams", "views"] as const).find(
        (metric) => aggregates.has(metric),
      );
      if (audienceMetric) {
        const audience = use(audienceMetric);
        if (audience)
          components.push({
            label: `Audience (${audienceMetric})`,
            metric: audienceMetric,
            weight: 0.5,
            normalized: normalized(
              audience.value,
              audienceMetric,
              input.period,
            ),
          });
      }
      const tickets = use("tickets_sold");
      if (tickets)
        components.push({
          label: "Ticket demand",
          metric: "tickets_sold",
          weight: 0.3,
          normalized: normalized(tickets.value, "tickets_sold", input.period),
        });
      const interest = use("event_interest");
      if (interest)
        components.push({
          label: "Event interest",
          metric: "event_interest",
          weight: 0.2,
          normalized: normalized(
            interest.value,
            "event_interest",
            input.period,
          ),
        });
      for (const component of components) {
        metrics[`component_${component.metric}`] = component.normalized;
        reasons.push(
          `${component.label} component: ${component.normalized}/100 using a fixed ${input.period} benchmark.`,
        );
      }
      if (components.length === 3) {
        score = round(
          components.reduce(
            (sum, component) => sum + component.normalized * component.weight,
            0,
          ),
        );
        value = score;
      } else {
        comparisonReasons.push(
          "A composite needs audience, ticket demand and event interest. Partial evidence is inspectable but does not receive a score or recommendation.",
        );
        reasons.push(comparisonReasons[0]!);
      }
      reasons.push(
        "Planning index only. Venue availability, costs, routing and ticket conversion still require evaluation; this is not a sellout probability.",
      );
    }
    const contextRows = [...aggregates.values()].flatMap(
      (aggregate) => aggregate.rows,
    );
    const valueRows =
      input.layer === "tickets" && aggregates.has("tickets_sold")
        ? aggregates.get("tickets_sold")!.rows
        : selectedRows.length
          ? [...selectedRows]
          : contextRows;
    // Provenance and evidence quality cover every metric we return, including context
    // such as video views beside a listener count. No uncredited source slips into a card.
    selectedRows.push(...contextRows);
    if (!selectedRows.length) continue;
    selectedRows = [
      ...new Map(selectedRows.map((row) => [row.id, row])).values(),
    ];
    const quality = evidenceQuality(selectedRows, asOf, input.period);
    for (const aggregate of aggregates.values()) {
      if (aggregate.conflicts?.length) {
        reasons.push(...aggregate.conflicts);
        comparisonReasons.push(...aggregate.conflicts);
        quality.confidence = "low";
      }
    }
    for (const row of selectedRows)
      selectedBySource.set(row.sourceId, [
        ...(selectedBySource.get(row.sourceId) ?? []),
        row,
      ]);
    if (quality.freshness === "stale")
      reasons.push(
        "The latest supporting data is stale for this view; confidence is reduced.",
      );
    const completedReports = selectedRows.filter(
      (row) =>
        row.startMs < periodStart && row.endMs - row.startMs === duration,
    );
    if (completedReports.length) {
      const latestReportEnd = Math.max(
        ...completedReports.map((row) => row.endMs),
      );
      reasons.push(
        `Latest completed ${input.period} source window ends ${new Date(latestReportEnd).toISOString()}. Whole reported cohorts are used; no unsupported prorating is applied.`,
      );
    }
    if (
      selectedRows.some(
        (row) => row.startMs > periodStart || row.endMs < asOf,
      ) &&
      input.layer !== "presence"
    ) {
      const bySource = new Map<string, number>();
      for (const row of selectedRows) {
        const key = `${sourceSubjectKey(row)}:${row.metric}`;
        bySource.set(key, (bySource.get(key) ?? 0) + row.endMs - row.startMs);
      }
      if ([...bySource.values()].some((coverage) => coverage < duration))
        reasons.push(
          "Some sources cover only part of the selected window. No unsupported extrapolation is applied.",
        );
    }
    const point: HeatPoint = {
      id: geographyId,
      label: geography.label,
      lat: geography.lat,
      lng: geography.lng,
      value,
      score,
      unit,
      confidence: score === null ? "unavailable" : quality.confidence,
      freshness: quality.freshness,
      observedAt: quality.observedAt,
      sampleSize: quality.sampleSize,
      periodStart: new Date(
        Math.min(...valueRows.map((row) => row.startMs)),
      ).toISOString(),
      periodEnd: new Date(
        Math.max(...valueRows.map((row) => row.endMs)),
      ).toISOString(),
      trendPct,
      reasons,
      metrics,
      sourceIds: [...new Set(selectedRows.map((row) => row.sourceId))].sort(),
      metricDefinition:
        valueRows.length === 1 ||
        new Set(
          valueRows.map(
            (row) => metricDefinitionFor(row.metric, row.metricDefinition).id,
          ),
        ).size === 1
          ? metricDefinitionFor(
              valueRows[0]!.metric,
              valueRows[0]!.metricDefinition,
            ).id
          : input.layer === "opportunity"
            ? "tour-opportunity-v2"
            : "mixed-report-definitions",
      comparison: {
        eligible: score !== null && comparisonReasons.length === 0,
        key:
          score === null
            ? null
            : JSON.stringify(
                [
                  ...new Set(
                    valueRows.map((row) =>
                      JSON.stringify([
                        row.sourceId,
                        row.subjectType,
                        row.metric,
                        metricDefinitionFor(row.metric, row.metricDefinition)
                          .id,
                        row.startMs,
                        row.endMs,
                        row.coverage?.kind ?? "total",
                      ]),
                    ),
                  ),
                ].sort(),
              ),
        reasons: comparisonReasons,
        components: [
          ...new Set(
            valueRows.map(
              (row) => metricDefinitionFor(row.metric, row.metricDefinition).id,
            ),
          ),
        ].sort(),
      },
      provenance: {
        sourceObservedAt: quality.observedAt,
        sourceSyncedAt:
          selectedRows
            .flatMap((row) => (row.sourceSyncedAt ? [row.sourceSyncedAt] : []))
            .sort()
            .at(-1) ?? null,
        scoreCalculatedAt: new Date(asOf).toISOString(),
        scoreModelVersion: MODEL_VERSION,
        observationIds: selectedRows.map((row) => row.id).sort(),
        metricDefinitions: [
          ...new Set(
            selectedRows.map(
              (row) => metricDefinitionFor(row.metric, row.metricDefinition).id,
            ),
          ),
        ].sort(),
      },
    };
    points.push(point);
  }
  points.sort(
    (a, b) => (b.score ?? -1) - (a.score ?? -1) || a.id.localeCompare(b.id),
  );
  const comparisonGroups = new Map<string, string[]>();
  for (const point of points)
    if (point.comparison?.eligible && point.comparison.key)
      comparisonGroups.set(point.comparison.key, [
        ...(comparisonGroups.get(point.comparison.key) ?? []),
        point.id,
      ]);
  const comparable =
    comparisonGroups.size === 1 &&
    points.every((point) => point.comparison?.eligible);
  if (comparisonGroups.size > 1) {
    notices.add(
      "Markets have different measurement windows, definitions or source coverage. Inspect a common comparison group before choosing a strongest market.",
    );
    // Eligibility belongs to the report itself. A different group elsewhere
    // in this view must not disable a compatible subset selected by a client.
    // The dataset-level flag and strongest-market claim remain withheld.
    points.sort((a, b) => a.label.localeCompare(b.label));
  }
  if (!points.length)
    notices.add(
      "No qualifying observations for this scope and period. Connect an authorized source or change the selected period.",
    );
  if (input.layer === "listeners")
    notices.add(
      "Listener counts are source-reported cohorts, not a cross-platform or cross-market unique audience total.",
    );
  if (input.layer === "opportunity")
    notices.add(
      "Opportunity indices use fixed heuristic benchmarks. They are not calibrated probabilities or recommendations to spend money.",
    );
  const sourceIds = new Set(points.flatMap((point) => point.sourceIds));
  const sourceDefinitions = new Map(
    (input.sources ?? []).map((source) => [source.id, source]),
  );
  const sources: HeatSource[] = [...sourceIds].sort().map((id) => {
    const source = sourceDefinitions.get(id);
    const sourceRows = selectedBySource.get(id) ?? [];
    const quality = evidenceQuality(sourceRows, asOf, input.period);
    if (source)
      return {
        ...source,
        metrics: [...new Set(sourceRows.map((row) => row.metric))],
        connectionStatus:
          source.connectionStatus ??
          (source.status === "unavailable" || source.status === "demo"
            ? "not_connected"
            : "connected"),
        evidenceFreshness: quality.freshness,
        selectedEvidenceAt: new Date(
          Math.min(...sourceRows.map((row) => row.endMs)),
        ).toISOString(),
        lastUpdatedAt: quality.observedAt,
      };
    return {
      id,
      label: id,
      kind: input.mode === "demo" ? "demo" : "import",
      status: input.mode === "demo" ? "demo" : "connected",
      metrics: [...new Set(sourceRows.map((row) => row.metric))],
      lastUpdatedAt: sourceRows.length
        ? new Date(
            Math.max(...sourceRows.map((row) => row.observedMs)),
          ).toISOString()
        : null,
      attribution: null,
      connectionStatus: input.mode === "demo" ? "not_connected" : "connected",
      evidenceFreshness: quality.freshness,
      selectedEvidenceAt: new Date(
        Math.min(...sourceRows.map((row) => row.endMs)),
      ).toISOString(),
    };
  });
  const totalable = input.layer === "events" || input.layer === "tickets";
  const measured = points.flatMap((point) =>
    point.value === null ? [] : [point.value],
  );
  const latest =
    points
      .map((point) => point.observedAt)
      .sort()
      .at(-1) ?? null;
  return {
    mode: input.mode ?? "live",
    generatedAt: new Date(asOf).toISOString(),
    layer: input.layer,
    period: input.period,
    points,
    sources,
    notices: [...notices],
    modelVersion: MODEL_VERSION,
    measurement: {
      kind:
        layer.measurementKind ??
        (input.layer === "listeners"
          ? "cohort"
          : input.layer === "presence"
            ? "stock"
            : input.layer === "opportunity"
              ? "index"
              : input.layer === "momentum"
                ? "change"
                : "flow"),
      timeDirection: input.layer === "presence" ? "snapshot" : "past",
      periodStart: new Date(periodStart).toISOString(),
      periodEnd: new Date(asOf).toISOString(),
      unit: layer.unit,
      scoreModelVersion: MODEL_VERSION,
    },
    coverage: {
      registryVersion: GEOGRAPHY_REGISTRY_VERSION,
      sourceConnected: input.mode !== "demo" && input.observations.length > 0,
      geographies: geographies
        .filter((geography) => geography.kind !== "venue")
        .map((geography) => {
          const point = points.find(
            (candidate) => candidate.id === geography.id,
          );
          const hidden = suppressed.some(
            (row) =>
              row.geographyId === geography.id && row.endMs > periodStart,
          );
          return {
            geographyId: geography.id,
            status:
              point?.value === 0
                ? "measured_zero"
                : point
                  ? "measured"
                  : hidden
                    ? "suppressed"
                    : "missing",
            reason: point
              ? "Qualifying source evidence is present"
              : hidden
                ? "Evidence does not meet aggregate privacy thresholds"
                : "No qualifying source report for this scope and period",
          };
        }),
    },
    comparison: {
      eligible: comparable,
      groups: [...comparisonGroups].map(([key, pointIds]) => ({
        key,
        pointIds,
      })),
      reasons: comparable
        ? []
        : [
            "Choose compatible measured intervals, definitions, source coverage and complete components before making a strongest-market claim.",
          ],
    },
    summary: {
      visibleMarkets: points.length,
      totalValue:
        totalable && measured.length
          ? measured.reduce((sum, n) => sum + n, 0)
          : null,
      unit: layer.unit,
      strongestMarket: comparable
        ? (points.find((point) => point.score !== null)?.label ?? null)
        : null,
      lastObservedAt: latest,
      suppressedCount: suppressed.length,
    },
  };
}

/** A transparent pace scenario, deliberately not a probability or demand forecast. */
export function projectTicketPace(
  input: PaceProjectionInput,
): PaceProjection | null {
  const asOf = instant(input.asOf);
  if (
    !isCount(input.soldToDate) ||
    !Number.isFinite(input.daysUntilEvent) ||
    input.daysUntilEvent < 0 ||
    input.daysUntilEvent > 365
  )
    return null;
  if (
    input.capacity !== null &&
    (!isCount(input.capacity) || input.capacity < input.soldToDate)
  )
    return null;
  if (input.dailySales.length < 3 || input.dailySales.length > 28) return null;
  const rows = input.dailySales
    .map((row) => {
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(row.date)
        ? Date.parse(`${row.date}T00:00:00.000Z`)
        : NaN;
      const ms =
        Number.isFinite(parsed) &&
        new Date(parsed).toISOString().slice(0, 10) === row.date
          ? parsed
          : NaN;
      return { ms, sold: row.sold };
    })
    .sort((a, b) => a.ms - b.ms);
  const dayStart = Math.floor(asOf / DAY_MS) * DAY_MS;
  if (
    rows.some(
      (row) =>
        !Number.isFinite(row.ms) || !isCount(row.sold) || row.ms >= dayStart,
    )
  )
    return null;
  for (let i = 1; i < rows.length; i++)
    if (rows[i]!.ms - rows[i - 1]!.ms !== DAY_MS) return null;
  if (rows.at(-1)!.ms !== dayStart - DAY_MS) return null;
  const historySales = rows.reduce((sum, row) => sum + row.sold, 0);
  if (!isCount(historySales) || historySales > input.soldToDate) return null;
  const dailyPace = historySales / rows.length;
  const available =
    input.capacity === null
      ? Number.MAX_SAFE_INTEGER
      : input.capacity - input.soldToDate;
  const projectedAdditionalSales = Math.min(
    available,
    Math.round(dailyPace * input.daysUntilEvent),
  );
  const projectedTotalSales = input.soldToDate + projectedAdditionalSales;
  if (!isCount(projectedTotalSales)) return null;
  return {
    dailyPace: round(dailyPace, 2),
    projectedAdditionalSales,
    projectedTotalSales,
    daysOfHistory: rows.length,
    model: "linear-current-pace-v1",
    caveat:
      "Scenario if the recent daily pace continues. It does not estimate sellout probability, refunds, promotions or changes in demand.",
  };
}
