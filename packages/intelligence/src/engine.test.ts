import { describe, expect, it } from "vitest";
import { createDemoDataset, createDemoObservations, DEMO_AS_OF, DEMO_WORKSPACE_ID } from "./demo.js";
import { buildHeatDataset, projectTicketPace } from "./engine.js";
import { GEOGRAPHIES } from "./registry.js";
import type { AggregateObservation, BuildHeatDatasetInput, LayerId } from "./types.js";

const AS_OF = "2026-12-04T18:00:00.000Z";
const START = "2026-11-27T18:00:00.000Z";
const PREVIOUS = "2026-11-20T18:00:00.000Z";
function observation(overrides: Partial<AggregateObservation> = {}): AggregateObservation {
  return {
    id: "one", sourceRecordId: "one", workspaceId: "workspace-a", sourceId: "tourify",
    metric: "tickets_sold", subjectType: "artist", subjectId: "artist-a", geographyId: "us-nv-las-vegas",
    periodStart: START, periodEnd: AS_OF, observedAt: AS_OF, value: 100, sampleSize: 100, evidence: "observed",
    ...overrides,
  };
}
function dataset(rows: AggregateObservation[], layer: LayerId = "tickets", overrides: Partial<BuildHeatDatasetInput> = {}) {
  return buildHeatDataset({ observations: rows, workspaceId: "workspace-a", artistId: "artist-a", layer, period: "7d", asOf: AS_OF, ...overrides });
}

describe("tenant, subject and time boundaries", () => {
  it("never fills a live empty state with demo data or zero observations", () => {
    const result = dataset([]);
    expect(result.mode).toBe("live");
    expect(result.points).toEqual([]);
    expect(result.summary.totalValue).toBeNull();
  });

  it("requires the workspace AND artist entity to match", () => {
    const result = dataset([
      observation(),
      observation({ id: "other-workspace", sourceRecordId: "other-workspace", workspaceId: "workspace-b", value: 999 }),
      observation({ id: "other-artist", sourceRecordId: "other-artist", subjectId: "artist-b", value: 888 }),
      observation({ id: "event-same-id", sourceRecordId: "event-same-id", subjectType: "event", value: 777 }),
    ]);
    expect(result.points[0]?.value).toBe(100);
    expect(result.points[0]?.metrics.tickets_sold).toBe(100);
  });

  it("rejects future observations, future windows, malformed counts and unsupported geography", () => {
    const rows = [
      observation({ observedAt: "2026-12-05T18:00:00.000Z" }),
      observation({ id: "future-end", sourceRecordId: "future-end", periodEnd: "2026-12-05T18:00:00.000Z" }),
      observation({ id: "negative", sourceRecordId: "negative", value: -1 }),
      observation({ id: "nan", sourceRecordId: "nan", value: Number.NaN }),
      observation({ id: "unknown-city", sourceRecordId: "unknown-city", geographyId: "arbitrary-user-location" }),
    ];
    const result = dataset(rows);
    expect(result.points).toEqual([]);
    expect(result.notices.join(" ")).toContain("future-dated");
    expect(result.notices.join(" ")).toContain("supported public geography");
  });

  it("does not expose any market outside the canonical public centers", () => {
    const result = dataset([observation()]);
    const center = GEOGRAPHIES.find((geo) => geo.id === "us-nv-las-vegas")!;
    expect(result.points[0]).toMatchObject({ lat: center.lat, lng: center.lng });
    expect(result.points[0]).not.toHaveProperty("subjectId");
    expect(result.points[0]).not.toHaveProperty("workspaceId");
  });

  it("refuses mixed parent/child subject namespaces until a reporting level is selected", () => {
    const rows = [
      observation({ value: 300 }),
      observation({ id: "event-one", sourceRecordId: "event-one", subjectType: "event", subjectId: "event-one", value: 100 }),
      observation({ id: "event-two", sourceRecordId: "event-two", subjectType: "event", subjectId: "event-two", value: 200 }),
    ];
    const input = { observations: rows, workspaceId: "workspace-a", period: "7d" as const, layer: "tickets" as const, asOf: AS_OF };
    const mixed = buildHeatDataset(input);
    expect(mixed.points).toEqual([]);
    expect(mixed.summary.totalValue).toBeNull();
    expect(mixed.notices.join(" ")).toContain("Choose one subject type");
    const events = buildHeatDataset({ ...input, subjectType: "event" });
    expect(events.points[0]?.value).toBe(300);
    expect(events.summary.totalValue).toBe(300);
    expect(buildHeatDataset({ ...input, subjectType: "artist" }).points[0]?.value).toBe(300);
  });
});

