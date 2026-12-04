import crypto from "node:crypto";
import type { PoolClient } from "pg";
import {
  getLayer,
  metricDefinitionFor,
  RECOVERY_ACTIONS,
  type AggregateObservation,
  type Geography,
  type HeatSource,
} from "@heat/intelligence";
import type { PgPoolLike } from "../types.js";
import type {
  Bounds,
  IngestBatch,
  IntelligenceMapQuery,
  ObservationInput,
  WithdrawalInput,
} from "./validation.js";
import { periodDuration } from "./validation.js";

export function intelligenceError(
  code: string,
  message: string,
  statusCode: number,
): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), {
    code,
    statusCode,
    recoveryAction:
      RECOVERY_ACTIONS[code as keyof typeof RECOVERY_ACTIONS] ??
      "review_request",
  });
}

export interface PublicIntelligenceEvent {
  id: string;
  title: string;
  lat: number;
  lng: number;
  startsAt: Date | null;
  endsAt: Date | null;
  updatedAt: Date;
  heatScore: number | null;
  heatConfidence: number | null;
  localDate: string | null;
  timePrecision: "exact" | "time_tbd" | "date_tbd" | "date_only";
  timezone: string;
  status: string;
  venueId: string | null;
  venueName: string | null;
  venueAddress: string | null;
  ticketUrl: string | null;
  sourceObservedAt: Date | null;
  sourceSyncedAt: Date | null;
  scoreCalculatedAt: Date | null;
  scoreModelVersion: string | null;
  reviewPending: boolean;
}

export interface WorkspaceObservation extends AggregateObservation {
  connectionStatus?: HeatSource["connectionStatus"];
  sourceLastAttemptAt?: string | null;
  sourceLastSuccessfulSyncAt?: string | null;
}

interface ObservationDbRow extends Omit<
  WorkspaceObservation,
  "periodStart" | "periodEnd" | "observedAt" | "value"
> {
  periodStart: Date;
  periodEnd: Date;
  observedAt: Date;
  value: number | string;
}

export interface IngestResult {
  accepted: number;
  duplicates: number;
  corrected: number;
  withdrawn: number;
  receivedAt: string;
}

function toObservation(row: ObservationDbRow): WorkspaceObservation {
  return {
    ...row,
    value: Number(row.value),
    periodStart: new Date(row.periodStart).toISOString(),
    periodEnd: new Date(row.periodEnd).toISOString(),
    observedAt: new Date(row.observedAt).toISOString(),
  };
}

export function observationHash(
  sourceId: string,
  workspaceId: string,
  row: ObservationInput,
): string {
  // Explicit fields produce a stable hash independent of JSON property order.
  const fields: unknown[] = [
    sourceId,
    workspaceId,
    row.sourceRecordId,
    row.metric,
    row.subjectType,
    row.subjectId,
    row.geographyId,
    new Date(row.periodStart).toISOString(),
    new Date(row.periodEnd).toISOString(),
    new Date(row.observedAt).toISOString(),
    row.value,
    row.sampleSize,
    row.evidence,
  ];
  // Keep old v1 receipts retryable after the contract upgrade. Explicit new
  // metadata participates in the immutable receipt identity.
  if (row.metricDefinition !== undefined || row.coverage !== undefined)
    fields.push(
      metricDefinitionFor(row.metric, row.metricDefinition).id,
      row.coverage?.kind ?? "total",
      row.coverage?.id ?? "canonical",
    );
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(fields))
    .digest("hex");
}

export async function setContext(
  client: PoolClient,
  workspaceId: string,
  userId: string | null,
  ingest: boolean,
): Promise<void> {
  // Local settings are reset on COMMIT/ROLLBACK before the pooled client is reused.
  await client.query(
    `SELECT set_config('heat.workspace_id', $1, true), set_config('heat.user_id', $2, true), set_config('heat.ingest', $3, true)`,
    [workspaceId, userId ?? "", ingest ? "true" : "false"],
  );
}

