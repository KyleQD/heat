import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { GEOGRAPHIES } from "@heat/intelligence";
import { resolveUser } from "../src/plugins/auth.js";
import { registerIntelligenceRoutes } from "../src/modules/intelligence/intelligence.routes.js";
import { parseConnectorCredentials } from "../src/modules/intelligence/connectors.js";
import { ingestSchema, validateObservationTimes, type IngestBatch } from "../src/modules/intelligence/validation.js";
import type { PgPoolLike } from "../src/modules/types.js";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const CONNECTOR_TOKEN = "test-only-connector-secret-0123456789-abcdef";
const sessionHeaders = { authorization: "Bearer heat_fixture_session" };
const ingestHeaders = { authorization: `Bearer ${CONNECTOR_TOKEN}` };
const config = JSON.stringify([{ connectorId: "tourify-test", sourceId: "tourify", workspaceId: WORKSPACE, subjectType: "event", subjectIds: ["event-owned"], token: CONNECTOR_TOKEN }]);
const now = () => Date.now();
const isoAgo = (ms: number) => new Date(now() - ms).toISOString();

function batch(overrides: Partial<IngestBatch["observations"][number]> = {}): IngestBatch {
  return {
    sourceId: "tourify", workspaceId: WORKSPACE,
    observations: [{ sourceRecordId: "report-v1", metric: "tickets_sold", subjectType: "event", subjectId: "event-owned", geographyId: "us-nv-las-vegas",
      periodStart: isoAgo(86_400_000), periodEnd: isoAgo(120_000), observedAt: isoAgo(60_000), value: 65, sampleSize: null, evidence: "observed", ...overrides }],
  };
}

interface Row { id: string; workspaceId: string; sourceId: string; sourceRecordId: string; metric: string; subjectType: string; subjectId: string; geographyId: string; periodStart: Date; periodEnd: Date; observedAt: Date; value: number; sampleSize: number | null; evidence: string }

/** Transactional fixture: SQL requests are recorded to assert authorization order. */
function fixtureDb() {
  const state = {
    member: true,
    schemaReady: true,
    calls: [] as Array<{ sql: string; values: unknown[] }>,
    rows: [] as Row[],
    receipts: new Map<string, string>(),
    events: [{ id: "44444444-4444-4444-8444-444444444444", title: "Published fixture event", lat: 36.167, lng: -115.145, startsAt: new Date(now() + 3600_000), endsAt: null, updatedAt: new Date(now() - 1000), heatScore: 62, heatConfidence: 80 }],
  };
  let snapshot: { rows: Row[]; receipts: Map<string, string> } | null = null;
  const result = (rows: unknown[]) => ({ rows, rowCount: rows.length });
  const sameWindow = (row: Row, v: unknown[]) => row.workspaceId === v[0] && row.sourceId === v[1] && row.metric === v[2] && row.subjectType === v[3] && row.subjectId === v[4] && row.geographyId === v[5] && row.periodStart.getTime() === new Date(String(v[6])).getTime() && row.periodEnd.getTime() === new Date(String(v[7])).getTime();
  const query = async (sql: string, values: unknown[] = []) => {
    state.calls.push({ sql, values });
    if (sql === "BEGIN") { snapshot = { rows: [...state.rows], receipts: new Map(state.receipts) }; return result([]); }
    if (sql === "ROLLBACK") { if (snapshot) { state.rows = snapshot.rows; state.receipts = snapshot.receipts; } snapshot = null; return result([]); }
    if (sql === "COMMIT") { snapshot = null; return result([]); }
    if (sql.includes("FROM sessions")) return result(values[0] === "heat_fixture_session" ? [{ user_id: USER, revoked_at: null }] : []);
    if (sql.startsWith("UPDATE sessions")) return result([]);
    if (sql.includes("set_config") || sql.includes("pg_advisory_xact_lock")) return result([]);
    if (sql.includes("FROM heat_intelligence_tombstones") || sql.startsWith("SELECT revoked_at FROM heat_source_connections") || sql.includes("INSERT INTO heat_source_connections")) return result([]);
    if(sql.includes("SELECT id,label,kind"))return result([...GEOGRAPHIES]);
    if (sql.includes("FROM events e")) return result(state.events);
    if (!state.schemaReady) throw Object.assign(new Error("missing schema"), { code: "42P01" });
    if (sql.includes("SELECT m.workspace_id")) return result(state.member && values[0] === WORKSPACE && values[1] === USER ? [{ workspace_id: WORKSPACE }] : []);
    if (sql.includes("SELECT o.id")) return result(state.rows.filter((row) => state.member && row.workspaceId === values[0] && (values[4] == null || row.subjectId === values[4]) && (values[5] == null || row.subjectType === values[5]) && (values[6] as string[]).includes(row.metric)));
    if (sql.includes("SELECT id FROM heat_workspaces")) return result(values[0] === WORKSPACE ? [{ id: WORKSPACE }] : []);
    if (sql.includes("SELECT id FROM heat_geographies")) return result(GEOGRAPHIES.filter((g) => (values[0] as string[]).includes(g.id)).map((g) => ({ id: g.id })));
    if (sql.includes("SELECT content_hash")) { const hash = state.receipts.get(values.join("|")); return result(hash ? [{ content_hash: hash }] : []); }
    if (sql.includes("SELECT id, observed_at")) { const row = state.rows.find((candidate) => sameWindow(candidate, values)); return result(row ? [{ id: row.id, observed_at: row.observedAt }] : []); }
    if (sql.includes("INSERT INTO heat_intelligence_receipts")) { state.receipts.set(values.slice(0, 3).join("|"), String(values[3])); return result([]); }
    if (sql.includes("INSERT INTO heat_intelligence_observations")) {
      const row: Row = { id: String(values[8]), workspaceId: String(values[0]), sourceId: String(values[1]), metric: String(values[2]), subjectType: String(values[3]), subjectId: String(values[4]), geographyId: String(values[5]), periodStart: new Date(String(values[6])), periodEnd: new Date(String(values[7])), sourceRecordId: String(values[9]), observedAt: new Date(String(values[10])), value: Number(values[11]), sampleSize: values[12] as number | null, evidence: String(values[13]) };
      state.rows = [...state.rows.filter((candidate) => !sameWindow(candidate, values)), row];
      return result([]);
    }
    throw new Error(`Unrecognized fixture query: ${sql.slice(0, 80)}`);
  };
  return { state, pool: { query, connect: async () => ({ query, release: () => undefined }) } as unknown as PgPoolLike };
}