describe("deduplication and defensible aggregation", () => {
  it("uses the latest revision, not the sum of a corrected report", () => {
    const earlier = observation({ id: "revision-1", sourceRecordId: "same-record", periodEnd: "2026-12-04T16:00:00.000Z", observedAt: "2026-12-04T16:00:00.000Z", value: 140 });
    const corrected = { ...earlier, id: "revision-2", observedAt: AS_OF, value: 80 };
    expect(dataset([earlier, corrected]).points[0]?.value).toBe(80);
  });

  it("resolves an exact aggregate window duplicated under different record IDs", () => {
    const earlier = observation({ id: "first", sourceRecordId: "first", periodEnd: "2026-12-04T16:00:00.000Z", observedAt: "2026-12-04T16:00:00.000Z", value: 120 });
    const later = { ...earlier, id: "second", sourceRecordId: "second", observedAt: AS_OF, value: 90 };
    expect(dataset([earlier, later]).points[0]?.value).toBe(90);
  });

  it("sums disjoint ticket windows without adding a nested summary twice", () => {
    const first = observation({ id: "day-1", sourceRecordId: "day-1", periodStart: "2026-12-02T18:00:00.000Z", periodEnd: "2026-12-03T18:00:00.000Z", value: 40 });
    const second = observation({ id: "day-2", sourceRecordId: "day-2", periodStart: "2026-12-03T18:00:00.000Z", value: 60 });
    expect(dataset([first, second]).points[0]?.value).toBe(100);
    const summary = observation({ id: "weekly", sourceRecordId: "weekly", value: 300 });
    expect(dataset([first, second, summary]).points[0]?.value).toBe(300);
  });

  it("does not sum partially overlapping windows from the same source", () => {
    const a = observation({ id: "a", sourceRecordId: "a", periodStart: "2026-11-28T18:00:00.000Z", periodEnd: "2026-12-02T18:00:00.000Z", value: 60 });
    const b = observation({ id: "b", sourceRecordId: "b", periodStart: "2026-11-30T18:00:00.000Z", value: 80 });
    expect(dataset([a, b]).points[0]?.value).toBe(80);
  });

  it("includes a complete daily provider report after midnight without prorating it or losing its comparable baseline", () => {
    const current = observation({ metric: "listeners", periodStart: "2026-12-03T00:00:00.000Z", periodEnd: "2026-12-04T00:00:00.000Z", observedAt: "2026-12-04T02:00:00.000Z", value: 100 });
    const prior = observation({ id: "prior", sourceRecordId: "prior", metric: "listeners", periodStart: "2026-12-02T00:00:00.000Z", periodEnd: "2026-12-03T00:00:00.000Z", observedAt: "2026-12-03T02:00:00.000Z", value: 80 });
    const result = dataset([current, prior], "listeners", { period: "24h" });
    expect(result.points[0]?.value).toBe(100);
    expect(result.points[0]?.trendPct).toBe(25);
    expect(result.points[0]).toMatchObject({ periodStart: "2026-12-03T00:00:00.000Z", periodEnd: "2026-12-04T00:00:00.000Z" });
    expect(result.points[0]?.reasons.join(" ")).toContain("Latest completed 24h source window");
  });

  it("does not add a partial tail onto a full requested-duration report", () => {
    const fullWeek = observation({ id: "full", sourceRecordId: "full", periodStart: "2026-11-27T00:00:00.000Z", periodEnd: "2026-12-04T00:00:00.000Z", observedAt: "2026-12-04T02:00:00.000Z", value: 300 });
    const tail = observation({ id: "tail", sourceRecordId: "tail", periodStart: "2026-12-04T00:00:00.000Z", periodEnd: "2026-12-04T17:00:00.000Z", value: 20 });
    expect(dataset([fullWeek, tail]).points[0]?.value).toBe(300);
  });

  it("does not substitute a broad weekly cohort for a shorter daily request", () => {
    expect(dataset([observation({ metric: "listeners", value: 1_000 })], "listeners", { period: "24h" }).points).toEqual([]);
  });

  it("keeps one listener cohort instead of inventing cross-provider unique listeners", () => {
    const a = observation({ metric: "listeners", sourceId: "provider-a", value: 100 });
    const b = observation({ id: "b", sourceRecordId: "b", metric: "listeners", sourceId: "provider-b", value: 150 });
    const result = dataset([a, b], "listeners");
    expect(result.points[0]?.value).toBe(150);
    expect(result.points[0]?.sourceIds).toEqual(["provider-b"]);
    expect(result.summary.totalValue).toBeNull();
    expect(result.notices.join(" ")).toContain("not a cross-platform");
  });

  it("does not add unique listeners over different days", () => {
    const a = observation({ metric: "listeners", periodStart: "2026-12-02T18:00:00.000Z", periodEnd: "2026-12-03T18:00:00.000Z", value: 100 });
    const b = observation({ id: "b", sourceRecordId: "b", metric: "listeners", periodStart: "2026-12-03T18:00:00.000Z", value: 120 });
    expect(dataset([a, b], "listeners").points[0]?.value).toBe(120);
  });

  it("never treats streams or video views as listener counts", () => {
    const result = dataset([
      observation({ metric: "streams", value: 100_000 }),
      observation({ id: "video", sourceRecordId: "video", metric: "views", value: 200_000 }),
    ], "listeners");
    expect(result.points).toEqual([]);
    expect(result.summary.totalValue).toBeNull();
  });

  it("distinguishes measured zero ticket sales from missing sales", () => {
    const missing = dataset([observation({ metric: "ticket_capacity", value: 200 })]);
    const zero = dataset([observation({ value: 0 })]);
    expect(missing.points[0]?.value).toBeNull();
    expect(missing.points[0]?.confidence).toBe("unavailable");
    expect(zero.points[0]?.value).toBe(0);
    expect(zero.points[0]?.score).toBe(0);
    expect(zero.summary.totalValue).toBe(0);
  });

  it("uses the latest capacity snapshot, never adding capacities over time or preferring an old wider window", () => {
    const older = observation({ id: "old-capacity", sourceRecordId: "old-capacity", metric: "ticket_capacity", value: 1_000, periodEnd: "2026-12-03T18:00:00.000Z", observedAt: "2026-12-03T18:00:00.000Z" });
    const latest = observation({ id: "new-capacity", sourceRecordId: "new-capacity", metric: "ticket_capacity", value: 750, periodStart: "2026-12-04T17:00:00.000Z" });
    const result = dataset([older, latest, observation()]);
    expect(result.points[0]?.metrics.ticket_capacity).toBe(750);
    expect(result.points[0]?.value).toBe(100);
  });

  it("adds capacity across distinct events while deduplicating repeated snapshots and providers for the same event", () => {
    const rows = [
      observation({ id: "event-a-old", sourceRecordId: "event-a-old", metric: "ticket_capacity", subjectType: "event", subjectId: "a", value: 1_000, periodEnd: "2026-12-03T18:00:00.000Z", observedAt: "2026-12-03T18:00:00.000Z" }),
      observation({ id: "event-a-new", sourceRecordId: "event-a-new", sourceId: "provider-b", metric: "ticket_capacity", subjectType: "event", subjectId: "a", value: 750 }),
      observation({ id: "event-b", sourceRecordId: "event-b", metric: "ticket_capacity", subjectType: "event", subjectId: "b", value: 500 }),
    ];
    const result = buildHeatDataset({ observations: rows, workspaceId: "workspace-a", subjectType: "event", layer: "tickets", period: "7d", asOf: AS_OF });
    expect(result.points[0]?.metrics.ticket_capacity).toBe(1_250);
    expect(result.points[0]?.value).toBeNull();
  });
});

