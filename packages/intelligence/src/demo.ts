import { buildHeatDataset } from "./engine.js";
import {
  DAY_MS,
  GEOGRAPHIES,
  GEOGRAPHY_REGISTRY_VERSION,
  MODEL_VERSION,
  PERIOD_DAYS,
} from "./registry.js";
import type {
  AggregateObservation,
  DemoDatasetOptions,
  Geography,
  HeatDataset,
  HeatSource,
  Metric,
  Period,
} from "./types.js";

export const DEMO_AS_OF = "2026-12-04T18:00:00.000Z";
export const DEMO_WORKSPACE_ID = "demo-heat-workspace";
export const DEMO_ARTIST_ID = "demo-artist";

export const DEMO_SOURCES: readonly HeatSource[] = [
  {
    id: "demo-flow",
    label: "Flow · synthetic activity",
    kind: "demo",
    status: "demo",
    metrics: ["streams", "event_interest"],
    lastUpdatedAt: DEMO_AS_OF,
    attribution: "Synthetic fixture; no connected account",
  },
  {
    id: "demo-tourify",
    label: "Tourify · synthetic sales",
    kind: "demo",
    status: "demo",
    metrics: ["tickets_sold", "ticket_capacity"],
    lastUpdatedAt: DEMO_AS_OF,
    attribution: "Synthetic fixture; no ticket transactions",
  },
  {
    id: "demo-listener-import",
    label: "Artist report · synthetic listeners",
    kind: "demo",
    status: "demo",
    metrics: ["listeners"],
    lastUpdatedAt: DEMO_AS_OF,
    attribution: "Synthetic fixture; no streaming-provider connection",
  },
  {
    id: "demo-video-import",
    label: "Video report · synthetic views",
    kind: "demo",
    status: "demo",
    metrics: ["views"],
    lastUpdatedAt: DEMO_AS_OF,
    attribution: "Synthetic fixture; video views are not listeners",
  },
  {
    id: "demo-area-activity",
    label: "Area activity · synthetic aggregates",
    kind: "demo",
    status: "demo",
    metrics: ["presence"],
    lastUpdatedAt: DEMO_AS_OF,
    attribution: "Synthetic aggregate fixture; no device locations",
  },
];

export const DEMO_EVENT_GEOGRAPHIES: readonly Geography[] = [
  {
    id: "demo-event-desert-frequency",
    label: "Desert Frequency · demo event",
    lat: 36.1545,
    lng: -115.1525,
    kind: "venue",
    parentId: "us-nv-las-vegas",
    countryCode: "US",
    timezone: "America/Los_Angeles",
  },
  {
    id: "demo-event-neon-afterhours",
    label: "Neon Afterhours · demo event",
    lat: 36.1695,
    lng: -115.1398,
    kind: "venue",
    parentId: "us-nv-las-vegas",
    countryCode: "US",
    timezone: "America/Los_Angeles",
  },
  {
    id: "demo-event-poolside-sessions",
    label: "Poolside Sessions · demo event",
    lat: 36.1114,
    lng: -115.1739,
    kind: "venue",
    parentId: "us-nv-las-vegas",
    countryCode: "US",
    timezone: "America/Los_Angeles",
  },
  {
    id: "demo-event-sunset-sound",
    label: "Sunset Sound · demo event",
    lat: 36.1001,
    lng: -115.1199,
    kind: "venue",
    parentId: "us-nv-las-vegas",
    countryCode: "US",
    timezone: "America/Los_Angeles",
  },
  {
    id: "demo-event-warehouse-social",
    label: "Warehouse Social · demo event",
    lat: 36.142,
    lng: -115.1595,
    kind: "venue",
    parentId: "us-nv-las-vegas",
    countryCode: "US",
    timezone: "America/Los_Angeles",
  },
];

