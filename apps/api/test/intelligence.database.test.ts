/** Opt-in real Postgres/PostGIS integration; never targets a remote database. */
import crypto from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerIntelligenceRoutes } from "../src/modules/intelligence/intelligence.routes.js";
import { resolveUser } from "../src/plugins/auth.js";

const enabled = process.env.HEAT_INTELLIGENCE_DATABASE_TESTS === "1";
const connectionString = process.env.DATABASE_URL ?? "postgres://heat:heat@127.0.0.1:5433/heat";
const WORKSPACE = "e1111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "e2222222-2222-4222-8222-222222222222";
const MEMBER = "e3333333-3333-4333-8333-333333333333";
const STRANGER = "e4444444-4444-4444-8444-444444444444";
const runtimeRole = "heat_runtime_intelligence_test";
const token = `fixture_${crypto.randomBytes(24).toString("hex")}`;

describe.skipIf(!enabled)("intelligence real database isolation", () => {
  let admin: pg.Pool;
  let runtime: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    const url = new URL(connectionString);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.port !== "5433") throw new Error("Database tests require isolated local Postgres on port 5433");
    admin = new pg.Pool({ connectionString });
    // Role is a test-only login inheriting real production runtime grants.
    await admin.query(`DROP ROLE IF EXISTS ${runtimeRole}`);
    await admin.query(`CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT PASSWORD 'local-fixture-only'`);
    await admin.query(`GRANT heat_api TO ${runtimeRole}`);
    // Each client sets the real role so RLS policies target heat_api directly.
    const runtimeUrl = new URL(connectionString);
    runtimeUrl.username = runtimeRole;
    runtimeUrl.password = "local-fixture-only";
    runtime = new pg.Pool({ connectionString: runtimeUrl.href, options: "-c role=heat_api", max: 3 });
    await admin.query("INSERT INTO users(id, auth_provider) VALUES ($1, 'email'), ($2, 'email')", [MEMBER, STRANGER]);
    await admin.query("INSERT INTO sessions(token, user_id, expires_at) VALUES ('intelligence-member-session', $1, now()+interval '1 day'), ('intelligence-stranger-session', $2, now()+interval '1 day')", [MEMBER, STRANGER]);
    await admin.query("INSERT INTO heat_workspaces(id,name) VALUES ($1,'Intelligence test A'), ($2,'Intelligence test B')", [WORKSPACE, OTHER_WORKSPACE]);
    await admin.query("INSERT INTO heat_workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'viewer')", [WORKSPACE, MEMBER]);
    app = Fastify({ logger: false });
    app.addHook("onRequest", async (req) => { req.user = null; if (req.url.startsWith("/v1/intelligence/map")) await resolveUser(runtime, req); });
    app.setErrorHandler((error, req, reply) => reply.status((error as { statusCode?: number }).statusCode ?? 500).send({ error: { code: (error as { code?: string }).code ?? "INTERNAL_ERROR", message: (error as Error).message, requestId: req.id } }));
    registerIntelligenceRoutes(app, runtime, {
      HEAT_INTELLIGENCE_ENABLED: true,
      HEAT_INTELLIGENCE_CONNECTORS: JSON.stringify([{ connectorId: "db-test", sourceId: "tourify", workspaceId: WORKSPACE, subjectType: "event", subjectIds: ["test-event", "window-event"], token }]),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await runtime?.end();
    if (admin) {
      await admin.query("DELETE FROM heat_workspaces WHERE id = ANY($1::uuid[])", [[WORKSPACE, OTHER_WORKSPACE]]);
      await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[MEMBER, STRANGER]]);
      await admin.query(`DROP ROLE IF EXISTS ${runtimeRole}`);
      await admin.end();
    }
  });

  it("runtime role is non-superuser, does not own private tables, and cannot provision membership", async () => {
    const role = await runtime.query("SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user");
    expect(role.rows[0]).toMatchObject({ current_user: "heat_api", rolsuper: false, rolbypassrls: false });
    const tables = await runtime.query("SELECT relname, relrowsecurity, relforcerowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relname IN ('heat_workspace_members','heat_intelligence_observations','heat_intelligence_receipts')");
    expect(tables.rows).toHaveLength(3);
    for (const table of tables.rows) { expect(table.relrowsecurity).toBe(true); expect(table.relforcerowsecurity).toBe(true); expect(table.owner).not.toBe("heat_api"); }
    await expect(runtime.query("INSERT INTO heat_workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner')", [OTHER_WORKSPACE, STRANGER])).rejects.toMatchObject({ code: "42501" });
  });

  it("ingests, retries and corrects through the real constrained runtime role", async () => {
    const payload = {
      sourceId: "tourify", workspaceId: WORKSPACE,
      observations: [{ sourceRecordId: "db-report-v1", metric: "tickets_sold", subjectType: "event", subjectId: "test-event", geographyId: "us-nv-las-vegas", periodStart: new Date(Date.now()-86_400_000).toISOString(), periodEnd: new Date(Date.now()-120_000).toISOString(), observedAt: new Date(Date.now()-60_000).toISOString(), value: 80, sampleSize: null, evidence: "observed" }],
    };
    const ingest = (body: typeof payload) => app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: { authorization: `Bearer ${token}` }, payload: body });
    const first = await ingest(payload);
    expect(first.statusCode, first.body).toBe(202);
    expect((await ingest(payload)).json()).toMatchObject({ accepted: 0, duplicates: 1 });
    const correction = structuredClone(payload);
    Object.assign(correction.observations[0]!, { sourceRecordId: "db-report-v2", observedAt: new Date(Date.now()-20_000).toISOString(), value: 75 });
    const corrected = await ingest(correction);
    expect(corrected.statusCode, corrected.body).toBe(202);
    expect(corrected.json()).toMatchObject({ accepted: 1, corrected: 1 });
    const stored = await admin.query("SELECT value FROM heat_intelligence_observations WHERE workspace_id=$1", [WORKSPACE]);
    expect(stored.rows).toEqual([{ value: 75 }]);
    const immutableConflict = structuredClone(payload);
    immutableConflict.observations[0]!.value = 100;
    expect((await ingest(immutableConflict)).statusCode).toBe(409);
    expect((await ingest(payload)).json()).toMatchObject({ duplicates: 1 });
    const stillCurrent = await admin.query("SELECT value FROM heat_intelligence_observations WHERE workspace_id=$1", [WORKSPACE]);
    expect(stillCurrent.rows).toEqual([{ value: 75 }]);
  });

  it("retains a completed daily report and prior full-day baseline across the SQL rolling cutoff", async () => {
    const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const payload = {
      workspaceId: WORKSPACE, sourceId: "tourify",
      observations: [0, 1].map((index) => ({
        sourceRecordId: `daily-window-${index}`, metric: "tickets_sold", subjectType: "event", subjectId: "window-event",
        geographyId: "us-nv-las-vegas", periodStart: new Date(midnight - (index + 1) * 86_400_000).toISOString(),
        periodEnd: new Date(midnight - index * 86_400_000).toISOString(), observedAt: new Date().toISOString(),
        value: index === 0 ? 80 : 40, sampleSize: null, evidence: "observed",
      })),
    };
    const ingested = await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: { authorization: `Bearer ${token}` }, payload });
    expect(ingested.statusCode, ingested.body).toBe(202);
    const response = await app.inject({ url: `/v1/intelligence/map?layer=tickets&period=24h&workspaceId=${WORKSPACE}&subjectType=event&subjectId=window-event`, headers: { authorization: "Bearer intelligence-member-session" } });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().points[0]).toMatchObject({ value: 80, trendPct: 100 });
  });

  it("filters layer metrics and reduces hourly snapshots before the private query budget", async () => {
    // 9 cities x 600 hours is ordinary 25-day presence history, already over
    // the 5,000-response budget. It must not break unrelated audience reports.
    await admin.query(`INSERT INTO heat_intelligence_receipts(workspace_id,source_id,source_record_id,content_hash,connector_id)
      SELECT $1,'flow','load-presence:'||g.id||':'||h,repeat('a',64),'db-volume'
      FROM heat_geographies g CROSS JOIN generate_series(1,600) h`, [WORKSPACE]);
    await admin.query(`INSERT INTO heat_intelligence_observations
      (id,workspace_id,source_id,source_record_id,metric,subject_type,subject_id,geography_id,period_start,period_end,observed_at,value,sample_size,evidence)
      SELECT gen_random_uuid(),$1,'flow','load-presence:'||g.id||':'||h,'presence','artist','volume-artist',g.id,
        date_trunc('hour',now())-h*interval '1 hour',date_trunc('hour',now())-(h-1)*interval '1 hour',now(),100,100,'observed'
      FROM heat_geographies g CROSS JOIN generate_series(1,600) h`, [WORKSPACE]);
    await admin.query(`INSERT INTO heat_intelligence_receipts(workspace_id,source_id,source_record_id,content_hash,connector_id)
      VALUES ($1,'flow','load-listeners',repeat('b',64),'db-volume')`, [WORKSPACE]);
    await admin.query(`INSERT INTO heat_intelligence_observations
      (id,workspace_id,source_id,source_record_id,metric,subject_type,subject_id,geography_id,period_start,period_end,observed_at,value,sample_size,evidence)
      VALUES (gen_random_uuid(),$1,'flow','load-listeners','listeners','artist','volume-artist','us-nv-las-vegas',now()-interval '1 day',now()-interval '1 hour',now(),100,100,'observed')`, [WORKSPACE]);
    const headers = { authorization: "Bearer intelligence-member-session" };
    const query = `period=30d&workspaceId=${WORKSPACE}&subjectType=artist&subjectId=volume-artist`;
    const audience = await app.inject({ url: `/v1/intelligence/map?layer=listeners&${query}`, headers });
    expect(audience.statusCode, audience.body).toBe(200);
    expect(audience.json().points).toHaveLength(1);
    expect(audience.json().points[0].value).toBe(100);
    const presence = await app.inject({ url: `/v1/intelligence/map?layer=presence&${query}`, headers });
    expect(presence.statusCode, presence.body).toBe(200);
    expect(presence.json().points).toHaveLength(9);
    expect(presence.json().points.every((point: { value: number }) => point.value === 100)).toBe(true);
    expect(presence.json().summary.totalValue).toBeNull();
  });

  it("members read only their workspace, revocation applies immediately, and pooled context is reset", async () => {
    const url = `/v1/intelligence/map?layer=tickets&workspaceId=${WORKSPACE}&subjectType=event&subjectId=test-event`;
    const memberHeaders = { authorization: "Bearer intelligence-member-session" };
    const response = await app.inject({ url, headers: memberHeaders });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().points[0].value).toBe(75);
    expect((await app.inject({ url, headers: { authorization: "Bearer intelligence-stranger-session" } })).statusCode).toBe(403);
    expect((await app.inject({ url: url.replace(WORKSPACE, OTHER_WORKSPACE), headers: memberHeaders })).statusCode).toBe(403);
    // A connection reused without transaction-local context sees no analytics.
    expect((await runtime.query("SELECT id FROM heat_intelligence_observations")).rows).toEqual([]);
    await admin.query("UPDATE heat_workspace_members SET revoked_at=now() WHERE workspace_id=$1 AND user_id=$2", [WORKSPACE, MEMBER]);
    expect((await app.inject({ url, headers: memberHeaders })).statusCode).toBe(403);
  });

  it("RLS blocks cross-workspace writes even in trusted connector context", async () => {
    const client = await runtime.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('heat.workspace_id',$1,true),set_config('heat.ingest','true',true)", [WORKSPACE]);
      await expect(client.query("INSERT INTO heat_intelligence_receipts(workspace_id,source_id,source_record_id,content_hash,connector_id) VALUES ($1,'tourify','cross-scope',$2,'db-test')", [OTHER_WORKSPACE, "a".repeat(64)])).rejects.toMatchObject({ code: "42501" });
    } finally { await client.query("ROLLBACK"); client.release(); }
  });
});