describe("privacy suppression and evidence quality", () => {
  it("suppresses small listener cohorts before they can be merged to pass a threshold", () => {
    const result = dataset([
      observation({ metric: "listeners", value: 12, sampleSize: 12, sourceId: "a" }),
      observation({ id: "b", sourceRecordId: "b", metric: "listeners", value: 14, sampleSize: 14, sourceId: "b" }),
    ], "listeners");
    expect(result.points).toEqual([]);
    expect(result.summary.suppressedCount).toBe(2);
    expect(result.sources).toEqual([]);
  });

  it("does not leak suppressed values through secondary metrics or opportunity scores", () => {
    const result = dataset([
      observation(),
      observation({ id: "small-audience", sourceRecordId: "small-audience", metric: "listeners", value: 18, sampleSize: 18 }),
    ], "opportunity");
    expect(result.points[0]?.score).toBeNull();
    expect(result.points[0]?.metrics.listeners).toBeNull();
    expect(JSON.stringify(result)).not.toContain('"listeners":18');
  });

  it("applies a downward correction before suppression so the old large cohort cannot survive", () => {
    const earlier = observation({ metric: "listeners", id: "large", sourceRecordId: "cohort", periodEnd: "2026-12-04T16:00:00.000Z", observedAt: "2026-12-04T16:00:00.000Z", value: 100 });
    const correction = { ...earlier, id: "small", observedAt: AS_OF, value: 15, sampleSize: 15 };
    expect(dataset([earlier, correction], "listeners").points).toEqual([]);
  });

  it("requires an audience sample and a larger minimum for aggregate presence", () => {
    const hour = { periodStart: "2026-12-04T17:00:00.000Z" };
    expect(dataset([observation({ metric: "listeners", sampleSize: null })], "listeners").points).toEqual([]);
    expect(dataset([observation({ ...hour, metric: "presence", value: 49, sampleSize: 49 })], "presence").points).toEqual([]);
    expect(dataset([observation({ ...hour, metric: "presence", value: 3, sampleSize: 100 })], "presence").points).toEqual([]);
    expect(dataset([observation({ ...hour, metric: "presence", value: 50, sampleSize: 50 })], "presence").points[0]?.value).toBe(50);
  });

  it("returns one presence snapshot rather than summing people across time", () => {
    const early = observation({ metric: "presence", periodStart: "2026-12-04T12:00:00.000Z", periodEnd: "2026-12-04T13:00:00.000Z", value: 300 });
    const late = observation({ id: "latest", sourceRecordId: "latest", metric: "presence", periodStart: "2026-12-04T17:00:00.000Z", value: 120 });
    expect(dataset([early, late], "presence").points[0]?.value).toBe(120);
  });

  it("requires exact UTC hour presence buckets and never treats yesterday's count as fresh in a monthly view", () => {
    const wide = observation({ metric: "presence", periodStart: "2026-12-04T16:00:00.000Z" });
    const shifted = observation({ metric: "presence", periodStart: "2026-12-04T16:30:00.000Z", periodEnd: "2026-12-04T17:30:00.000Z" });
    expect(dataset([wide, shifted], "presence").points).toEqual([]);
    const yesterday = observation({ metric: "presence", periodStart: "2026-12-03T17:00:00.000Z", periodEnd: "2026-12-03T18:00:00.000Z", observedAt: "2026-12-03T18:00:00.000Z" });
    expect(dataset([yesterday], "presence", { period: "30d" }).points[0]).toMatchObject({ freshness: "stale", confidence: "low" });
  });

  it("reduces confidence for stale or estimated data", () => {
    const stale = dataset([observation({ periodEnd: "2026-12-01T18:00:00.000Z", observedAt: "2026-12-01T18:00:00.000Z" })]);
    expect(stale.points[0]).toMatchObject({ freshness: "stale", confidence: "low" });
    const estimated = dataset([observation({ evidence: "estimated" })]);
    expect(estimated.points[0]).toMatchObject({ freshness: "fresh", confidence: "low" });
  });
});