// Each metric is independently authored. Ticket demand is not fabricated from listener
// geography, and none of these numbers is an observation of the actual named city.
const MARKETS = [
  {
    id: "us-nv-las-vegas",
    listeners: 12_480,
    streams: 81_900,
    views: 44_500,
    tickets_sold: 1_284,
    ticket_capacity: 2_100,
    event_interest: 4_620,
    presence: 286,
    growth: [18, 12, 9, 38, 0, 26],
  },
  {
    id: "us-ca-los-angeles",
    listeners: 24_360,
    streams: 144_200,
    views: 197_600,
    tickets_sold: 2_168,
    ticket_capacity: 4_000,
    event_interest: 6_910,
    presence: 432,
    growth: [23, 16, 34, 19, 0, 28],
  },
  {
    id: "us-az-phoenix",
    listeners: 8_920,
    streams: 35_700,
    views: 63_900,
    tickets_sold: 962,
    ticket_capacity: 1_800,
    event_interest: 3_480,
    presence: 121,
    growth: [37, 29, 18, 52, 0, 41],
  },
  {
    id: "us-ca-san-diego",
    listeners: 7_540,
    streams: 59_600,
    views: 29_800,
    tickets_sold: 1_410,
    ticket_capacity: 2_200,
    event_interest: 2_370,
    presence: 173,
    growth: [12, 8, -6, 24, 0, 11],
  },
  {
    id: "us-co-denver",
    listeners: 10_780,
    streams: 72_800,
    views: 87_400,
    tickets_sold: 638,
    ticket_capacity: 1_500,
    event_interest: 3_890,
    presence: 84,
    growth: [31, 42, 28, 11, 0, 33],
  },
  {
    id: "us-ca-san-francisco",
    listeners: 9_630,
    streams: 48_200,
    views: 101_300,
    tickets_sold: 846,
    ticket_capacity: 1_650,
    event_interest: 2_180,
    presence: 38,
    growth: [-4, 7, 16, -8, 0, 5],
  },
  {
    id: "us-tx-austin",
    listeners: 6_140,
    streams: 66_500,
    views: 37_200,
    tickets_sold: 521,
    ticket_capacity: 1_200,
    event_interest: 4_230,
    presence: 142,
    growth: [46, 58, 31, 63, 0, 49],
  },
  {
    id: "us-or-portland",
    listeners: 4_810,
    streams: 21_700,
    views: 18_300,
    tickets_sold: 292,
    ticket_capacity: 900,
    event_interest: 1_130,
    presence: 22,
    growth: [9, -3, 7, 6, 0, 4],
  },
  {
    id: "us-wa-seattle",
    listeners: 8_260,
    streams: 46_400,
    views: 72_100,
    tickets_sold: 704,
    ticket_capacity: 1_350,
    event_interest: 2_920,
    presence: 96,
    growth: [17, 21, 12, 27, 0, 19],
  },
] as const;

const DEMO_METRICS = [
  "listeners",
  "streams",
  "views",
  "tickets_sold",
  "ticket_capacity",
  "event_interest",
] as const;
const SCALE: Record<Metric, Record<Period, number>> = {
  listeners: { "24h": 0.08, "7d": 0.37, "30d": 1 },
  streams: { "24h": 0.035, "7d": 0.26, "30d": 1 },
  views: { "24h": 0.045, "7d": 0.31, "30d": 1 },
  tickets_sold: { "24h": 0.025, "7d": 0.24, "30d": 1 },
  ticket_capacity: { "24h": 1, "7d": 1, "30d": 1 },
  event_interest: { "24h": 0.06, "7d": 0.31, "30d": 1 },
  presence: { "24h": 1, "7d": 1, "30d": 1 },
  verified_attendance: { "24h": 0.03, "7d": 0.3, "30d": 1 },
};

function referenceTime(asOf: Date | string | undefined): number {
  const ms =
    asOf instanceof Date ? asOf.getTime() : Date.parse(asOf ?? DEMO_AS_OF);
  if (!Number.isFinite(ms))
    throw new Error("A valid demo asOf timestamp is required");
  return ms;
}

