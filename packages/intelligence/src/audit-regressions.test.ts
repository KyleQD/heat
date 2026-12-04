import { describe, expect, it } from "vitest";
import {
  buildHeatDataset,
  createDemoDataset,
  GEOGRAPHIES,
  type AggregateObservation,
  type LayerId,
} from "./index.js";
const now = "2026-12-04T18:00:00.000Z",
  start = "2026-11-04T18:00:00.000Z";
const row = (
  id: string,
  overrides: Partial<AggregateObservation> = {},
): AggregateObservation => ({
  id,
  sourceRecordId: id,
  workspaceId: "w",
  sourceId: "tourify",
  metric: "tickets_sold",
  subjectType: "artist",
  subjectId: "artist",
  geographyId: "us-nv-las-vegas",
  periodStart: start,
  periodEnd: now,
  observedAt: now,
  value: 100,
  sampleSize: 100,
  evidence: "observed",
  ...overrides,
});
const build = (
  observations: AggregateObservation[],
  layer: LayerId = "tickets",
) =>
  buildHeatDataset({
    observations,
    workspaceId: "w",
    subjectType: "artist",
    subjectId: "artist",
    period: "30d",
    layer,
    asOf: now,
  });
describe("audited decision invariants", () => {
  it("counts one canonical inventory when providers mirror the same 100 tickets", () => {
    const result = build([
      row("tourify"),
      row("eventbrite", { sourceId: "eventbrite" }),
      row("capacity", { metric: "ticket_capacity", value: 150 }),
    ]);
    expect(result.points[0]?.value).toBe(100);
    expect(result.points[0]?.metrics.ticket_capacity).toBe(150);
  });
  it("adds only distinct explicit allocations, including allocations from the same provider", () => {
    expect(
      build([
        row("a", { coverage: { kind: "allocation", id: "channel-a" } }),
        row("b", { coverage: { kind: "allocation", id: "channel-b" } }),
      ]).points[0]?.value,
    ).toBe(200);
    expect(
      build([
        row("a", { coverage: { kind: "allocation", id: "channel-a" } }),
        row("b", {
          sourceId: "eventbrite",
          coverage: { kind: "allocation", id: "channel-a" },
        }),
      ]).points[0]?.value,
    ).toBe(100);
  });
  it("does not add channel allocations to a canonical total", () => {
    expect(
      build([
        row("total", { value: 180 }),
        row("a", {
          sourceId: "eventbrite",
          coverage: { kind: "allocation", id: "channel-a" },
        }),
      ]).points[0]?.value,
    ).toBe(180);
  });
  it("uses provisioned source authority and makes conflicting reports ineligible", () => {
    const point = build([
      row("primary", { authorityPriority: 100 }),
      row("other", { sourceId: "eventbrite", value: 130 }),
    ]).points[0]!;
    expect(point.value).toBe(100);
    expect(point.confidence).toBe("low");
    expect(point.comparison?.eligible).toBe(false);
    expect(point.reasons.join(" ")).toContain("Providers disagree");
  });
  it("does not rank 30-day cohorts against one-day cohorts", () => {
    const result = build(
      [
        row("month", { metric: "listeners", value: 2000 }),
        row("day", {
          metric: "listeners",
          geographyId: "us-az-phoenix",
          periodStart: "2026-12-03T18:00:00.000Z",
          value: 1900,
        }),
      ],
      "listeners",
    );
    expect(result.points).toHaveLength(2);
    expect(result.summary.strongestMarket).toBeNull();
    expect(result.comparison?.groups).toHaveLength(2);
    expect(result.comparison?.eligible).toBe(false);
    expect(result.points.every((point) => point.comparison?.eligible)).toBe(true);
    expect(new Set(result.points.map(point=>point.comparison?.key)).size).toBe(2);
  });
  it("abstains when losing a measured zero opportunity component", () => {
    const values = [
      row("audience", { metric: "listeners", value: 15000 }),
      row("tickets", { value: 5000 }),
      row("interest", { metric: "event_interest", value: 0 }),
    ];
    expect(build(values, "opportunity").points[0]?.score).toBe(80);
    const partial = build(values.slice(0, 2), "opportunity");
    expect(partial.points[0]?.score).toBeNull();
    expect(partial.points[0]?.metrics.listeners).toBe(15000);
    expect(partial.summary.strongestMarket).toBeNull();
  });
  it("keeps compatible selected peers eligible when another market uses a different window",()=>{
    const dataset=createDemoDataset({layer:"listeners",period:"7d",asOf:now});
    const selected=dataset.points.filter(point=>["Austin","Denver","Las Vegas"].includes(point.label));
    expect(selected).toHaveLength(3);
    expect(dataset.comparison?.eligible).toBe(false);
    expect(dataset.summary.strongestMarket).toBeNull();
    expect(dataset.comparison?.groups).toHaveLength(2);
    expect(selected.every(point=>point.comparison?.eligible)).toBe(true);
    expect(new Set(selected.map(point=>point.comparison?.key)).size).toBe(1);
    const portland=dataset.points.find(point=>point.label==="Portland")!;
    expect(portland.comparison?.key).not.toBe(selected[0]!.comparison?.key);
    expect(selected.every(point=>point.comparison?.reasons.length===0)).toBe(true);
  });
  it("does not compare different ticket measurement clocks", () => {
    const result = build([
      row("created", { metricDefinition: "net-paid-orders-created-v1" }),
      row("paid", {
        metricDefinition: "paid-tickets-completed-v1",
        geographyId: "us-az-phoenix",
      }),
    ]);
    expect(result.summary.strongestMarket).toBeNull();
    expect(result.points.map((point) => point.unit)).toContain(
      "net paid tickets by order-created date",
    );
  });
  it("source evidence freshness uses the selected old cohort, not a discarded fresh short report", () => {
    const result = build(
      [
        row("old", {
          metric: "listeners",
          periodStart: "2026-10-25T18:00:00.000Z",
          periodEnd: "2026-11-24T18:00:00.000Z",
          value: 2000,
        }),
        row("fresh", {
          metric: "listeners",
          periodStart: "2026-12-03T18:00:00.000Z",
          value: 100,
        }),
      ],
      "listeners",
    );
    expect(result.points[0]?.freshness).toBe("stale");
    expect(result.sources[0]?.evidenceFreshness).toBe("stale");
    expect(result.sources[0]?.connectionStatus).toBe("connected");
  });
  it("separates zero, suppressed and missing geographic coverage", () => {
    expect(
      build([row("zero", { value: 0 })]).coverage?.geographies.find(
        (geo) => geo.geographyId === "us-nv-las-vegas",
      )?.status,
    ).toBe("measured_zero");
    const audience = build(
      [row("small", { metric: "listeners", value: 10, sampleSize: 10 })],
      "listeners",
    );
    expect(
      audience.coverage?.geographies.find(
        (geo) => geo.geographyId === "us-nv-las-vegas",
      )?.status,
    ).toBe("suppressed");
    expect(
      audience.coverage?.geographies.find(
        (geo) => geo.geographyId === "us-az-phoenix",
      )?.status,
    ).toBe("missing");
  });
  it("accepts a reviewed additional geography through the registry input", () => {
    const geography = {
      id: "us-ny-new-york",
      label: "New York",
      kind: "metro" as const,
      lat: 40.7128,
      lng: -74.006,
      countryCode: "US",
      timezone: "America/New_York",
      version: "test-v2",
    };
    const result = buildHeatDataset({
      observations: [row("ny", { geographyId: geography.id })],
      workspaceId: "w",
      subjectType: "artist",
      layer: "tickets",
      period: "30d",
      asOf: now,
      geographies: [...GEOGRAPHIES, geography],
    });
    expect(result.points[0]?.label).toBe("New York");
  });
  it("uses future listing dates and event units for demo discovery", () => {
    const result = createDemoDataset({
      layer: "events",
      period: "7d",
      asOf: now,
    });
    expect(result.measurement?.timeDirection).toBe("future");
    expect(
      result.points.every(
        (point) =>
          point.value === 1 &&
          point.unit === "events" &&
          Date.parse(point.event!.startsAt!) > Date.parse(now),
      ),
    ).toBe(true);
    expect(result.sources[0]?.metrics).toEqual(["events"]);
  });
  it("never describes synthetic demonstration evidence as a real source connection", () => {
    for (const layer of [
      "events",
      "tickets",
      "listeners",
      "momentum",
      "opportunity",
      "presence",
    ] as const) {
      const dataset = createDemoDataset({ layer, asOf: now });
      expect(dataset.coverage?.sourceConnected).toBe(false);
      expect(
        dataset.sources.every(
          (source) => source.connectionStatus !== "connected",
        ),
      ).toBe(true);
    }
  });
});