describe("comparable change and opportunity scoring", () => {
  it("computes change only from the same source and comparable completed windows", () => {
    const prior = observation({ id: "prior", sourceRecordId: "prior", periodStart: PREVIOUS, periodEnd: START, observedAt: START, value: 50 });
    expect(dataset([observation(), prior], "momentum").points[0]?.trendPct).toBe(100);
    expect(dataset([observation(), { ...prior, sourceId: "another-provider" }], "momentum").points[0]?.trendPct).toBeNull();
    expect(dataset([observation(), { ...prior, periodStart: "2026-11-23T18:00:00.000Z" }], "momentum").points[0]?.trendPct).toBeNull();
  });

  it("does not manufacture percent growth from zero, while preserving measured unchanged zero", () => {
    const prior = observation({ id: "prior", sourceRecordId: "prior", periodStart: PREVIOUS, periodEnd: START, observedAt: START, value: 0 });
    expect(dataset([observation(), prior], "momentum").points[0]?.trendPct).toBeNull();
    expect(dataset([observation({ value: 0 }), prior], "momentum").points[0]?.trendPct).toBe(0);
  });

  it("requires all three evidence families for the v2 composite while retaining partial metrics", () => {
    const audience = observation({ metric: "listeners", value: 1_000 });
    expect(dataset([audience], "opportunity").points[0]?.score).toBeNull();
    const streams = observation({ metric: "streams", value: 10_000 });
    const views = observation({ id: "views", sourceRecordId: "views", metric: "views", value: 20_000 });
    expect(dataset([streams, views], "opportunity").points[0]?.score).toBeNull();
    const tickets = observation({ id: "tickets", sourceRecordId: "tickets", value: 300 });
    expect(dataset([audience,tickets],"opportunity").points[0]?.score).toBeNull();
    const interest=observation({id:"interest",sourceRecordId:"interest",metric:"event_interest",value:100});
    const result = dataset([audience, tickets,interest], "opportunity");
    expect(result.points[0]?.score).toBeGreaterThan(0);
    expect(result.points[0]?.score).toBeLessThanOrEqual(100);
    expect(result.points[0]?.reasons.join(" ")).toContain("not a sellout probability");
  });

  it("keeps a market score stable when unrelated markets enter the viewport", () => {
    const rows = [observation({ metric: "listeners", value: 1_000 }), observation({ id: "tickets", sourceRecordId: "tickets", value: 300 })];
    const alone = dataset(rows, "opportunity").points.find((point) => point.id === "us-nv-las-vegas");
    const otherMarket = rows.map((row) => ({ ...row, id: `other-${row.id}`, sourceRecordId: `other-${row.sourceRecordId}`, geographyId: "us-ca-los-angeles", value: 100_000 }));
    const together = dataset([...rows, ...otherMarket], "opportunity").points.find((point) => point.id === "us-nv-las-vegas");
    expect(together?.score).toBe(alone?.score);
  });

  it("produces deterministic results without mutating caller observations", () => {
    const rows = [observation(), observation({ id: "other", sourceRecordId: "other", geographyId: "us-ca-los-angeles", value: 200 })];
    const before = JSON.stringify(rows);
    expect(dataset(rows)).toEqual(dataset([...rows].reverse()));
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe("explicit demo fixtures and bounded pace scenarios", () => {
  it("has reproducible synthetic markets and event locations with explicit demo provenance", () => {
    const result = createDemoDataset({ layer: "opportunity", period: "7d" });
    expect(result.mode).toBe("demo");
    expect(result.generatedAt).toBe(DEMO_AS_OF);
    expect(result.points).toHaveLength(9);
    expect(result.sources.every((source) => source.status === "demo")).toBe(true);
    expect(result.notices.join(" ")).toContain("synthetic");
    expect(createDemoDataset({ layer: "opportunity", period: "7d" })).toEqual(result);
    const events = createDemoDataset({ layer: "events" });
    expect(events.points).toHaveLength(5);
    expect(events.points.every((point) => point.label.includes("demo event"))).toBe(true);
  });

  it("keeps synthetic observations isolated from all real workspaces", () => {
    const result = dataset(createDemoObservations(), "listeners");
    expect(result.points).toEqual([]);
    expect(createDemoObservations().every((row) => row.workspaceId === DEMO_WORKSPACE_ID)).toBe(true);
  });

  it("projects transparent recent pace with a hard capacity ceiling", () => {
    const result = projectTicketPace({
      dailySales: [{ date: "2026-12-01", sold: 10 }, { date: "2026-12-02", sold: 20 }, { date: "2026-12-03", sold: 30 }],
      soldToDate: 100, capacity: 150, daysUntilEvent: 10, asOf: AS_OF,
    });
    expect(result).toMatchObject({ dailyPace: 20, projectedAdditionalSales: 50, projectedTotalSales: 150, daysOfHistory: 3 });
    expect(result?.caveat).toContain("does not estimate sellout probability");
  });

  it("rejects incomplete, stale, duplicate or insufficient pace history", () => {
    const base = { soldToDate: 100, capacity: null, daysUntilEvent: 5, asOf: AS_OF };
    expect(projectTicketPace({ ...base, dailySales: [{ date: "2026-12-03", sold: 10 }] })).toBeNull();
    expect(projectTicketPace({ ...base, dailySales: [{ date: "2026-12-01", sold: 10 }, { date: "2026-12-02", sold: 10 }, { date: "2026-12-04", sold: 10 }] })).toBeNull();
    expect(projectTicketPace({ ...base, dailySales: [{ date: "2026-12-01", sold: 10 }, { date: "2026-12-02", sold: 10 }, { date: "2026-12-02", sold: 10 }] })).toBeNull();
    expect(projectTicketPace({ ...base, dailySales: [{ date: "2026-11-30", sold: 10 }, { date: "2026-12-01", sold: 10 }, { date: "2026-12-02", sold: 10 }] })).toBeNull();
  });
});
