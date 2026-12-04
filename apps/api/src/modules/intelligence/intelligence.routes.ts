import type { FastifyInstance } from "fastify";
import {
  buildHeatDataset,
  getFreshnessThresholdMs,
  GEOGRAPHIES,
  GEOGRAPHY_REGISTRY_VERSION,
  LAYERS,
  METRIC_DEFINITIONS,
  MODEL_VERSION,
  VIEWPORT_LIMITS,
  type AggregateObservation,
  type HeatDataset,
  type HeatSource,
  type LayerId,
  type Period,
} from "@heat/intelligence";
import type { Env } from "../../env.js";
import { invalidRequest } from "../../lib/errors.js";
import { eventBudgetForZoom, RATE_LIMITS } from "../../lib/limits.js";
import { requireUser } from "../../plugins/auth.js";
import type { PgPoolLike } from "../types.js";
import {
  INTELLIGENCE_SOURCES,
  authenticateConnector,
  connectorAllowsBatch,
  parseConnectorCredentials,
} from "./connectors.js";
import {
  ingestObservations,
  intelligenceError,
  queryPublicIntelligenceEvents,
  queryWorkspaceObservations,
  type WorkspaceObservation,
} from "./intelligenceRepository.js";
import {
  DEFAULT_EVENT_BOUNDS,
  ingestSchema,
  mapQuerySchema,
  parseBounds,
  periodDuration,
  validateObservationTimes,
} from "./validation.js";
import {
  queryGeographies,
  registerIntelligenceOperations,
} from "./operations.js";
import { SCORING_MODEL_VERSION } from "../heat/engine.js";

function safePublicUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function sourcesForObservations(
  observations: readonly WorkspaceObservation[],
  now: Date,
  period: Period,
  layer: LayerId,
): HeatSource[] {
  const layerMetrics = LAYERS.find(
    (candidate) => candidate.id === layer,
  )!.metrics;
  const relevant = observations.filter((row) =>
    layerMetrics.includes(row.metric),
  );
  const sourceIds = [...new Set(relevant.map((row) => row.sourceId))];
  return sourceIds.map((id) => {
    const source = INTELLIGENCE_SOURCES.find(
      (candidate) => candidate.id === id,
    );
    const rows = relevant.filter((row) => row.sourceId === id);
    const latest = rows.reduce(
      (time, row) => Math.max(time, Date.parse(row.observedAt)),
      0,
    );
    const primaryMetric =
      layer === "listeners"
        ? "listeners"
        : layer === "presence"
          ? "presence"
          : null;
    const supportingRows =
      primaryMetric && rows.some((row) => row.metric === primaryMetric)
        ? rows.filter((row) => row.metric === primaryMetric)
        : rows;
    const supportingMetrics = [
      ...new Set(supportingRows.map((row) => row.metric)),
    ];
    const stale = supportingMetrics.some((metric) => {
      const latestMeasurement = supportingRows
        .filter((row) => row.metric === metric)
        .reduce(
          (time, row) =>
            Math.max(
              time,
              Math.min(Date.parse(row.observedAt), Date.parse(row.periodEnd)),
            ),
          0,
        );
      return (
        now.getTime() - latestMeasurement >
        getFreshnessThresholdMs(period, metric)
      );
    });
    const priority: NonNullable<HeatSource["connectionStatus"]>[] = [
      "revoked",
      "authorization_expired",
      "error",
      "partial",
      "syncing",
      "configured",
      "not_connected",
      "connected",
    ];
    const connectionStatus =
      priority.find((status) =>
        rows.some((row) => row.connectionStatus === status),
      ) ?? "not_connected";
    const latestTimestamp = (
      field: "sourceLastAttemptAt" | "sourceLastSuccessfulSyncAt",
    ) => {
      const values = rows
        .flatMap((row) => (row[field] ? [Date.parse(row[field]!)] : []))
        .filter(Number.isFinite);
      return values.length ? new Date(Math.max(...values)).toISOString() : null;
    };
    return {
      id,
      label: source?.label ?? id,
      kind: source?.kind ?? "import",
      status: [
        "revoked",
        "authorization_expired",
        "error",
        "not_connected",
      ].includes(connectionStatus)
        ? "unavailable"
        : "connected",
      connectionStatus,
      evidenceFreshness: stale ? "stale" : "fresh",
      metrics: [...new Set(rows.map((row) => row.metric))],
      lastUpdatedAt: latest ? new Date(latest).toISOString() : null,
      lastAttemptAt: latestTimestamp("sourceLastAttemptAt"),
      lastSuccessfulSyncAt: latestTimestamp("sourceLastSuccessfulSyncAt"),
      attribution: source?.url ?? null,
    };
  });
}