export function createDemoObservations(
  asOf?: Date | string,
): AggregateObservation[] {
  const anchor = referenceTime(asOf);
  const output: AggregateObservation[] = [];
  for (const market of MARKETS) {
    for (const period of ["24h", "7d", "30d"] as const) {
      const duration = PERIOD_DAYS[period] * DAY_MS;
      // Portland deliberately demonstrates incomplete and stale source coverage.
      const staleGap =
        market.id === "us-or-portland"
          ? { "24h": 12 / 24, "7d": 3, "30d": 8 }[period] * DAY_MS
          : 0;
      for (const [metricIndex, metric] of DEMO_METRICS.entries()) {
        const sourceId =
          metric === "listeners"
            ? "demo-listener-import"
            : metric === "views"
              ? "demo-video-import"
              : metric === "tickets_sold" || metric === "ticket_capacity"
                ? "demo-tourify"
                : "demo-flow";
        const current = Math.round(market[metric] * SCALE[metric][period]);
        const previous = Math.round(
          current / (1 + market.growth[metricIndex]! / 100),
        );
        for (const prior of [false, true]) {
          const offset = prior ? duration : 0;
          const id = `demo:${market.id}:${metric}:${period}:${prior ? "previous" : "current"}`;
          const end = anchor - offset - staleGap;
          output.push({
            id,
            sourceRecordId: id,
            workspaceId: DEMO_WORKSPACE_ID,
            sourceId,
            metric,
            subjectType: "artist",
            subjectId: DEMO_ARTIST_ID,
            geographyId: market.id,
            periodStart: new Date(anchor - offset - duration).toISOString(),
            periodEnd: new Date(end).toISOString(),
            observedAt: new Date(end).toISOString(),
            value: prior ? previous : current,
            sampleSize:
              metric === "ticket_capacity"
                ? null
                : Math.max(
                    20,
                    Math.round(
                      market.listeners * SCALE.listeners[period] * 0.6,
                    ),
                  ),
            evidence:
              sourceId === "demo-listener-import" ||
              sourceId === "demo-video-import"
                ? "reported"
                : "observed",
          });
        }
      }
    }
    const id = `demo:${market.id}:presence`;
    const presenceEnd = Math.floor(anchor / 3_600_000) * 3_600_000;
    output.push({
      id,
      sourceRecordId: id,
      workspaceId: DEMO_WORKSPACE_ID,
      sourceId: "demo-area-activity",
      metric: "presence",
      subjectType: "artist",
      subjectId: DEMO_ARTIST_ID,
      geographyId: market.id,
      periodStart: new Date(presenceEnd - 3_600_000).toISOString(),
      periodEnd: new Date(presenceEnd).toISOString(),
      observedAt: new Date(presenceEnd).toISOString(),
      value: market.presence,
      sampleSize: market.presence,
      evidence: "observed",
    });
  }
  for (const [index, event] of DEMO_EVENT_GEOGRAPHIES.entries()) {
    for (const period of ["24h", "7d", "30d"] as const) {
      const duration = PERIOD_DAYS[period] * DAY_MS;
      for (const prior of [false, true]) {
        const offset = prior ? duration : 0;
        const id = `demo:${event.id}:${period}:${prior ? "previous" : "current"}`;
        const base = [764, 520, 312, 226, 418][index]!;
        const value = Math.round(
          base *
            { "24h": 1, "7d": 2.7, "30d": 5.4 }[period] *
            (prior ? [0.75, 0.85, 1.12, 0.78, 0.81][index]! : 1),
        );
        output.push({
          id,
          sourceRecordId: id,
          workspaceId: DEMO_WORKSPACE_ID,
          sourceId: "demo-flow",
          metric: "event_interest",
          subjectType: "event",
          subjectId: event.id,
          geographyId: event.id,
          periodStart: new Date(anchor - offset - duration).toISOString(),
          periodEnd: new Date(anchor - offset).toISOString(),
          observedAt: new Date(anchor - offset).toISOString(),
          value,
          sampleSize: Math.round(value * 0.7),
          evidence: "observed",
        });
      }
    }
  }
  return output;
}

