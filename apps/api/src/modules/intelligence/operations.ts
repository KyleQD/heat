import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { GEOGRAPHY_REGISTRY_VERSION, type Geography } from "@heat/intelligence";
import { requireUser } from "../../plugins/auth.js";
import { RATE_LIMITS } from "../../lib/limits.js";
import type { PgPoolLike } from "../types.js";
import {
  authenticateConnector,
  INTELLIGENCE_SOURCES,
  type ConnectorCredential,
} from "./connectors.js";
import { intelligenceError, setContext } from "./intelligenceRepository.js";

const workspaceQuery = z.object({ workspaceId: z.string().uuid() }).strict();
const parseWorkspace = (query: unknown) => {
  const parsed = workspaceQuery.safeParse(query);
  if (!parsed.success)
    throw intelligenceError("INVALID_REQUEST", "Choose a workspace", 400);
  return parsed.data.workspaceId;
};
const iso = (value: unknown) =>
  value == null ? null : new Date(value as string).toISOString();
function storageError(error: unknown): never {
  if (["42P01", "42703"].includes((error as { code?: string }).code ?? ""))
    throw intelligenceError(
      "INTELLIGENCE_NOT_READY",
      "Intelligence storage has not been provisioned",
      503,
    );
  throw error;
}
export async function queryGeographies(
  db: PgPoolLike,
  search = "",
  requiredIds?: readonly string[],
): Promise<Geography[]> {
  const result = await db.query<Geography>(
    `SELECT id,label,kind,country_code AS "countryCode",timezone,version,bounds,ST_Y(location::geometry) AS lat,ST_X(location::geometry) AS lng FROM heat_geographies WHERE active AND ($1='' OR label ILIKE $1 OR id ILIKE $1) AND ($2::text[] IS NULL OR id=ANY($2)) ORDER BY label LIMIT $3`,
    [
      search ? `%${search}%` : "",
      requiredIds ?? null,
      requiredIds ? Math.min(requiredIds.length, 5000) : 1001,
    ],
  );
  return result.rows.map((row) => ({
    ...row,
    lat: Number(row.lat),
    lng: Number(row.lng),
  }));
}
export async function memberTransaction<T>(
  db: PgPoolLike,
  userId: string,
  workspaceId: string,
  fn: (client: PoolClient, role: string) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await setContext(client, workspaceId, userId, false);
    const membership = await client.query<{ role: string }>(
      `SELECT m.role FROM heat_workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2 AND m.revoked_at IS NULL AND u.status='active'`,
      [workspaceId, userId],
    );
    if (!membership.rows[0])
      throw intelligenceError(
        "WORKSPACE_ACCESS_DENIED",
        "Workspace access required",
        403,
      );
    const result = await fn(client, membership.rows[0].role);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    return storageError(error);
  } finally {
    client.release();
  }
}
export function registerIntelligenceOperations(
  app: FastifyInstance,
  db: PgPoolLike,
  credentials: readonly ConnectorCredential[],
  enabled: boolean,
): void {
  const ready = () => {
    if (!enabled)
      throw intelligenceError(
        "INTELLIGENCE_DISABLED",
        "Private intelligence is not configured",
        503,
      );
  };
  app.get(
    "/v1/intelligence/geographies",
    { config: { rateLimit: RATE_LIMITS.cities } },
    async (req, reply) => {
      const parsed = z
        .object({ q: z.string().max(80).optional() })
        .strict()
        .safeParse(req.query);
      if (!parsed.success)
        throw intelligenceError(
          "INVALID_REQUEST",
          "Use a short geography search",
          400,
        );
      reply.header("Cache-Control", "public, max-age=60");
      const geographies = await queryGeographies(db, parsed.data.q).catch(
        storageError,
      );
      return {
        registryVersion: GEOGRAPHY_REGISTRY_VERSION,
        geographies: geographies.slice(0, 1000),
        truncated: geographies.length > 1000,
        coverage:
          "Managed city and metro aggregates. Search the complete canonical place ID to check support; each returned place includes its registry version.",
      };
    },
  );
  app.get(
    "/v1/intelligence/workspaces",
    { config: { rateLimit: RATE_LIMITS.mapRead } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const user = requireUser(req);
      ready();
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await setContext(
          client,
          "00000000-0000-4000-8000-000000000000",
          user.userId,
          false,
        );
        const members = await client.query<{
          workspace_id: string;
          role: string;
        }>(
          `SELECT m.workspace_id,m.role FROM heat_workspace_members m JOIN users u ON u.id=m.user_id WHERE m.user_id=$1 AND m.revoked_at IS NULL AND u.status='active' ORDER BY m.workspace_id LIMIT 101`,
          [user.userId],
        );
        const workspaces = [];
        for (const member of members.rows.slice(0, 100)) {
          await setContext(client, member.workspace_id, user.userId, false);
          const workspace = await client.query<{ id: string; name: string }>(
            "SELECT id,name FROM heat_workspaces WHERE id=$1",
            [member.workspace_id],
          );
          if (!workspace.rows[0]) continue;
          const subjects = await client.query<{
            subjectType: string;
            subjectId: string;
            label: string;
          }>(
            `SELECT DISTINCT o.subject_type AS "subjectType",o.subject_id AS "subjectId",COALESCE(e.title,o.subject_id) AS label FROM heat_intelligence_observations o LEFT JOIN events e ON o.subject_type='event' AND e.id::text=o.subject_id WHERE o.workspace_id=$1 AND o.withdrawn_at IS NULL AND NOT EXISTS(SELECT 1 FROM heat_source_connections c WHERE c.workspace_id=o.workspace_id AND c.connector_id=o.connector_id AND c.revoked_at IS NOT NULL) ORDER BY "subjectType","subjectId" LIMIT 201`,
            [member.workspace_id],
          );
          workspaces.push({
            ...workspace.rows[0],
            role: member.role,
            subjects: subjects.rows.slice(0, 200),
            subjectsTruncated: subjects.rows.length > 200,
          });
        }
        await client.query("COMMIT");
        return {
          userId: user.userId,
          workspaces,
          truncated: members.rows.length > 100,
        };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        return storageError(error);
      } finally {
        client.release();
      }
    },
  );
  app.get(
    "/v1/intelligence/connections",
    { config: { rateLimit: RATE_LIMITS.mapRead } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const user = requireUser(req);
      ready();
      const workspaceId = parseWorkspace(req.query);
      return memberTransaction(
        db,
        user.userId,
        workspaceId,
        async (client, role) => {
          const rows = await client.query<Record<string, unknown>>(
            "SELECT * FROM heat_source_connections WHERE workspace_id=$1 ORDER BY source_id,connector_id",
            [workspaceId],
          );
          const connections = rows.rows.map((row) => ({
            connectorId: row.connector_id,
            sourceId: row.source_id,
            label:
              INTELLIGENCE_SOURCES.find((s) => s.id === row.source_id)?.label ??
              row.source_id,
            status: row.status,
            lastAttemptAt: iso(row.last_attempt_at),
            lastSuccessfulSyncAt: iso(row.last_successful_sync_at),
            watermarkAt: iso(row.watermark_at),
            coverageStatus: row.coverage_status,
            counts: {
              received: Number(row.received),
              accepted: Number(row.accepted),
              unresolved: Number(row.unresolved),
            },
            errorCode: row.error_code,
            recoveryAction:
              row.status === "revoked" || row.status === "authorization_expired"
                ? "reconnect_source"
                : row.status === "error"
                  ? "review_sync_error"
                  : null,
          }));
          for (const credential of credentials.filter(
            (c) => c.workspaceId === workspaceId,
          ))
            if (
              !connections.some((c) => c.connectorId === credential.connectorId)
            )
              connections.push({
                connectorId: credential.connectorId,
                sourceId: credential.sourceId,
                label:
                  INTELLIGENCE_SOURCES.find((s) => s.id === credential.sourceId)
                    ?.label ?? credential.sourceId,
                status: "configured",
                lastAttemptAt: null,
                lastSuccessfulSyncAt: null,
                watermarkAt: null,
                coverageStatus: "unknown",
                counts: { received: 0, accepted: 0, unresolved: 0 },
                errorCode: null,
                recoveryAction: null,
              });
          return { workspaceId, role, connections };
        },
      );
    },
  );
  app.delete(
    "/v1/intelligence/connections/:connectorId",
    { config: { rateLimit: RATE_LIMITS.analyticsBatch } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const user = requireUser(req);
      ready();
      const workspaceId = parseWorkspace(req.query);
      const { connectorId } = req.params as { connectorId: string };
      return memberTransaction(
        db,
        user.userId,
        workspaceId,
        async (client, role) => {
          if (role !== "owner")
            throw intelligenceError(
              "WORKSPACE_ACCESS_DENIED",
              "Only a workspace owner can disconnect a source",
              403,
            );
          const config = credentials.find(
            (c) =>
              c.workspaceId === workspaceId && c.connectorId === connectorId,
          );
          if (config)
            await client.query(
              `INSERT INTO heat_source_connections(workspace_id,connector_id,source_id,subject_type,subject_ids) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
              [
                workspaceId,
                connectorId,
                config.sourceId,
                config.subjectType,
                config.subjectIds,
              ],
            );
          const result = await client.query(
            "UPDATE heat_source_connections SET status='revoked',revoked_at=now(),updated_at=now() WHERE workspace_id=$1 AND connector_id=$2 RETURNING connector_id",
            [workspaceId, connectorId],
          );
          if (!result.rowCount)
            throw intelligenceError(
              "CONNECTION_NOT_FOUND",
              "Connection does not exist in this workspace",
              404,
            );
          await client.query(
            "UPDATE heat_source_sync_requests SET status='canceled' WHERE workspace_id=$1 AND connector_id=$2 AND status='pending'",
            [workspaceId, connectorId],
          );
          return {
            workspaceId,
            connectorId,
            status: "revoked",
            recoveryAction: "reconnect_source",
          };
        },
      );
    },
  );
  app.post(
    "/v1/intelligence/connections/:connectorId/sync",
    { config: { rateLimit: RATE_LIMITS.analyticsBatch } },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const user = requireUser(req);
      ready();
      const workspaceId = parseWorkspace(req.query);
      const { connectorId } = req.params as { connectorId: string };
      const result = await memberTransaction(
        db,
        user.userId,
        workspaceId,
        async (client, role) => {
          if (role !== "owner" && role !== "editor")
            throw intelligenceError(
              "WORKSPACE_ACCESS_DENIED",
              "Workspace editor access required",
              403,
            );
          const connection = await client.query(
            "SELECT connector_id FROM heat_source_connections WHERE workspace_id=$1 AND connector_id=$2 AND revoked_at IS NULL",
            [workspaceId, connectorId],
          );
          if (!connection.rowCount)
            throw intelligenceError(
              "CONNECTION_REQUIRED",
              "Connect this source before requesting synchronization",
              409,
            );
          const request = await client.query(
            `INSERT INTO heat_source_sync_requests(id,workspace_id,connector_id,requested_by) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,connector_id) WHERE status='pending' DO UPDATE SET requested_at=heat_source_sync_requests.requested_at RETURNING id,requested_at`,
            [crypto.randomUUID(), workspaceId, connectorId, user.userId],
          );
          return {
            requestId: request.rows[0].id,
            status: "pending",
            message:
              "Requested from the configured host exporter; no synchronization is claimed until a run succeeds",
          };
        },
      );
      return reply.code(202).send(result);
    },
  );

  const connector = async (
    req: { headers: { authorization?: string | undefined } },
    fn: (
      client: PoolClient,
      credential: ConnectorCredential,
    ) => Promise<unknown>,
  ) => {
    ready();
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
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await setContext(client, credential.workspaceId, null, true);
      await client.query(
        `INSERT INTO heat_source_connections(workspace_id,connector_id,source_id,subject_type,subject_ids) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [
          credential.workspaceId,
          credential.connectorId,
          credential.sourceId,
          credential.subjectType,
          credential.subjectIds,
        ],
      );
      const connection = await client.query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM heat_source_connections WHERE workspace_id=$1 AND connector_id=$2 FOR UPDATE",
        [credential.workspaceId, credential.connectorId],
      );
      if (connection.rows[0]?.revoked_at)
        throw intelligenceError(
          "CONNECTOR_REVOKED",
          "This connection was revoked",
          403,
        );
      const result = await fn(client, credential);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return storageError(error);
    } finally {
      client.release();
    }
  };
  app.get(
    "/v1/intelligence/connector/sync-requests",
    { config: { rateLimit: RATE_LIMITS.mapRead } },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      return connector(req, async (client, c) => ({
        requests: (
          await client.query(
            "SELECT id,requested_at AS \"requestedAt\" FROM heat_source_sync_requests WHERE workspace_id=$1 AND connector_id=$2 AND status='pending' ORDER BY requested_at LIMIT 20",
            [c.workspaceId, c.connectorId],
          )
        ).rows,
      }));
    },
  );
  const syncSchema = z
    .object({
      runId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
      requestId: z.string().uuid().optional(),
      status: z.enum([
        "syncing",
        "connected",
        "partial",
        "authorization_expired",
        "error",
      ]),
      startedAt: z.string().datetime({ offset: true }),
      finishedAt: z.string().datetime({ offset: true }).optional(),
      watermarkAt: z.string().datetime({ offset: true }).optional(),
      received: z.number().int().min(0).max(10000000),
      accepted: z.number().int().min(0).max(10000000),
      unresolved: z.number().int().min(0).max(10000000),
      errorCode: z
        .enum([
          "PROVIDER_AUTH_EXPIRED",
          "PROVIDER_RATE_LIMITED",
          "PROVIDER_UNAVAILABLE",
          "INCOMPLETE_SNAPSHOT",
          "UNRESOLVED_GEOGRAPHY",
          "RECONCILIATION_REQUIRED",
        ])
        .optional(),
    })
    .strict();
  app.post(
    "/v1/intelligence/connector/sync-runs",
    { bodyLimit: 8000, config: { rateLimit: RATE_LIMITS.analyticsBatch } },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const parsed = syncSchema.safeParse(req.body);
      if (!parsed.success)
        throw intelligenceError(
          "INVALID_REQUEST",
          "Invalid bounded sync status",
          400,
        );
      const body = parsed.data;
      const now = Date.now();
      if (
        Date.parse(body.startedAt) > now ||
        Date.parse(body.finishedAt ?? body.startedAt) > now ||
        Date.parse(body.finishedAt ?? body.startedAt) <
          Date.parse(body.startedAt) ||
        (body.watermarkAt && Date.parse(body.watermarkAt) > now) ||
        body.accepted + body.unresolved > body.received ||
        (body.status !== "syncing" && !body.finishedAt) ||
        (body.status === "syncing" && body.finishedAt)
      )
        throw intelligenceError(
          "INVALID_REQUEST",
          "Invalid sync timing or counts",
          400,
        );
      if (
        body.status === "connected" &&
        (body.accepted !== body.received ||
          body.unresolved !== 0 ||
          body.errorCode)
      )
        throw intelligenceError(
          "INVALID_REQUEST",
          "A successful sync must accept the complete report with no unresolved records or errors; report partial otherwise",
          400,
        );
      return connector(req, async (client, c) => {
        const existing = await client.query<Record<string, unknown>>(
          "SELECT * FROM heat_source_sync_runs WHERE workspace_id=$1 AND connector_id=$2 AND run_id=$3",
          [c.workspaceId, c.connectorId, body.runId],
        );
        const previous = existing.rows[0];
        if (previous && iso(previous.started_at) !== iso(body.startedAt))
          throw intelligenceError(
            "IDEMPOTENCY_CONFLICT",
            "A sync run cannot change its start time",
            409,
          );
        if (previous?.finished_at) {
          const same =
            previous.status === body.status &&
            iso(previous.started_at) === iso(body.startedAt) &&
            iso(previous.finished_at) === iso(body.finishedAt) &&
            iso(previous.watermark_at) === iso(body.watermarkAt) &&
            Number(previous.received) === body.received &&
            Number(previous.accepted) === body.accepted &&
            Number(previous.unresolved) === body.unresolved &&
            (previous.error_code ?? null) === (body.errorCode ?? null);
          if (!same)
            throw intelligenceError(
              "IDEMPOTENCY_CONFLICT",
              "A completed sync run cannot change its result",
              409,
            );
          return { runId: body.runId, status: body.status, duplicate: true };
        }
        await client.query(
          `INSERT INTO heat_source_sync_runs(workspace_id,connector_id,run_id,status,started_at,finished_at,watermark_at,received,accepted,unresolved,error_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(workspace_id,connector_id,run_id) DO UPDATE SET status=EXCLUDED.status,finished_at=EXCLUDED.finished_at,watermark_at=EXCLUDED.watermark_at,received=EXCLUDED.received,accepted=EXCLUDED.accepted,unresolved=EXCLUDED.unresolved,error_code=EXCLUDED.error_code WHERE heat_source_sync_runs.finished_at IS NULL`,
          [
            c.workspaceId,
            c.connectorId,
            body.runId,
            body.status,
            body.startedAt,
            body.finishedAt ?? null,
            body.watermarkAt ?? null,
            body.received,
            body.accepted,
            body.unresolved,
            body.errorCode ?? null,
          ],
        );
        await client.query(
          `UPDATE heat_source_connections SET status=$3,last_attempt_at=GREATEST(last_attempt_at,$4),last_successful_sync_at=CASE WHEN $3='connected' THEN $5 ELSE last_successful_sync_at END,watermark_at=GREATEST($6,watermark_at),received=$7,accepted=$8,unresolved=$9,error_code=$10,coverage_status=CASE WHEN $3='connected' AND $9=0 THEN 'complete' WHEN $3='partial' THEN 'partial' ELSE 'unknown' END,updated_at=now() WHERE workspace_id=$1 AND connector_id=$2 AND NOT EXISTS(SELECT 1 FROM heat_source_sync_runs r WHERE r.workspace_id=$1 AND r.connector_id=$2 AND r.started_at>$4)`,
          [
            c.workspaceId,
            c.connectorId,
            body.status,
            body.startedAt,
            body.finishedAt ?? null,
            body.watermarkAt ?? null,
            body.received,
            body.accepted,
            body.unresolved,
            body.errorCode ?? null,
          ],
        );
        if (body.requestId)
          await client.query(
            "UPDATE heat_source_sync_requests SET status='acknowledged' WHERE id=$1 AND workspace_id=$2 AND connector_id=$3 AND status='pending'",
            [body.requestId, c.workspaceId, c.connectorId],
          );
        return { runId: body.runId, status: body.status };
      });
    },
  );
}
