/** Versioned, serialized migrations for a dedicated HEAT database. */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { DatabaseTargetError, declaredRelations, inspectDatabaseTarget, type MigrationManifest } from "./targetGuard.js";

const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations");
const MIGRATION_LOCK = [0x48454154, 1] as const;

export async function loadMigrationManifest(): Promise<MigrationManifest> {
  const files = (await readdir(MIGRATIONS_DIR)).filter(file => /^\d{4}_[a-z0-9_]+\.sql$/.test(file)).sort();
  const declarations = await Promise.all(files.map(async file => declaredRelations(splitRollback(await readFile(join(MIGRATIONS_DIR, file), "utf8")).up)));
  return { files, relations: [...new Map(declarations.flat().map(relation => [relation.name, relation])).values()], byMigration: Object.fromEntries(files.map((file, index) => [file, declarations[index]!])) };
}

export async function runMigrations(
  pool: pg.Pool,
  direction: "up" | "down" = "up",
  options: { role?: "heat_migrator" } = {},
): Promise<string[]> {
  if (!["up", "down"].includes(direction)) throw new DatabaseTargetError("MIGRATION_DIRECTION", "Choose an explicit up or down migration.");
  if (options.role !== undefined && options.role !== "heat_migrator") throw new DatabaseTargetError("MIGRATION_ROLE", "The production migration role must be heat_migrator.");
  const manifest = await loadMigrationManifest();
  const client = await pool.connect();
  let locked = false, changedRole = false, discard = false;
  try {
    if (options.role) {
      try {
        const login = await client.query<{ elevated: boolean }>("SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb AS elevated FROM pg_catalog.pg_roles WHERE rolname=session_user");
        if (login.rows[0]?.elevated !== false) throw new Error("Use a separate ordinary migrator login");
        await client.query("SET ROLE heat_migrator");
        changedRole = true;
        const identity = await client.query<{ elevated: boolean }>("SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb AS elevated FROM pg_catalog.pg_roles WHERE rolname=current_user");
        if (identity.rows[0]?.elevated !== false) throw new Error("Incompatible migration group");
      } catch {
        throw new DatabaseTargetError("MIGRATION_ROLE", "Provision the non-privileged heat_migrator group and a separate login allowed to SET ROLE to it before running production migrations.");
      }
    }
    const lock = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock($1,$2) AS acquired", [...MIGRATION_LOCK]);
    locked = lock.rows[0]?.acquired === true;
    if (!locked) throw new DatabaseTargetError("MIGRATION_BUSY", "Another HEAT migration is running. Retry after it completes.");
    const target = await inspectDatabaseTarget(client, manifest);
    // Target validation precedes all DDL, including creation of the ledger.
    if (!target.initialized && !target.applied.length) {
      await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    }
    if (direction === "up") {
      const appliedNow: string[] = [];
      for (const file of target.pending) {
        const { up } = splitRollback(await readFile(join(MIGRATIONS_DIR, file), "utf8"));
        await client.query("BEGIN");
        try {
          await client.query(up);
          await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
          await client.query("COMMIT");
          appliedNow.push(file);
        } catch {
          try { await client.query("ROLLBACK"); } catch { discard = true; }
          throw new DatabaseTargetError("MIGRATION_FAILED", `Migration ${file} failed and was rolled back. Review the database diagnostics before retrying.`);
        }
      }
      return appliedNow;
    }

    // History must be a complete prefix, so the final name is unambiguous even
    // when several migrations have identical transaction timestamps.
    const last = target.applied.at(-1);
    if (!last) return [];
    const { rollback } = splitRollback(await readFile(join(MIGRATIONS_DIR, last), "utf8"));
    if (!rollback?.trim()) throw new DatabaseTargetError("ROLLBACK_UNAVAILABLE", `Migration ${last} requires a reviewed forward repair; no automatic rollback is defined.`);
    await client.query("BEGIN");
    try {
      await client.query(rollback);
      await client.query("DELETE FROM public.schema_migrations WHERE name = $1", [last]);
      await client.query("COMMIT");
      return [last];
    } catch {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
      throw new DatabaseTargetError("ROLLBACK_FAILED", `Rollback of ${last} failed and was rolled back. Review the database diagnostics before retrying.`);
    }
  } finally {
    // Destroy a connection if cleanup fails; never return a held advisory lock
    // or an elevated migration identity to a reusable pool.
    try {
      if (locked) await client.query("SELECT pg_advisory_unlock($1,$2)", [...MIGRATION_LOCK]);
      if (changedRole) await client.query("RESET ROLE");
    } catch { discard = true; }
    client.release(discard);
  }
}

/** Only the explicit down path executes the SQL after this exact sentinel. */
export function splitRollback(sql: string): { up: string; rollback: string | null } {
  const marker = "-- Rollback:";
  const idx = sql.indexOf(marker);
  if (idx === -1) return { up: sql, rollback: null };
  return { up: sql.slice(0, idx), rollback: sql.slice(idx + marker.length) };
}