export function createDemoDataset(
  options: DemoDatasetOptions = {},
): HeatDataset {
  const asOf = new Date(referenceTime(options.asOf)).toISOString();
  const layer = options.layer ?? "opportunity";
  if (layer === "events") {
    const period = options.period ?? "7d",
      anchor = Date.parse(asOf),
      end = anchor + PERIOD_DAYS[period] * DAY_MS;
    const points = DEMO_EVENT_GEOGRAPHIES.map((geography, index) => {
      const startsAt = new Date(
        anchor + ((end - anchor) * (index + 1)) / 6,
      ).toISOString();
      return {
        id: geography.id,
        label: geography.label,
        lat: geography.lat,
        lng: geography.lng,
        value: 1,
        score: [82, 67, 45, 38, 61][index]!,
        unit: "events",
        confidence: "medium" as const,
        freshness: "fresh" as const,
        observedAt: asOf,
        sampleSize: null,
        trendPct: null,
        reasons: [
          "Synthetic published event for demonstration",
          `Starts ${startsAt}`,
          "Event discovery is not a ticket-sales forecast",
        ],
        metrics: { events: 1, heat_score: [82, 67, 45, 38, 61][index]! },
        sourceIds: ["demo-events"],
        metricDefinition: "published-event-listing-v1",
        event: {
          id: geography.id,
          startsAt,
          endsAt: new Date(Date.parse(startsAt) + 3 * 3_600_000).toISOString(),
          localDate: new Intl.DateTimeFormat("en-CA", {
            timeZone: geography.timezone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date(startsAt)),
          timePrecision: "exact" as const,
          timezone: geography.timezone,
          status: "scheduled",
          venueId: null,
          venueName: [
            "Arts District · sample venue",
            "Downtown · sample venue",
            "The Strip · sample venue",
            "Sunset Park · sample venue",
            "Warehouse District · sample venue",
          ][index]!,
          venueAddress: null,
          ticketUrl: null,
          detailUrl: null,
          logisticsStatus: "published" as const,
        },
        comparison: {
          eligible: false,
          key: null,
          reasons: ["Event discovery is not a cross-market demand ranking"],
          components: ["published-event-listing-v1"],
        },
        provenance: {
          sourceObservedAt: asOf,
          sourceSyncedAt: asOf,
          scoreCalculatedAt: asOf,
          scoreModelVersion: "heat-v0.2-source-prior",
          observationIds: [],
          metricDefinitions: ["published-event-listing-v1"],
        },
      };
    });
    return {
      mode: "demo",
      generatedAt: asOf,
      layer,
      period,
      points,
      sources: [
        {
          id: "demo-events",
          label: "HEAT · synthetic published events",
          kind: "demo",
          status: "demo",
          metrics: ["events"],
          lastUpdatedAt: asOf,
          attribution: "Synthetic listings; no connected provider",
          evidenceFreshness: "fresh",
        },
      ],
      notices: [
        "Demonstration data only. These upcoming listings are synthetic; no real tickets or availability are implied.",
      ],
      summary: {
        visibleMarkets: points.length,
        totalValue: points.length,
        unit: "events",
        strongestMarket: null,
        lastObservedAt: asOf,
        suppressedCount: 0,
      },
      modelVersion: MODEL_VERSION,
      measurement: {
        kind: "listing",
        timeDirection: "future",
        periodStart: asOf,
        periodEnd: new Date(end).toISOString(),
        unit: "events",
        scoreModelVersion: "heat-v0.2-source-prior",
      },
      coverage: {
        registryVersion: GEOGRAPHY_REGISTRY_VERSION,
        sourceConnected: false,
        geographies: [],
        periodStart: asOf,
        periodEnd: new Date(end).toISOString(),
      },
    };
  }
  const sources = DEMO_SOURCES.map((source) => ({
    ...source,
    metrics: [...source.metrics],
    lastUpdatedAt: asOf,
  }));
  return buildHeatDataset({
    observations: createDemoObservations(asOf),
    workspaceId: DEMO_WORKSPACE_ID,
    layer,
    period: options.period ?? "7d",
    asOf,
    mode: "demo",
    sources,
    geographies: [...GEOGRAPHIES, ...DEMO_EVENT_GEOGRAPHIES],
    artistId: options.artistId ?? DEMO_ARTIST_ID,
  });
}