function handleMissingSchema(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === "42P01" || code === "42703") {
    throw intelligenceError(
      "INTELLIGENCE_NOT_READY",
      "Intelligence storage has not been provisioned",
      503,
    );
  }
  throw error;
}

export function registerIntelligenceRoutes(
  app: FastifyInstance,
  db: PgPoolLike,
  env: Pick<Env, "HEAT_INTELLIGENCE_ENABLED" | "HEAT_INTELLIGENCE_CONNECTORS">,
): void {
  const credentials = parseConnectorCredentials(
    env.HEAT_INTELLIGENCE_CONNECTORS,
  );
  registerIntelligenceOperations(
    app,
    db,
    credentials,
    env.HEAT_INTELLIGENCE_ENABLED,
  );

  app.get(
    "/v1/intelligence/layers",
    { config: { rateLimit: RATE_LIMITS.cities } },
    async (_req, reply) => {
      reply.header("Cache-Control", "public, max-age=60");
      let geographies = GEOGRAPHIES,
        geographyRegistryStatus = "managed";
      try {
        geographies = await queryGeographies(db);
      } catch (error) {
        if (
          ["42P01", "42703"].includes((error as { code?: string }).code ?? "")
        )
          geographyRegistryStatus = "not_provisioned";
        else throw error;
      }
      return {
        modelVersion: MODEL_VERSION,
        privateLayersEnabled: env.HEAT_INTELLIGENCE_ENABLED,
        layers: LAYERS,
        sources: INTELLIGENCE_SOURCES,
        geographies: geographies.slice(0, 1000),
        geographiesTruncated: geographies.length > 1000,
        geographyRegistryStatus,
        metricDefinitions: METRIC_DEFINITIONS,
        viewportLimits: VIEWPORT_LIMITS,
      };
    },
  );

  app.get(
    "/v1/intelligence/map",
    { config: { rateLimit: RATE_LIMITS.mapRead } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      reply.header("Vary", "Authorization, X-HEAT-Session");
      const parsed = mapQuerySchema.safeParse(req.query);
      if (!parsed.success)
        throw invalidRequest("Invalid intelligence map query");
      const q = parsed.data;
      const bounds = parseBounds(q.bbox);
      const now = new Date();

      if (q.layer === "events") {
        if (q.workspaceId || q.subjectId || q.subjectType)
          throw invalidRequest(
            "The public event layer uses geographic filters, not workspace or subject filters",
          );
        const viewport = bounds ?? DEFAULT_EVENT_BOUNDS;
        if (
          viewport.east - viewport.west > VIEWPORT_LIMITS.eventsLongitudeSpan ||
          viewport.north - viewport.south > VIEWPORT_LIMITS.eventsLatitudeSpan
        )
          throw intelligenceError(
            "VIEWPORT_TOO_BROAD",
            "Zoom in to a regional area to request public event locations",
            422,
          );
        const budget = eventBudgetForZoom(q.zoom);
        const events = await queryPublicIntelligenceEvents(
          db,
          viewport,
          now,
          q.period,
          budget,
        ).catch(handleMissingSchema);
        const truncated = events.length > budget;
        const visible = events.slice(0, budget);
        const points: HeatDataset["points"] = visible.map((event) => ({
          id: event.id,
          label: event.title,
          lat: event.lat,
          lng: event.lng,
          value: 1,
          score: event.heatScore,
          unit: "events",
          confidence:
            event.heatConfidence == null || !event.sourceObservedAt
              ? "unavailable"
              : event.reviewPending ||
                  now.getTime() - event.sourceObservedAt.getTime() >
                    48 * 3_600_000
                ? "low"
                : event.heatConfidence >= 75
                  ? "high"
                  : event.heatConfidence >= 40
                    ? "medium"
                    : "low",
          freshness:
            !event.sourceObservedAt ||
            now.getTime() - event.sourceObservedAt.getTime() > 48 * 3_600_000
              ? "stale"
              : "fresh",
          observedAt:
            event.sourceObservedAt?.toISOString() ?? new Date(0).toISOString(),
          sampleSize: null,
          trendPct: null,
          reasons: [
            "Published event location",
            event.startsAt
              ? `Starts ${event.startsAt.toISOString()}`
              : `${event.localDate ?? "Date to be announced"}; time to be announced`,
            "Event discovery is not a ticket-sales forecast",
            ...(event.reviewPending
              ? [
                  "Provider logistics changed; organizer review is pending. Confirm details before traveling.",
                ]
              : []),
            ...(!event.sourceObservedAt
              ? ["Source observation time is unavailable"]
              : []),
          ],
          metrics: { events: 1, heat_score: event.heatScore },
          sourceIds: ["heat-events"],
          metricDefinition: "published-event-listing-v1",
          event: {
            id: event.id,
            startsAt: event.startsAt?.toISOString() ?? null,
            endsAt: event.endsAt?.toISOString() ?? null,
            localDate: event.localDate ?? null,
            timePrecision: event.timePrecision ?? "exact",
            timezone: event.timezone ?? "America/Los_Angeles",
            status: event.status ?? "scheduled",
            venueId: event.venueId ?? null,
            venueName: event.venueName ?? null,
            venueAddress: event.venueAddress ?? null,
            ticketUrl: safePublicUrl(event.ticketUrl),
            detailUrl: `/v1/events/${event.id}`,
            logisticsStatus: event.reviewPending
              ? "review_pending"
              : "published",
          },
          comparison: {
            eligible: false,
            key: null,
            reasons: [
              "Published event discovery is not a cross-market demand ranking",
            ],
            components: ["published-event-listing-v1"],
          },
          provenance: {
            sourceObservedAt: event.sourceObservedAt?.toISOString() ?? null,
            sourceSyncedAt: event.sourceSyncedAt?.toISOString() ?? null,
            scoreCalculatedAt: event.scoreCalculatedAt?.toISOString() ?? null,
            scoreModelVersion: event.scoreModelVersion ?? SCORING_MODEL_VERSION,
            observationIds: [],
            metricDefinitions: ["published-event-listing-v1"],
          },
        }));
        const observedTimes = visible.flatMap((event) =>
          event.sourceObservedAt ? [event.sourceObservedAt.getTime()] : [],
        );
        const latest = observedTimes.length
          ? new Date(Math.max(...observedTimes)).toISOString()
          : null;
        const dataset: HeatDataset = {
          mode: "live",
          generatedAt: now.toISOString(),
          layer: q.layer,
          period: q.period,
          modelVersion: MODEL_VERSION,
          points,
          sources: [
            {
              id: "heat-events",
              label: "HEAT published events",
              kind: "public",
              status: "connected",
              metrics: ["events"],
              lastUpdatedAt: latest,
              attribution: null,
              connectionStatus: "connected",
              evidenceFreshness: points.some(
                (point) => point.freshness === "stale",
              )
                ? "stale"
                : points.length
                  ? "fresh"
                  : "unavailable",
            },
          ],
          notices: [
            "Published scheduled events in the upcoming period. Private ticket sales and listening data are not included.",
            ...(truncated
              ? [
                  "Map density limit reached. Zoom in or narrow the viewport to see additional events.",
                ]
              : []),
            ...(points.length
              ? []
              : ["No published events are available in this area and period."]),
          ],
          summary: {
            visibleMarkets: points.length,
            totalValue: points.length,
            unit: "events",
            strongestMarket: null,
            lastObservedAt: latest,
            suppressedCount: 0,
          },
          measurement: {
            kind: "listing",
            timeDirection: "future",
            periodStart: now.toISOString(),
            periodEnd: new Date(
              now.getTime() + periodDuration(q.period),
            ).toISOString(),
            unit: "events",
            scoreModelVersion: SCORING_MODEL_VERSION,
          },
          coverage: {
            registryVersion: GEOGRAPHY_REGISTRY_VERSION,
            sourceConnected: true,
            geographies: [],
            truncated,
            limit: budget,
            bbox: viewport,
            periodStart: now.toISOString(),
            periodEnd: new Date(
              now.getTime() + periodDuration(q.period),
            ).toISOString(),
          },
        };
        reply.header("Cache-Control", "public, max-age=20");
        return dataset;
      }

      const user = requireUser(req);
      if (!env.HEAT_INTELLIGENCE_ENABLED)
        throw intelligenceError(
          "INTELLIGENCE_DISABLED",
          "Private intelligence is not configured for this deployment",
          503,
        );
      if (!q.workspaceId)
        throw invalidRequest(
          "workspaceId is required for private intelligence layers",
        );
      if (!q.subjectType)
        throw invalidRequest(
          "subjectType is required for private intelligence layers",
        );
      const observations = await queryWorkspaceObservations(
        db,
        user.userId,
        q.workspaceId,
        q,
        now,
      ).catch(handleMissingSchema);
      const geographies = await queryGeographies(db).catch(handleMissingSchema);
      const loadedIds = new Set(geographies.map((geography) => geography.id));
      const additionalIds = [
        ...new Set(observations.map((row) => row.geographyId)),
      ].filter((id) => !loadedIds.has(id));
      if (additionalIds.length)
        geographies.push(
          ...(await queryGeographies(db, "", additionalIds).catch(
            handleMissingSchema,
          )),
        );
      const dataset = buildHeatDataset({
        observations,
        workspaceId: q.workspaceId,
        layer: q.layer,
        period: q.period,
        asOf: now,
        mode: "live",
        ...(q.subjectId ? { subjectId: q.subjectId } : {}),
        ...(q.subjectType ? { subjectType: q.subjectType } : {}),
        sources: sourcesForObservations(observations, now, q.period, q.layer),
        geographies,
      });
      if (bounds) {
        dataset.points = dataset.points.filter(
          (point) =>
            point.lng >= bounds.west &&
            point.lng <= bounds.east &&
            point.lat >= bounds.south &&
            point.lat <= bounds.north,
        );
        const ranked = dataset.points
          .filter((point) => point.score != null)
          .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
        const measuredValues = dataset.points.flatMap((point) =>
          point.value == null ? [] : [point.value],
        );
        dataset.summary = {
          ...dataset.summary,
          visibleMarkets: dataset.points.length,
          // Listener cohorts and presence snapshots are not additive unique
          // people. Unknown ticket sales must remain null, never become zero.
          totalValue:
            q.layer === "tickets" && measuredValues.length
              ? measuredValues.reduce((sum, value) => sum + value, 0)
              : null,
          strongestMarket: dataset.comparison?.eligible
            ? (ranked[0]?.label ?? null)
            : null,
          lastObservedAt: dataset.points.length
            ? new Date(
                Math.max(
                  ...dataset.points.map((point) =>
                    Date.parse(point.observedAt),
                  ),
                ),
              ).toISOString()
            : null,
        };
      }
      return dataset;
    },
  );

  app.post(
    "/v1/intelligence/ingest",
    { bodyLimit: 512_000, config: { rateLimit: RATE_LIMITS.analyticsBatch } },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!env.HEAT_INTELLIGENCE_ENABLED || credentials.length === 0)
        throw intelligenceError(
          "INGESTION_DISABLED",
          "Trusted intelligence ingestion is not configured",
          503,
        );
      const credential = authenticateConnector(
        req.headers.authorization,
        credentials,
      );
      if (!credential)
        throw intelligenceError(
          "CONNECTOR_AUTH_REQUIRED",
          "Trusted connector authentication required",
          401,
        );
      const parsed = ingestSchema.safeParse(req.body);
      if (!parsed.success)
        throw invalidRequest(
          "Invalid aggregate batch; use canonical city IDs and supported aggregate fields",
        );
      const batch = parsed.data;
      if (!connectorAllowsBatch(credential, batch))
        throw intelligenceError(
          "CONNECTOR_SCOPE_DENIED",
          "Connector is not authorized for the requested data scope",
          403,
        );
      const now = new Date();
      validateObservationTimes(batch, now);
      const result = await ingestObservations(
        db,
        batch,
        credential.connectorId,
        now,
        credential,
      ).catch(handleMissingSchema);
      return reply
        .status(result.accepted > 0 || result.withdrawn > 0 ? 202 : 200)
        .send({
          ...result,
          sourceId: batch.sourceId,
          workspaceId: batch.workspaceId,
        });
    },
  );
}