const apps: FastifyInstance[] = [];
async function makeApp(options: { enabled?: boolean; connectors?: string } = {}) {
  const db = fixtureDb();
  const app = Fastify({ logger: false });
  app.addHook("onRequest", async (req) => { req.user = null; if (req.url.startsWith("/v1/intelligence/map")) await resolveUser(db.pool, req); });
  app.setErrorHandler((err, req, reply) => reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: { code: (err as { code?: string }).code ?? "INTERNAL_ERROR", message: (err as Error).message, requestId: req.id } }));
  registerIntelligenceRoutes(app, db.pool, { HEAT_INTELLIGENCE_ENABLED: options.enabled ?? true, HEAT_INTELLIGENCE_CONNECTORS: options.connectors ?? config });
  await app.ready();
  apps.push(app);
  return { app, ...db };
}
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

describe("intelligence API access boundaries", () => {
  it("publishes layer metadata without deployment credentials or private scope identifiers", async () => {
    const { app, state } = await makeApp();
    const response = await app.inject("/v1/intelligence/layers");
    expect(response.statusCode).toBe(200);
    expect(response.json().layers).toHaveLength(6);
    expect(response.body).not.toContain(CONNECTOR_TOKEN);
    expect(response.body).not.toContain(WORKSPACE);
    expect(state.calls.every(call=>call.sql.includes("FROM heat_geographies"))).toBe(true);
  });

  it("public events work while private intelligence is disabled, using published scheduled events and exact venue locations", async () => {
    const { app, state } = await makeApp({ enabled: false });
    const response = await app.inject("/v1/intelligence/map?layer=events&period=7d");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: "live", layer: "events", points: [{ id: state.events[0]!.id, lat: 36.167, lng: -115.145, value: 1 }] });
    const query = state.calls.find((call) => call.sql.includes("FROM events e"))!;
    expect(query.sql).toContain("visibility_status = 'published'");
    expect(query.sql).toContain("e.status = 'scheduled'");
    expect(query.sql).toContain("deleted_at IS NULL");
    expect(query.values.slice(0, 4)).toEqual([-115.40, 35.95, -114.90, 36.40]);
  });

  it.each(["NaN,30,-114,37", "-180,-85,180,85", "-115,36,-116,37", "-115,,0,37"])("rejects invalid or unbounded bbox %s before reading data", async (bbox) => {
    const { app, state } = await makeApp();
    const response = await app.inject(`/v1/intelligence/map?bbox=${encodeURIComponent(bbox)}`);
    expect(response.statusCode).toBe(bbox.includes(",,") ? 400 : 422);
    expect(state.calls).toHaveLength(0);
  });

  it("denies absent and forged sessions without reading private aggregates", async () => {
    const { app, state } = await makeApp();
    expect((await app.inject(`/v1/intelligence/map?layer=tickets&workspaceId=${WORKSPACE}`)).statusCode).toBe(401);
    expect((await app.inject({ url: `/v1/intelligence/map?layer=tickets&workspaceId=${WORKSPACE}`, headers: { authorization: "Bearer forged" } })).statusCode).toBe(401);
    expect(state.calls.some((call) => call.sql.includes("heat_intelligence_observations"))).toBe(false);
  });

  it("checks workspace membership before aggregate access and never caches private data", async () => {
    const { app, state } = await makeApp();
    await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload: batch() });
    state.calls = [];
    const url = `/v1/intelligence/map?layer=tickets&workspaceId=${WORKSPACE}&subjectType=event&subjectId=event-owned`;
    const response = await app.inject({ url, headers: sessionHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json().points[0].value).toBe(65);
    const membershipIndex = state.calls.findIndex((call) => call.sql.includes("SELECT m.workspace_id"));
    const observationIndex = state.calls.findIndex((call) => call.sql.includes("SELECT o.id"));
    expect(membershipIndex).toBeLessThan(observationIndex);
    state.member = false;
    state.calls = [];
    const denied = await app.inject({ url, headers: sessionHeaders });
    expect(denied.statusCode).toBe(403);
    expect(state.calls.some((call) => call.sql.includes("SELECT o.id"))).toBe(false);
    expect(state.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("a valid session cannot change workspaceId to read another tenant", async () => {
    const { app, state } = await makeApp();
    const response = await app.inject({ url: `/v1/intelligence/map?layer=listeners&workspaceId=${OTHER_WORKSPACE}&subjectType=artist`, headers: sessionHeaders });
    expect(response.statusCode).toBe(403);
    expect(state.calls.some((call) => call.sql.includes("SELECT o.id"))).toBe(false);
  });

  it("requires an explicit subject namespace and returns a stable unavailable state for missing storage", async () => {
    const { app, state } = await makeApp();
    expect((await app.inject({ url: `/v1/intelligence/map?layer=listeners&workspaceId=${WORKSPACE}&subjectId=event-owned`, headers: sessionHeaders })).statusCode).toBe(400);
    state.schemaReady = false;
    const response = await app.inject({ url: `/v1/intelligence/map?layer=listeners&workspaceId=${WORKSPACE}&subjectType=artist`, headers: sessionHeaders });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("INTELLIGENCE_NOT_READY");
    expect(response.body).not.toContain("SELECT");
  });

  it.each(["listeners", "presence"] as const)("bbox does not turn %s cohorts into a cross-market unique total", async (layer) => {
    const { app, state } = await makeApp();
    const observation = batch().observations[0]!;
    const completedHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    state.rows = ["us-nv-las-vegas", "us-ca-los-angeles"].map((geographyId, index) => ({
      ...observation, id: `cohort-${index}`, sourceRecordId: `cohort-report-${index}`, workspaceId: WORKSPACE, sourceId: "flow", geographyId,
      metric: layer, subjectType: "artist", subjectId: "artist-owned", sampleSize: 100, value: 100,
      periodStart: layer === "presence" ? new Date(completedHour - 3_600_000) : new Date(observation.periodStart),
      periodEnd: layer === "presence" ? new Date(completedHour) : new Date(observation.periodEnd), observedAt: layer === "presence" ? new Date() : new Date(observation.observedAt),
    }));
    const response = await app.inject({ url: `/v1/intelligence/map?layer=${layer}&workspaceId=${WORKSPACE}&subjectType=artist&bbox=-125,25,-95,50`, headers: sessionHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json().points).toHaveLength(2);
    expect(response.json().summary.totalValue).toBeNull();
  });

  it("bbox preserves unknown sales and strongest-market state for capacity-only ticket data", async () => {
    const { app, state } = await makeApp();
    const observation = batch({ metric: "ticket_capacity", value: 500 }).observations[0]!;
    state.rows = [{ ...observation, id: "capacity-only", workspaceId: WORKSPACE, sourceId: "tourify", periodStart: new Date(observation.periodStart), periodEnd: new Date(observation.periodEnd), observedAt: new Date(observation.observedAt) }];
    const response = await app.inject({ url: `/v1/intelligence/map?layer=tickets&workspaceId=${WORKSPACE}&subjectType=event&bbox=-125,25,-95,50`, headers: sessionHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json().summary.totalValue).toBeNull();
    expect(response.json().summary.strongestMarket).toBeNull();
  });

  it("a fresh streams report or refreshed watermark cannot make old listener measurements fresh", async () => {
    const { app, state } = await makeApp();
    const row = batch().observations[0]!;
    state.rows = ["listeners", "streams"].map((metric, index) => ({
      ...row, id: `freshness-${index}`, sourceRecordId: `freshness-report-${index}`, workspaceId: WORKSPACE,
      sourceId: "flow", metric, subjectType: "artist", subjectId: "artist-owned", sampleSize: 100, value: 100,
      periodStart: new Date(Date.now() - (metric === "listeners" ? 8 : 2) * 3_600_000),
      periodEnd: new Date(Date.now() - (metric === "listeners" ? 7 : 1) * 3_600_000), observedAt: new Date(Date.now()-1000),
    }));
    const response = await app.inject({ url: `/v1/intelligence/map?layer=listeners&period=24h&workspaceId=${WORKSPACE}&subjectType=artist`, headers: sessionHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json().points[0].freshness).toBe("stale");
    expect(response.json().sources[0]).toMatchObject({status:"unavailable",connectionStatus:"not_connected",evidenceFreshness:"stale"});
  });

  it("keeps the latest complete daily source window and its comparable baseline after midnight", async () => {
    const { app, state } = await makeApp();
    const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000;
    const row = batch().observations[0]!;
    state.rows = [0, 1].map((index) => ({
      ...row, id: `daily-${index}`, sourceRecordId: `daily-${index}`, workspaceId: WORKSPACE, sourceId: "tourify",
      value: index === 0 ? 80 : 40, periodStart: new Date(midnight - (index + 1) * 86_400_000),
      periodEnd: new Date(midnight - index * 86_400_000), observedAt: new Date(),
    }));
    const response = await app.inject({ url: `/v1/intelligence/map?layer=tickets&period=24h&workspaceId=${WORKSPACE}&subjectType=event`, headers: sessionHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json().points[0]).toMatchObject({ value: 80, trendPct: 100 });
    const query = state.calls.find((call) => call.sql.includes("SELECT o.id"))!;
    expect(Date.now() - (query.values[2] as Date).getTime()).toBeGreaterThanOrEqual(2 * 86_400_000);
    expect(query.values[6]).toEqual(["tickets_sold", "ticket_capacity"]);
  });
});

describe("trusted aggregate ingestion", () => {
  it("disables ingestion without configured credentials and rejects ordinary user sessions", async () => {
    const disabled = await makeApp({ connectors: "" });
    expect((await disabled.app.inject({ method: "POST", url: "/v1/intelligence/ingest", payload: batch() })).statusCode).toBe(503);
    expect(disabled.state.calls).toHaveLength(0);
    const { app, state } = await makeApp();
    expect((await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: sessionHeaders, payload: batch() })).statusCode).toBe(401);
    expect(state.calls).toHaveLength(0);
  });

  it.each(["source", "workspace", "subject", "namespace"])("binds connector credentials to %s", async (field) => {
    const { app, state } = await makeApp();
    const payload = batch();
    if (field === "source") payload.sourceId = "flow";
    if (field === "workspace") payload.workspaceId = OTHER_WORKSPACE;
    if (field === "subject") payload.observations[0]!.subjectId = "not-owned";
    if (field === "namespace") payload.observations[0]!.subjectType = "artist";
    const response = await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload });
    expect(response.statusCode).toBe(403);
    expect(state.calls).toHaveLength(0);
  });

  it("deduplicates retries and replaces a corrected aggregate instead of adding its prior value", async () => {
    const { app, state } = await makeApp();
    const original = batch();
    const ingest = (payload: IngestBatch) => app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload });
    expect((await ingest(original)).json()).toMatchObject({ accepted: 1, duplicates: 0, corrected: 0 });
    expect((await ingest(original)).json()).toMatchObject({ accepted: 0, duplicates: 1 });
    const correction = structuredClone(original);
    Object.assign(correction.observations[0]!, { sourceRecordId: "report-v2", value: 60, observedAt: isoAgo(20_000) });
    expect((await ingest(correction)).json()).toMatchObject({ accepted: 1, corrected: 1 });
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]!.value).toBe(60);
    expect((await ingest(original)).json()).toMatchObject({ duplicates: 1 });
    expect(state.rows[0]!.value).toBe(60);
    const conflict = structuredClone(original);
    conflict.observations[0]!.value = 80;
    expect((await ingest(conflict)).statusCode).toBe(409);
    expect(state.rows[0]!.value).toBe(60);
  });

  it("rejects stale revisions and rolls back the entire batch on a later conflict", async () => {
    const { app, state } = await makeApp();
    const original = batch();
    const ingest = (payload: IngestBatch) => app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload });
    await ingest(original);
    const stale = structuredClone(original);
    stale.observations[0]!.sourceRecordId = "stale-v0";
    expect((await ingest(stale)).statusCode).toBe(409);
    const conflictBatch = structuredClone(original);
    conflictBatch.observations[0]!.value = 99;
    conflictBatch.observations.unshift({ ...original.observations[0]!, sourceRecordId: "new-city", geographyId: "us-ca-los-angeles" });
    expect((await ingest(conflictBatch)).statusCode).toBe(409);
    expect(state.rows).toHaveLength(1);
    expect(state.receipts.size).toBe(1);
  });

  it("rejects raw fields and oversized batches before writes, and resolves geography against the managed registry", async () => {
    const { app, state } = await makeApp();
    for (const overrides of [{ lat: 36.1 }, { userId: USER }, { geographyId: "home-123" }, { metric: "precise_location" }]) {
      const payload = batch();
      Object.assign(payload.observations[0]!, overrides);
      expect((await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload })).statusCode).toBe("geographyId" in overrides ? 422 : 400);
    }
    const oversized = batch();
    oversized.observations = Array.from({ length: 501 }, (_, index) => ({ ...oversized.observations[0]!, sourceRecordId: `row-${index}` }));
    expect((await app.inject({ method: "POST", url: "/v1/intelligence/ingest", headers: ingestHeaders, payload: oversized })).statusCode).toBe(400);
    expect(state.calls.some(call=>call.sql.includes("INSERT INTO heat_intelligence"))).toBe(false);
  });

  it("rejects nonfinite, future, negative and invalid-window data", () => {
    expect(ingestSchema.safeParse(batch({ value: Infinity })).success).toBe(false);
    expect(ingestSchema.safeParse(batch({ value: NaN })).success).toBe(false);
    expect(ingestSchema.safeParse(batch({ value: -1 })).success).toBe(false);
    expect(() => validateObservationTimes(batch({ observedAt: new Date(now() + 60_000).toISOString() }), new Date())).toThrow(/future/);
    expect(() => validateObservationTimes(batch({ periodStart: isoAgo(1000) }), new Date())).toThrow(/ordered/);
    expect(() => validateObservationTimes(batch({ metric: "presence", sampleSize: 60 }), new Date())).toThrow(/UTC hour/);
  });

  it("reports config errors without echoing tokens and rejects duplicate credentials", () => {
    expect(() => parseConnectorCredentials(`[{"token":"${CONNECTOR_TOKEN}"}]`)).toThrow("SAFE_CONFIG_ERROR");
    try { parseConnectorCredentials(`[{"token":"${CONNECTOR_TOKEN}"}]`); } catch (error) { expect(String(error)).not.toContain(CONNECTOR_TOKEN); }
    const item = JSON.parse(config)[0];
    expect(() => parseConnectorCredentials(JSON.stringify([item, { ...item, connectorId: "second" }]))).toThrow("SAFE_CONFIG_ERROR");
  });
});