export async function queryPublicIntelligenceEvents(
  db: PgPoolLike,
  bounds: Bounds,
  now: Date,
  period: IntelligenceMapQuery["period"],
  limit: number,
): Promise<PublicIntelligenceEvent[]> {
  const { rows } = await db.query<PublicIntelligenceEvent>(
    `SELECT e.id, e.title,
       ST_Y(e.location::geometry) AS lat, ST_X(e.location::geometry) AS lng,
       e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.updated_at AS "updatedAt",
       e.starts_local_date::text AS "localDate",e.starts_at_precision AS "timePrecision",e.timezone,e.status,
       v.id AS "venueId",v.name AS "venueName",NULLIF(TRIM(CONCAT_WS(', ',v.street_address,v.locality)),'') AS "venueAddress",e.canonical_ticket_url AS "ticketUrl",
       COALESCE(e.source_observed_at,s.last_synced_at,e.created_at) AS "sourceObservedAt",s.last_synced_at AS "sourceSyncedAt",
       e.heat_calculated_at AS "scoreCalculatedAt",e.heat_model_version AS "scoreModelVersion",
       EXISTS(SELECT 1 FROM event_logistics_reviews r WHERE r.event_id=e.id AND r.status='pending') AS "reviewPending",
       e.heat_score AS "heatScore", e.heat_confidence AS "heatConfidence"
     FROM events e
     LEFT JOIN venues v ON v.id=e.venue_id
     LEFT JOIN LATERAL(SELECT MAX(last_synced_at) AS last_synced_at FROM event_sources WHERE event_id=e.id AND active) s ON TRUE
     WHERE e.visibility_status = 'published' AND e.deleted_at IS NULL
       AND e.status = 'scheduled'
       AND ((e.starts_at IS NOT NULL AND e.starts_at <= $5::timestamptz
         AND COALESCE(e.ends_at, e.starts_at + interval '4 hours') >= $6::timestamptz)
         OR(e.starts_at IS NULL AND e.starts_local_date BETWEEN ($6::timestamptz AT TIME ZONE e.timezone)::date AND ($5::timestamptz AT TIME ZONE e.timezone)::date))
       AND ST_Intersects(e.location, ST_MakeEnvelope($1, $2, $3, $4, 4326)::geography)
     ORDER BY e.heat_score DESC NULLS LAST, e.starts_at ASC, e.id
     LIMIT $7`,
    [
      bounds.west,
      bounds.south,
      bounds.east,
      bounds.north,
      new Date(now.getTime() + periodDuration(period)),
      now,
      limit + 1,
    ],
  );
  return rows.map((row) => ({
    ...row,
    heatScore: row.heatScore == null ? null : Number(row.heatScore),
    heatConfidence:
      row.heatConfidence == null ? null : Number(row.heatConfidence),
    startsAt: row.startsAt == null ? null : new Date(row.startsAt),
    endsAt: row.endsAt == null ? null : new Date(row.endsAt),
    updatedAt: new Date(row.updatedAt),
    sourceObservedAt:
      row.sourceObservedAt == null ? null : new Date(row.sourceObservedAt),
    sourceSyncedAt:
      row.sourceSyncedAt == null ? null : new Date(row.sourceSyncedAt),
    scoreCalculatedAt:
      row.scoreCalculatedAt == null ? null : new Date(row.scoreCalculatedAt),
  }));
}

