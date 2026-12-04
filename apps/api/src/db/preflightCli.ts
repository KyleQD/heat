import pg from "pg";
import { loadEnv } from "../env.js";
import { loadMigrationManifest } from "./migrate.js";
import { DatabaseTargetError, inspectDatabaseTarget, inspectRuntimeRole } from "./targetGuard.js";

const args = process.argv.slice(2);
const valid = args.every(arg => ["--require-current", "--role=api", "--role=worker"].includes(arg));
const roles = args.filter(arg => arg.startsWith("--role="));
let pool: pg.Pool | undefined;
try {
  if (!valid || roles.length > 1 || new Set(args).size !== args.length) throw new DatabaseTargetError("PREFLIGHT_ARGUMENTS", "Usage: preflightCli.ts [--role=api|--role=worker] [--require-current]");
  const env = loadEnv();
  pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 5000, idle_in_transaction_session_timeout: 10000 });
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN READ ONLY");
    const manifest = await loadMigrationManifest();
    const target = await inspectDatabaseTarget(client, manifest);
    if ((args.includes("--require-current") || roles.length) && target.pending.length) throw new DatabaseTargetError("DATABASE_MIGRATIONS_PENDING", `${target.pending.length} reviewed HEAT migrations are pending.`);
    const role = roles[0]?.slice("--role=".length) as "api" | "worker" | undefined;
    if (role) await inspectRuntimeRole(client, role);
    console.log(JSON.stringify({ status: "compatible", readOnly: true, initialized: target.initialized, appliedMigrations: target.applied.length, pendingMigrations: target.pending, runtimeRole: role ?? "not_checked", liveSourceActivation: "separate_verification_required" }));
  } finally {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    client.release(discard);
  }
} catch (error) {
  const known = error instanceof DatabaseTargetError;
  console.error(JSON.stringify({ status: "blocked", code: known ? error.code : "DATABASE_PREFLIGHT_FAILED", message: known ? error.message : "Could not verify the configured HEAT database. Check connectivity and the restricted login; connection values are not logged." }));
  process.exitCode = 1;
} finally { await pool?.end(); }
