import pg from "pg";
import { runMigrations } from "./migrate.js";
import { DatabaseTargetError } from "./targetGuard.js";
import { loadEnv } from "../env.js";

let pool: pg.Pool | undefined;
try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] !== undefined && !["up", "down"].includes(args[0]))) throw new DatabaseTargetError("MIGRATION_ARGUMENTS", "Usage: migrateCli.ts [up|down]");
  const direction = (args[0] ?? "up") as "up" | "down";
  const env = loadEnv();
  pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 60000, idle_in_transaction_session_timeout: 65000 });
  const applied = await runMigrations(pool, direction, env.NODE_ENV === "production" ? { role: "heat_migrator" } : {});
  console.log(JSON.stringify({ status: "complete", direction, migrations: applied }));
} catch (error) {
  const known = error instanceof DatabaseTargetError;
  console.error(JSON.stringify({ status: "blocked", code: known ? error.code : "DATABASE_MIGRATION_FAILED", message: known ? error.message : "Could not migrate the configured HEAT database. Check connectivity and the migration login; connection values are not logged." }));
  process.exitCode = 1;
} finally { await pool?.end(); }