/** Authorization and data read share a transaction and use both explicit SQL scope and RLS. */
export async function queryWorkspaceObservations(
  db: PgPoolLike,
  userId: string,
  workspaceId: string,
  q: IntelligenceMapQuery,
  now: Date,
): Promise<WorkspaceObservation[]> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await setContext(client, workspaceId, userId, false);
    const membership = await client.query(
      `SELECT m.workspace_id FROM heat_workspace_members m
       JOIN users u ON u.id = m.user_id AND u.status = 'active'
       WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.revoked_at IS NULL`,
      [workspaceId, userId],
    );
    if (!membership.rowCount)
      throw intelligenceError(
        "WORKSPACE_ACCESS_DENIED",
        "Workspace access required",
        403,
      );

    // Presence is a stock: only the latest source/subject/city snapshot can
    // contribute. Reduce hourly history before the payload budget, and never
    // let unrelated metrics exhaust another layer's query budget.
    const presence = q.layer === "presence";
    const snapshotColumn = presence
      ? ", row_number() OVER (PARTITION BY o.source_id, o.subject_type, o.subject_id, o.geography_id, o.metric ORDER BY o.period_end DESC, o.observed_at DESC, o.id) AS snapshot_rank"
      : "";
    const snapshotFilter = presence
      ? "WHERE o.metric <> 'presence' OR o.snapshot_rank = 1"
      : "";
    const { rows } = await client.query<ObservationDbRow>(
      `WITH scoped AS (
         SELECT o.* ${snapshotColumn}
         FROM heat_intelligence_observations o
         WHERE o.workspace_id = $1 AND o.period_end > $3::timestamptz AND o.period_start < $4::timestamptz
           AND o.observed_at <= $4::timestamptz AND o.metric = ANY($7::text[])
           AND o.withdrawn_at IS NULL
           AND NOT EXISTS(SELECT 1 FROM heat_source_connections c WHERE c.workspace_id=o.workspace_id AND c.connector_id=o.connector_id AND c.revoked_at IS NOT NULL)
           AND ($5::text IS NULL OR o.subject_id = $5)
           AND ($6::text IS NULL OR o.subject_type = $6)
           AND EXISTS (SELECT 1 FROM heat_workspace_members m JOIN users u ON u.id = m.user_id
             WHERE m.workspace_id = o.workspace_id AND m.user_id = $2 AND m.revoked_at IS NULL AND u.status = 'active')
       )
       SELECT o.id, o.workspace_id AS "workspaceId", o.source_id AS "sourceId", o.source_record_id AS "sourceRecordId",
         o.metric, o.subject_type AS "subjectType", o.subject_id AS "subjectId", o.geography_id AS "geographyId",
         o.period_start AS "periodStart", o.period_end AS "periodEnd", o.observed_at AS "observedAt",
         o.value, o.sample_size AS "sampleSize", o.evidence, o.metric_definition AS "metricDefinition",
         json_build_object('kind',o.coverage_kind,'id',o.coverage_id) AS coverage,o.authority_priority AS "authorityPriority",
         to_char(o.source_synced_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "sourceSyncedAt",
         c.status AS "connectionStatus",
         to_char(c.last_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "sourceLastAttemptAt",
         to_char(c.last_successful_sync_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "sourceLastSuccessfulSyncAt"
       FROM scoped o LEFT JOIN heat_source_connections c ON c.workspace_id=o.workspace_id AND c.connector_id=o.connector_id ${snapshotFilter}
       ORDER BY o.period_end DESC, o.observed_at DESC, o.id
       LIMIT 5001`,
      [
        workspaceId,
        userId,
        new Date(now.getTime() - (presence ? 1 : 2) * periodDuration(q.period)),
        now,
        q.subjectId ?? null,
        q.subjectType ?? null,
        getLayer(q.layer).metrics,
      ],
    );
    if (rows.length > 5000)
      throw intelligenceError(
        "QUERY_TOO_BROAD",
        "Choose a subject or a shorter period for this workspace",
        422,
      );
    await client.query("COMMIT");
    return rows.map(toObservation);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Each natural aggregate window has one current row; receipts make retries immutable. */
