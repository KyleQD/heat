/** Real bootstrap/role validation. Runs only against the disposable local CI DB. */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrationManifest, runMigrations } from "../src/db/migrate.js";
import { inspectDatabaseTarget, inspectRuntimeRole, type MigrationManifest } from "../src/db/targetGuard.js";

const enabled = process.env.HEAT_INTELLIGENCE_DATABASE_TESTS === "1";
const suffix = `${process.pid}_${Math.floor(Math.random() * 1_000_000)}`;
const database = `heat_bootstrap_${suffix}`;
const logins = { migrator: `heat_boot_m_${suffix}`, api: `heat_boot_a_${suffix}`, worker: `heat_boot_w_${suffix}` };

describe.skipIf(!enabled)("dedicated database activation", () => {
  let admin: pg.Pool, owner: pg.Pool, migrator: pg.Pool, api: pg.Pool, worker: pg.Pool;
  let manifest: MigrationManifest;
  let applied: string[];
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "postgres://heat:heat@127.0.0.1:5433/heat");
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.port !== "5433") throw new Error("Migration tests require isolated local PostgreSQL on5433");
    admin = new pg.Pool({ connectionString: url.href });
    await admin.query(`CREATE DATABASE ${database}`);
    url.pathname = `/${database}`;
    owner = new pg.Pool({ connectionString: url.href });
    await owner.query(await readFile(resolve(import.meta.dirname, "../../../infra/bootstrap-heat.sql"), "utf8"));
    for (const [kind, name] of Object.entries(logins)) {
      await admin.query(`CREATE ROLE ${name} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'activation-fixture-only'`);
      await admin.query(`GRANT heat_${kind} TO ${name}`);
    }
    const runtime = (name: string) => {
      const auth = new URL(url);
      auth.username = name;
      auth.password = "activation-fixture-only";
      return new pg.Pool({ connectionString: auth.href, max: 1, statement_timeout: 10000 });
    };
    migrator = runtime(logins.migrator); api = runtime(logins.api); worker = runtime(logins.worker);
    manifest = await loadMigrationManifest();
    applied = await runMigrations(migrator, "up", { role: "heat_migrator" });
  });
  afterAll(async () => {
    await Promise.all([migrator?.end(), api?.end(), worker?.end(), owner?.end()]);
    if (admin) {
      // pg-pool can resolve end() just before PostgreSQL observes the socket FIN.
      // Wait for that acknowledgement; never force-kill a disconnecting client.
      for (let attempt = 0; attempt < 50; attempt++) {
        const active = await admin.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1", [database]);
        if (active.rows[0].count === 0) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await admin.query(`DROP DATABASE IF EXISTS ${database}`);
      for (const name of Object.values(logins)) await admin.query(`DROP ROLE IF EXISTS ${name}`);
      await admin.end();
    }
  });

  it("refuses an occupied fresh public schema before creating a migration ledger", async () => {
    const foreignDatabase = `${database}_foreign`;
    await admin.query(`CREATE DATABASE ${foreignDatabase}`);
    const address = new URL(process.env.DATABASE_URL ?? "postgres://heat:heat@127.0.0.1:5433/heat");
    address.pathname = `/${foreignDatabase}`;
    const foreign = new pg.Pool({ connectionString: address.href, max: 1 });
    try {
      await foreign.query("CREATE TABLE users(id int PRIMARY KEY, source text)");
      await foreign.query("INSERT INTO users VALUES(1,'preserve')");
      await expect(runMigrations(foreign)).rejects.toMatchObject({ code: "DATABASE_TARGET_OCCUPIED" });
      expect((await foreign.query("SELECT to_regclass('public.schema_migrations') AS ledger")).rows[0].ledger).toBeNull();
      expect((await foreign.query("SELECT source FROM users")).rows).toEqual([{ source: "preserve" }]);
      await expect(foreign.query(await readFile(resolve(import.meta.dirname, "../../../infra/bootstrap-heat.sql"), "utf8"))).rejects.toThrow("empty dedicated HEAT public schema");
      await foreign.query("ROLLBACK");
    } finally {
      await foreign.end();
      for (let attempt = 0; attempt < 50; attempt++) {
        if ((await admin.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=$1", [foreignDatabase])).rows[0].count === 0) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await admin.query(`DROP DATABASE ${foreignDatabase}`);
    }
  });

  it("migrates every version as the non-superuser group and restores the login role", async () => {
    expect(applied).toEqual(manifest.files);
    await expect(runMigrations(owner, "up", { role: "heat_migrator" })).rejects.toMatchObject({ code: "MIGRATION_ROLE" });
    expect(await runMigrations(migrator, "up", { role: "heat_migrator" })).toEqual([]);
    const owners = await owner.query("SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname='public' AND tablename<>'spatial_ref_sys'");
    expect(owners.rows).toEqual([{ tableowner: "heat_migrator" }]);
    const identity = await migrator.query("SELECT current_user");
    expect(identity.rows[0].current_user).toBe(logins.migrator);
    await expect(inspectRuntimeRole(api, "api")).resolves.toBeUndefined();
    await expect(inspectRuntimeRole(worker, "worker")).resolves.toBeUndefined();
  });

  it("makes migration history read-only for both runtime logins", async () => {
    for (const db of [api, worker]) {
      const result = await db.query("SELECT has_table_privilege(current_user,'schema_migrations','SELECT') AS readable,has_table_privilege(current_user,'schema_migrations','INSERT,UPDATE,DELETE,TRUNCATE') AS mutable");
      expect(result.rows[0]).toEqual({ readable: true, mutable: false });
      await expect(inspectDatabaseTarget(db, manifest)).resolves.toMatchObject({ initialized: true, pending: [] });
    }
  });

  it("refuses runtime logins that inherit ownership of security-definer functions", async () => {
    await owner.query("CREATE FUNCTION heat_guard_fixture() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'");
    try {
      await owner.query(`ALTER FUNCTION heat_guard_fixture() OWNER TO ${logins.api}`);
      await expect(inspectRuntimeRole(api, "api")).rejects.toMatchObject({ code: "RUNTIME_ROLE_OWNER" });
    } finally { await owner.query("DROP FUNCTION heat_guard_fixture()"); }
  });

  it("detects missing provider permissions instead of accepting partial comma-separated grants", async () => {
    await owner.query("REVOKE INSERT ON event_sources FROM heat_worker");
    try { await expect(inspectRuntimeRole(worker, "worker")).rejects.toMatchObject({ code: "RUNTIME_GRANT_MISSING" }); }
    finally { await owner.query("GRANT INSERT ON event_sources TO heat_worker"); }
    await owner.query("REVOKE UPDATE ON event_stars FROM heat_api");
    try { await expect(inspectRuntimeRole(api, "api")).rejects.toMatchObject({ code: "RUNTIME_GRANT_MISSING" }); }
    finally { await owner.query("GRANT UPDATE ON event_stars TO heat_api"); }
  });

  it("requires sequence allocation privileges in addition to snapshot INSERT", async () => {
    await owner.query("REVOKE USAGE,UPDATE ON SEQUENCE event_heat_snapshots_id_seq FROM heat_worker");
    try { await expect(inspectRuntimeRole(worker, "worker")).rejects.toMatchObject({ code: "RUNTIME_SEQUENCE_MISSING" }); }
    finally { await owner.query("GRANT USAGE ON SEQUENCE event_heat_snapshots_id_seq TO heat_worker"); }
    await expect(inspectRuntimeRole(worker, "worker")).resolves.toBeUndefined();
  });

  it("rejects mixed schemas before changing either the foreign table or the history", async () => {
    await owner.query("CREATE TABLE foreign_app_fixture(value text)");
    await owner.query("INSERT INTO foreign_app_fixture VALUES('preserve')");
    try {
      await expect(runMigrations(migrator, "up", { role: "heat_migrator" })).rejects.toMatchObject({ code: "DATABASE_TARGET_MIXED" });
      expect((await owner.query("SELECT value FROM foreign_app_fixture")).rows).toEqual([{ value: "preserve" }]);
      expect(Number((await owner.query("SELECT count(*) FROM schema_migrations")).rows[0].count)).toBe(manifest.files.length);
    } finally { await owner.query("DROP TABLE foreign_app_fixture"); }
  });

  it("rejects tables outside the applied prefix and missing declared relations", async () => {
    const client = await owner.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM schema_migrations WHERE name<>$1", [manifest.files[0]]);
      await expect(inspectDatabaseTarget(client, manifest)).rejects.toMatchObject({ code: "DATABASE_TARGET_MIXED" });
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("DROP TABLE heat_identity_nonces");
      await expect(inspectDatabaseTarget(client, manifest)).rejects.toMatchObject({ code: "DATABASE_SHAPE_MISMATCH" });
    } finally { await client.query("ROLLBACK"); client.release(); }
  });

  it("rejects a malformed ledger and an unknown future migration", async () => {
    const client = await owner.connect();
    try {
      await client.query("BEGIN");
      await client.query("ALTER TABLE schema_migrations DROP CONSTRAINT schema_migrations_pkey");
      await expect(inspectDatabaseTarget(client, manifest)).rejects.toMatchObject({ code: "DATABASE_HISTORY_UNRECOGNIZED" });
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("INSERT INTO schema_migrations(name) VALUES('9999_unknown.sql')");
      await expect(inspectDatabaseTarget(client, manifest)).rejects.toMatchObject({ code: "DATABASE_HISTORY_MISMATCH" });
    } finally { await client.query("ROLLBACK"); client.release(); }
  });

  it("serializes migrations and releases its lock after a rejected target", async () => {
    const holder = await owner.connect();
    await holder.query("SELECT pg_advisory_lock($1,$2)", [0x48454154, 1]);
    try { await expect(runMigrations(migrator, "up", { role: "heat_migrator" })).rejects.toMatchObject({ code: "MIGRATION_BUSY" }); }
    finally { await holder.query("SELECT pg_advisory_unlock($1,$2)", [0x48454154, 1]); holder.release(); }
    expect(await runMigrations(migrator, "up", { role: "heat_migrator" })).toEqual([]);
  });

  it("rolls back and reapplies the newest permission change deterministically", async () => {
    expect(await runMigrations(migrator, "down", { role: "heat_migrator" })).toEqual([manifest.files.at(-1)]);
    try { await expect(inspectRuntimeRole(api, "api")).rejects.toMatchObject({ code: "RUNTIME_HISTORY_MUTABLE" }); }
    finally { expect(await runMigrations(migrator, "up", { role: "heat_migrator" })).toEqual([manifest.files.at(-1)]); }
    await expect(inspectRuntimeRole(api, "api")).resolves.toBeUndefined();
  });
});
