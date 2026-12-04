/** Dedicated isolated PostgreSQL only. Proves real worker-role permissions. */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  recalculateEventHeat,
  SCORING_MODEL_VERSION,
} from "../src/modules/heat/engine.js";
import { executeJob, JOBS } from "../src/worker.js";

const enabled = process.env.HEAT_INTELLIGENCE_DATABASE_TESTS === "1";
const connectionString =
  process.env.DATABASE_URL ?? "postgres://heat:heat@127.0.0.1:5433/heat";
const role = "heat_worker_activation_test";
const eventId = crypto.randomUUID(),
  userId = crypto.randomUUID();

describe.skipIf(!enabled)("dedicated worker runtime boundary", () => {
  let admin: pg.Pool, worker: pg.Pool, workerUrl: string;
  const runIds: string[] = [];
  beforeAll(async () => {
    const url = new URL(connectionString);
    if (
      !["localhost", "127.0.0.1"].includes(url.hostname) ||
      url.port !== "5433"
    )
      throw new Error("Worker tests require isolated local PostgreSQL on5433");
    admin = new pg.Pool({ connectionString });
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.query(
      `CREATE ROLE ${role} LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD 'local-fixture-only'`,
    );
    await admin.query(`GRANT heat_worker TO ${role}`);
    const auth = new URL(connectionString);
    auth.username = role;
    auth.password = "local-fixture-only";
    workerUrl = auth.href;
    worker = new pg.Pool({ connectionString: workerUrl });
    await admin.query(
      "INSERT INTO users(id,auth_provider) VALUES($1,'email')",
      [userId],
    );
    await admin.query(
      "INSERT INTO events(id,title,normalized_title,category_id,location,starts_at,capacity,source_count,verification_level) VALUES($1,'Worker activation fixture','worker activation fixture',(SELECT id FROM event_categories WHERE key='music'),ST_SetSRID(ST_MakePoint(-115.14,36.17),4326)::geography,now()+interval '2 days',1000,1,'source_verified')",
      [eventId],
    );
  });
  afterAll(async () => {
    await worker?.end();
    if (admin) {
      await admin.query(
        "DROP TRIGGER IF EXISTS worker_activation_fail_snapshot ON event_heat_snapshots",
      );
      await admin.query(
        "DROP FUNCTION IF EXISTS worker_activation_fail_snapshot()",
      );
      await admin.query("DELETE FROM events WHERE id=$1", [eventId]);
      await admin.query("DELETE FROM users WHERE id=$1", [userId]);
      await admin.query("DELETE FROM job_runs WHERE id=ANY($1::uuid[])", [
        runIds,
      ]);
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
      await admin.end();
    }
  });

  it("has only worker membership and the exact snapshot/session permissions", async () => {
    const auth = (
      await worker.query(
        "SELECT current_user,rolsuper,rolbypassrls,pg_has_role(current_user,'heat_api','member') AS api_role,pg_has_role(current_user,'heat_identity_runtime','member') AS identity_role FROM pg_roles WHERE rolname=current_user",
      )
    ).rows[0];
    expect(auth).toEqual({
      current_user: role,
      rolsuper: false,
      rolbypassrls: false,
      api_role: false,
      identity_role: false,
    });
    const grants = (
      await worker.query(
        "SELECT has_table_privilege(current_user,'event_heat_snapshots','INSERT') AS snapshot_insert,has_table_privilege(current_user,'event_heat_snapshots','DELETE') AS snapshot_delete,has_table_privilege(current_user,'sessions','DELETE') AS session_delete,has_table_privilege(current_user,'heat_workspace_members','INSERT') AS membership_write,has_table_privilege(current_user,'heat_intelligence_observations','SELECT') AS analytics_read",
      )
    ).rows[0];
    expect(grants).toEqual({
      snapshot_insert: true,
      snapshot_delete: false,
      session_delete: true,
      membership_write: false,
      analytics_read: false,
    });
  });

  it("rolls back the score/model stamp when its audit snapshot fails", async () => {
    await admin.query(
      `CREATE FUNCTION worker_activation_fail_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_id='${eventId}'::uuid THEN RAISE EXCEPTION 'fixture snapshot failure'; END IF; RETURN NEW; END $$`,
    );
    await admin.query(
      "CREATE TRIGGER worker_activation_fail_snapshot BEFORE INSERT ON event_heat_snapshots FOR EACH ROW EXECUTE FUNCTION worker_activation_fail_snapshot()",
    );
    await expect(recalculateEventHeat(worker, eventId)).rejects.toThrow(
      "fixture snapshot failure",
    );
    const event = (
      await admin.query(
        "SELECT heat_score,heat_model_version,heat_calculated_at FROM events WHERE id=$1",
        [eventId],
      )
    ).rows[0];
    expect(event).toEqual({
      heat_score: null,
      heat_model_version: null,
      heat_calculated_at: null,
    });
    expect(
      (
        await admin.query(
          "SELECT id FROM event_heat_snapshots WHERE event_id=$1",
          [eventId],
        )
      ).rowCount,
    ).toBe(0);
    await admin.query(
      "DROP TRIGGER worker_activation_fail_snapshot ON event_heat_snapshots",
    );
    await admin.query("DROP FUNCTION worker_activation_fail_snapshot()");
  });

  it("runs the actual bounded one-shot process and records successful model catch-up", async () => {
    const path = resolve(import.meta.dirname, "../src/worker.ts");
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        path,
        "--once",
        "heat_model_refresh",
        "--timeout-ms",
        "15000",
      ],
      {
        cwd: resolve(import.meta.dirname, "../../.."),
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: workerUrl,
          REDIS_URL: "",
          TICKETMASTER_API_KEY: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "",
      errors = "";
    child.stdout.on("data", (data) => {
      output += String(data);
    });
    child.stderr.on("data", (data) => {
      errors += String(data);
    });
    const [code] = await once(child, "exit");
    expect(code, errors || output).toBe(0);
    const receipt = JSON.parse(output.trim());
    runIds.push(receipt.runId);
    expect(receipt).toMatchObject({
      job: "heat_model_refresh",
      status: "success",
      recorded: true,
      failed: 0,
    });
    expect(receipt.processed).toBeGreaterThanOrEqual(1);
    expect(
      (
        await admin.query(
          "SELECT status,finished_at FROM job_runs WHERE id=$1",
          [receipt.runId],
        )
      ).rows[0],
    ).toMatchObject({ status: "success", finished_at: expect.any(Date) });
    expect(
      (
        await admin.query("SELECT heat_model_version FROM events WHERE id=$1", [
          eventId,
        ])
      ).rows[0].heat_model_version,
    ).toBe(SCORING_MODEL_VERSION);
    expect(
      (
        await admin.query(
          "SELECT id FROM event_heat_snapshots WHERE event_id=$1",
          [eventId],
        )
      ).rowCount,
    ).toBe(1);
  }, 25_000);

  it("removes expired sessions while retaining a current session under the worker role", async () => {
    await admin.query(
      "INSERT INTO sessions(token,user_id,expires_at) VALUES($1,$3,now()-interval '8 days'),($2,$3,now()+interval '1 day')",
      [`worker-old-${userId}`, `worker-active-${userId}`, userId],
    );
    const outcome = await executeJob(
      worker,
      JOBS.find((job) => job.name === "session_cleanup")!,
    );
    runIds.push(outcome.runId);
    expect(outcome).toMatchObject({
      status: "success",
      recorded: true,
      failed: 0,
    });
    expect(
      (
        await admin.query("SELECT token FROM sessions WHERE user_id=$1", [
          userId,
        ])
      ).rows,
    ).toEqual([{ token: `worker-active-${userId}` }]);
  });
});