export async function ingestObservations(
  db: PgPoolLike,
  batch: IngestBatch,
  connectorId: string,
  now: Date,
  scope?: {
    subjectType: string;
    subjectIds: string[];
    authorityPriority: number;
  },
): Promise<IngestResult> {
  const client = await db.connect();
  let accepted = 0;
  let duplicates = 0;
  let corrected = 0;
  let withdrawn = 0;
  try {
    await client.query("BEGIN");
    await setContext(client, batch.workspaceId, null, true);
    // Serialize one source/workspace, including across API replicas. This also
    // makes revision checks deterministic for concurrently delivered batches.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`${batch.workspaceId}:${batch.sourceId}`],
    );
    const workspace = await client.query(
      "SELECT id FROM heat_workspaces WHERE id = $1",
      [batch.workspaceId],
    );
    if (!workspace.rowCount)
      throw intelligenceError(
        "INTELLIGENCE_NOT_READY",
        "Connector workspace has not been provisioned",
        503,
      );
    const operations = [...batch.observations, ...(batch.withdrawals ?? [])];
    const geographyIds = [...new Set(operations.map((row) => row.geographyId))];
    const geographies = await client.query<{ id: string }>(
      "SELECT id FROM heat_geographies WHERE id = ANY($1::text[]) AND kind IN ('city','metro') AND active",
      [geographyIds],
    );
    if (geographies.rows.length !== geographyIds.length)
      throw intelligenceError(
        "UNSUPPORTED_GEOGRAPHY",
        "One or more geographies are unsupported; resolve them using the managed geography registry",
        422,
      );
    // Establish the connection row before locking so a concurrent owner revoke
    // cannot race a first delivery that previously had no row to lock.
    await client.query(
      `INSERT INTO heat_source_connections(workspace_id,connector_id,source_id,subject_type,subject_ids)
       VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [
        batch.workspaceId,
        connectorId,
        batch.sourceId,
        scope?.subjectType ?? operations[0]!.subjectType,
        scope?.subjectIds ?? [
          ...new Set(operations.map((row) => row.subjectId)),
        ],
      ],
    );
    const connection = await client.query<{ revoked_at: Date | null }>(
      "SELECT revoked_at FROM heat_source_connections WHERE workspace_id=$1 AND connector_id=$2 FOR UPDATE",
      [batch.workspaceId, connectorId],
    );
    if (connection.rows[0]?.revoked_at)
      throw intelligenceError(
        "CONNECTOR_REVOKED",
        "This workspace connection was revoked",
        403,
      );
    const naturalValues = (row: ObservationInput | WithdrawalInput) => [
      batch.workspaceId,
      batch.sourceId,
      row.metric,
      row.subjectType,
      row.subjectId,
      row.geographyId,
      row.periodStart,
      row.periodEnd,
    ];
    const coverageValues = (row: ObservationInput | WithdrawalInput) => [
      row.coverage?.kind ?? "total",
      row.coverage?.id ?? "canonical",
    ];
    // Withdrawals execute first and share the receipt transaction with replacements.
    for (const row of batch.withdrawals ?? []) {
      const hash = crypto
        .createHash("sha256")
        .update(
          JSON.stringify([
            "withdraw",
            ...naturalValues(row),
            ...coverageValues(row),
            new Date(row.observedAt).toISOString(),
            row.reason,
          ]),
        )
        .digest("hex");
      const receipt = await client.query<{ content_hash: string }>(
        "SELECT content_hash FROM heat_intelligence_receipts WHERE workspace_id=$1 AND source_id=$2 AND source_record_id=$3",
        [batch.workspaceId, batch.sourceId, row.sourceRecordId],
      );
      if (receipt.rows[0]) {
        if (receipt.rows[0].content_hash !== hash)
          throw intelligenceError(
            "IDEMPOTENCY_CONFLICT",
            "A withdrawal receipt was reused with different content",
            409,
          );
        duplicates++;
        continue;
      }
      const values = [...naturalValues(row), ...coverageValues(row)];
      const current = await client.query<{ observed_at: Date }>(
        `SELECT observed_at FROM heat_intelligence_observations WHERE workspace_id=$1 AND source_id=$2 AND metric=$3 AND subject_type=$4 AND subject_id=$5 AND geography_id=$6 AND period_start=$7 AND period_end=$8 AND coverage_kind=$9 AND coverage_id=$10 FOR UPDATE`,
        values,
      );
      if (
        current.rows[0] &&
        new Date(current.rows[0].observed_at).getTime() >=
          Date.parse(row.observedAt)
      )
        throw intelligenceError(
          "STALE_OBSERVATION",
          "Withdrawal requires a later observedAt timestamp",
          409,
        );
      await client.query(
        "INSERT INTO heat_intelligence_receipts(workspace_id,source_id,source_record_id,content_hash,connector_id,received_at) VALUES($1,$2,$3,$4,$5,$6)",
        [
          batch.workspaceId,
          batch.sourceId,
          row.sourceRecordId,
          hash,
          connectorId,
          now,
        ],
      );
      await client.query(
        `INSERT INTO heat_intelligence_tombstones(workspace_id,source_id,metric,subject_type,subject_id,geography_id,period_start,period_end,coverage_kind,coverage_id,source_record_id,withdrawn_at,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
        [...values, row.sourceRecordId, row.observedAt, row.reason],
      );
      await client.query(
        `UPDATE heat_intelligence_observations SET withdrawn_at=$11 WHERE workspace_id=$1 AND source_id=$2 AND metric=$3 AND subject_type=$4 AND subject_id=$5 AND geography_id=$6 AND period_start=$7 AND period_end=$8 AND coverage_kind=$9 AND coverage_id=$10`,
        [...values, row.observedAt],
      );
      withdrawn++;
    }

    for (const row of batch.observations) {
      const hash = observationHash(batch.sourceId, batch.workspaceId, row);
      const receipt = await client.query<{ content_hash: string }>(
        `SELECT content_hash FROM heat_intelligence_receipts WHERE workspace_id = $1 AND source_id = $2 AND source_record_id = $3`,
        [batch.workspaceId, batch.sourceId, row.sourceRecordId],
      );
      if (receipt.rows[0]) {
        if (receipt.rows[0].content_hash !== hash)
          throw intelligenceError(
            "IDEMPOTENCY_CONFLICT",
            "A source record ID was reused with different content",
            409,
          );
        duplicates += 1;
        continue;
      }
      const key = naturalValues(row);
      const tombstone = await client.query(
        "SELECT source_record_id FROM heat_intelligence_tombstones WHERE workspace_id=$1 AND source_id=$2 AND metric=$3 AND subject_type=$4 AND subject_id=$5 AND geography_id=$6 AND period_start=$7 AND period_end=$8 AND coverage_kind=$9 AND coverage_id=$10",
        [...key, ...coverageValues(row)],
      );
      if (tombstone.rowCount)
        throw intelligenceError(
          "AGGREGATE_WITHDRAWN",
          "This aggregate key is retired and cannot be replayed",
          409,
        );
      const current = await client.query<{
        id: string;
        observed_at: Date;
        metric_definition: string | null;
      }>(
        `SELECT id, observed_at, metric_definition FROM heat_intelligence_observations
         WHERE workspace_id = $1 AND source_id = $2 AND metric = $3 AND subject_type = $4
           AND subject_id = $5 AND geography_id = $6 AND period_start = $7::timestamptz AND period_end = $8::timestamptz AND coverage_kind=$9 AND coverage_id=$10 FOR UPDATE`,
        [...key, ...coverageValues(row)],
      );
      if (
        current.rows[0] &&
        new Date(current.rows[0].observed_at).getTime() >=
          Date.parse(row.observedAt)
      ) {
        throw intelligenceError(
          "STALE_OBSERVATION",
          "Corrections require a new record ID and a later observedAt timestamp",
          409,
        );
      }
      const definition = metricDefinitionFor(
        row.metric,
        row.metricDefinition,
      ).id;
      if (
        current.rows[0]?.metric_definition &&
        current.rows[0].metric_definition !== definition
      )
        throw intelligenceError(
          "METRIC_DEFINITION_CONFLICT",
          "A metric definition cannot change inside a current reporting key",
          409,
        );
      await client.query(
        `INSERT INTO heat_intelligence_receipts (workspace_id, source_id, source_record_id, content_hash, connector_id, received_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          batch.workspaceId,
          batch.sourceId,
          row.sourceRecordId,
          hash,
          connectorId,
          now,
        ],
      );
      await client.query(
        `INSERT INTO heat_intelligence_observations
         (id, workspace_id, source_id, metric, subject_type, subject_id, geography_id, period_start, period_end,
          source_record_id, observed_at, value, sample_size, evidence, ingested_at,metric_definition,coverage_kind,coverage_id,authority_priority,source_synced_at,connector_id)
         VALUES ($9, $1, $2, $3, $4, $5, $6, $7, $8, $10, $11, $12, $13, $14, $15,$16,$17,$18,$19,$15,$20)
         ON CONFLICT (workspace_id, source_id, metric, subject_type, subject_id, geography_id, period_start, period_end,coverage_kind,coverage_id)
         DO UPDATE SET source_record_id = EXCLUDED.source_record_id, observed_at = EXCLUDED.observed_at,
           value = EXCLUDED.value, sample_size = EXCLUDED.sample_size, evidence = EXCLUDED.evidence, ingested_at = EXCLUDED.ingested_at,metric_definition=EXCLUDED.metric_definition,authority_priority=EXCLUDED.authority_priority,source_synced_at=EXCLUDED.source_synced_at,connector_id=EXCLUDED.connector_id`,
        [
          ...key,
          current.rows[0]?.id ?? crypto.randomUUID(),
          row.sourceRecordId,
          row.observedAt,
          row.value,
          row.sampleSize,
          row.evidence,
          now,
          definition,
          ...coverageValues(row),
          scope?.authorityPriority ?? 0,
          connectorId,
        ],
      );
      accepted += 1;
      if (current.rows[0]) corrected += 1;
    }
    // Delivering one batch does not establish that a source snapshot is complete.
    // Preserve any partial/error state and record success only through sync-runs.
    await client.query(
      `INSERT INTO heat_source_connections(workspace_id,connector_id,source_id,subject_type,subject_ids,status,last_attempt_at)
      VALUES($1,$2,$3,$4,$5,'configured',$6)
      ON CONFLICT(workspace_id,connector_id) DO UPDATE SET last_attempt_at=GREATEST(heat_source_connections.last_attempt_at,$6),updated_at=$6`,
      [
        batch.workspaceId,
        connectorId,
        batch.sourceId,
        scope?.subjectType ?? operations[0]!.subjectType,
        scope?.subjectIds ?? [
          ...new Set(operations.map((row) => row.subjectId)),
        ],
        now,
      ],
    );
    await client.query("COMMIT");
    return {
      accepted,
      duplicates,
      corrected,
      withdrawn,
      receivedAt: now.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
