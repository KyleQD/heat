import type { Queryable } from "./pool.js";

export class DatabaseTargetError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "DatabaseTargetError";
  }
}

export interface MigrationRelation { name: string; kind: "r" | "v" | "m" }
export interface MigrationManifest {
  files: string[];
  relations: MigrationRelation[];
  byMigration: Record<string, MigrationRelation[]>;
}
export interface DatabaseTargetInspection {
  initialized: boolean;
  applied: string[];
  pending: string[];
}

/** Read the checked-in declarations, never infer ownership from a familiar name. */
export function declaredRelations(sql: string): MigrationRelation[] {
  const declarations = sql.replace(/--[^\n]*/g, "").matchAll(/\bCREATE\s+(?:UNLOGGED\s+)?(TABLE|MATERIALIZED\s+VIEW|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\b/gi);
  const found = new Map<string, MigrationRelation>();
  for (const match of declarations) {
    const name = match[2]!.toLowerCase();
    const declaration = match[1]!.toUpperCase();
    found.set(name, { name, kind: declaration === "TABLE" ? "r" : declaration === "VIEW" ? "v" : "m" });
  }
  return [...found.values()];
}

/** Metadata-only guard, called before the migration runner executes any DDL. */
export async function inspectDatabaseTarget(db: Queryable, manifest: MigrationManifest): Promise<DatabaseTargetInspection> {
  const schema = await db.query<{ schema: string }>("SELECT current_schema() AS schema");
  if (schema.rows[0]?.schema !== "public") {
    throw new DatabaseTargetError("DATABASE_SCHEMA_UNSUPPORTED", "HEAT requires its dedicated public schema; correct the connection search path.");
  }
  const result = await db.query<{ name: string; kind: string }>(`
    SELECT c.relname AS name,c.relkind AS kind FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid='pg_catalog.pg_class'::regclass AND d.objid=c.oid
          AND d.refclassid='pg_catalog.pg_extension'::regclass AND d.deptype='e'
      ) ORDER BY c.relname
  `);
  const relations = result.rows.map(row => row.name);
  const kinds = new Map(result.rows.map(row => [row.name, row.kind]));
  const hasLedger = relations.includes("schema_migrations");
  const applicationRelations = relations.filter(name => name !== "schema_migrations");
  if (!hasLedger) {
    if (applicationRelations.length) throw new DatabaseTargetError("DATABASE_TARGET_OCCUPIED", "This database already contains application relations without a HEAT migration history. Use an isolated HEAT public schema.");
    return { initialized: false, applied: [], pending: [...manifest.files] };
  }

  if (kinds.get("schema_migrations") !== "r") throw new DatabaseTargetError("DATABASE_HISTORY_UNRECOGNIZED", "The HEAT migration ledger must be a base table.");
  const ledgerColumns = await db.query<{ column_name: string; udt_name: string }>(`
    SELECT column_name,udt_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='schema_migrations'
  `);
  const ledger = new Map(ledgerColumns.rows.map(row => [row.column_name, row.udt_name]));
  if (ledger.get("name") !== "text" || ledger.get("applied_at") !== "timestamptz") {
    throw new DatabaseTargetError("DATABASE_HISTORY_UNRECOGNIZED", "The migration ledger is not the HEAT ledger. No changes were applied.");
  }
  const primaryKey = await db.query<{ valid: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_attribute a
      ON a.attrelid=c.conrelid AND a.attname='name'
      WHERE c.conrelid='public.schema_migrations'::regclass AND c.contype='p' AND c.conkey=ARRAY[a.attnum]
    ) AS valid
  `);
  if (primaryKey.rows[0]?.valid !== true) throw new DatabaseTargetError("DATABASE_HISTORY_UNRECOGNIZED", "The HEAT migration ledger requires its name primary key.");
  const history = await db.query<{ name: string }>("SELECT name FROM public.schema_migrations ORDER BY name");
  const applied = history.rows.map(row => row.name);
  if (applied.some((name, index) => name !== manifest.files[index])) {
    throw new DatabaseTargetError("DATABASE_HISTORY_MISMATCH", "The applied history is not a complete prefix of this HEAT revision. Review the source/database versions before migration.");
  }
  if (!applied.length && applicationRelations.length) {
    throw new DatabaseTargetError("DATABASE_TARGET_OCCUPIED", "An empty migration ledger cannot authorize existing application tables. Use an isolated HEAT public schema.");
  }
  const expected = new Map(applied.flatMap(file => manifest.byMigration[file] ?? []).map(relation => [relation.name, relation.kind]));
  if (applicationRelations.some(name => !expected.has(name))) {
    throw new DatabaseTargetError("DATABASE_TARGET_MIXED", "Relations outside the applied HEAT migration history were found. Do not apply HEAT migrations to a shared or partially restored public schema.");
  }
  if ([...expected].some(([name, kind]) => kinds.get(name) !== kind)) {
    throw new DatabaseTargetError("DATABASE_SHAPE_MISMATCH", "A relation required by the applied HEAT migrations is missing or has changed type. Resolve schema drift before continuing.");
  }

  const fingerprints: Array<[string, string, string, string]> = [
    ["0003_users_sessions.sql", "users", "auth_provider", "text"],
    ["0003_users_sessions.sql", "sessions", "token", "text"],
    ["0005_venues.sql", "venues", "location", "geography"],
    ["0007_events.sql", "events", "starts_at_precision", "text"],
    ["0007_events.sql", "events", "heat_score", "numeric"],
  ];
  const required = fingerprints.filter(([migration]) => applied.includes(migration));
  if (required.length) {
    const columns = await db.query<{ table_name: string; column_name: string; udt_name: string }>(`
      SELECT table_name,column_name,udt_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name=ANY($1::text[])
    `, [[...new Set(required.map(([, table]) => table))]]);
    const found = new Map(columns.rows.map(row => [`${row.table_name}.${row.column_name}`, row.udt_name]));
    if (required.some(([, table, column, type]) => found.get(`${table}.${column}`) !== type)) {
      throw new DatabaseTargetError("DATABASE_SHAPE_MISMATCH", "The schema does not match its recorded HEAT migrations. Resolve schema drift before continuing.");
    }
  }
  return { initialized: applied.length > 0, applied, pending: manifest.files.slice(applied.length) };
}

const PERMISSIONS = {
  api: [
    ["users", "SELECT,INSERT"], ["sessions", "SELECT,INSERT,UPDATE,DELETE"],
    ["events", "SELECT,INSERT,UPDATE"], ["event_categories", "SELECT"], ["venues", "SELECT,INSERT"],
    ["event_stars", "SELECT,INSERT,UPDATE"], ["event_interactions", "SELECT,INSERT"], ["event_heat_snapshots", "INSERT"],
    ["event_sources", "SELECT,INSERT,UPDATE"], ["venue_sources", "SELECT,INSERT"],
    ["native_event_submissions", "SELECT,INSERT"], ["event_reports", "INSERT"],
    ["event_route_requests", "SELECT,INSERT,UPDATE"], ["navigation_starts", "INSERT"],
    ["event_logistics_reviews", "SELECT,INSERT,UPDATE"], ["feature_flag_overrides", "SELECT,INSERT,UPDATE"],
    ["ingestion_runs", "SELECT,INSERT,UPDATE"], ["event_resolution_decisions", "INSERT"], ["job_runs", "SELECT"],
    ["heat_geographies", "SELECT"], ["heat_workspaces", "SELECT"], ["heat_workspace_members", "SELECT"],
    ["heat_intelligence_observations", "SELECT,INSERT,UPDATE"], ["heat_intelligence_receipts", "SELECT,INSERT"],
    ["heat_intelligence_tombstones", "SELECT,INSERT"], ["heat_source_connections", "SELECT,INSERT,UPDATE"],
    ["heat_source_sync_runs", "SELECT,INSERT,UPDATE"], ["heat_source_sync_requests", "SELECT,INSERT,UPDATE"],
  ],
  worker: [
    ["events", "SELECT,INSERT,UPDATE"], ["venues", "SELECT,INSERT,UPDATE"],
    ["event_heat_snapshots", "INSERT"], ["sessions", "SELECT,DELETE"],
    ["event_sources", "SELECT,INSERT,UPDATE"], ["venue_sources", "SELECT,INSERT,UPDATE"], ["event_resolution_decisions", "SELECT,INSERT,UPDATE"],
    ["event_categories", "SELECT"], ["event_logistics_reviews", "SELECT,INSERT,UPDATE"],
    ["job_runs", "SELECT,INSERT,UPDATE"], ["ingestion_runs", "SELECT,INSERT,UPDATE"],
    ["event_interactions", "SELECT"], ["event_stars", "SELECT"], ["feature_flag_overrides", "SELECT"],
  ],
} as const;

/** Proves actual runtime grants without issuing a business-data read or write. */
export async function inspectRuntimeRole(db: Queryable, role: "api" | "worker"): Promise<void> {
  const actual = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
    "SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_catalog.pg_roles WHERE rolname=current_user",
  );
  const flags = actual.rows[0];
  if (!flags || flags.rolsuper || flags.rolbypassrls || flags.rolcreaterole || flags.rolcreatedb) {
    throw new DatabaseTargetError("RUNTIME_ROLE_ELEVATED", "Use the dedicated runtime login without superuser, RLS bypass, role creation or database creation privileges.");
  }
  const membership = await db.query<{ rolname: string; member: boolean }>(`
    SELECT rolname,pg_has_role(current_user,oid,'MEMBER') AS member FROM pg_catalog.pg_roles
    WHERE rolname=ANY($1::text[])
  `, [["heat_api", "heat_worker", "heat_migrator", "heat_identity_runtime", "heat_readonly"]]);
  const roles = new Set(membership.rows.filter(row => row.member).map(row => row.rolname));
  if (!roles.has(`heat_${role}`) || [...roles].some(name => name !== `heat_${role}`)) {
    throw new DatabaseTargetError("RUNTIME_ROLE_MISMATCH", `The ${role} login must belong only to its HEAT runtime role, without migration or identity-broker membership.`);
  }
  const owners = await db.query<{ elevated: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND pg_has_role(current_user,c.relowner,'MEMBER')
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND pg_has_role(current_user,p.proowner,'MEMBER')
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='public' AND pg_has_role(current_user,nspowner,'MEMBER')
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_database WHERE datname=current_database() AND pg_has_role(current_user,datdba,'MEMBER')
    ) OR has_schema_privilege(current_user,'public','CREATE') OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE (rolname=ANY($1::text[]) OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb) AND pg_has_role(current_user,oid,'MEMBER')
    ) AS elevated
  `, [["pg_read_all_data", "pg_write_all_data", "pg_read_server_files", "pg_write_server_files", "pg_execute_server_program", "pg_signal_backend", "pg_checkpoint", "pg_maintain"]]);
  if (owners.rows[0]?.elevated !== false) throw new DatabaseTargetError("RUNTIME_ROLE_OWNER", "Runtime logins must not own or inherit ownership of HEAT objects, create schema objects, or inherit broad PostgreSQL data/server roles.");
  const history = await db.query<{ mutable: boolean }>("SELECT has_table_privilege(current_user,'public.schema_migrations','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS mutable");
  if (history.rows[0]?.mutable !== false) throw new DatabaseTargetError("RUNTIME_HISTORY_MUTABLE", "Runtime logins must have read-only access to the migration history. Apply the migration-history permission repair.");
  for (const table of role === "api" ? ["event_heat_snapshots", "event_interactions"] : ["event_heat_snapshots"]) {
    const sequence = await db.query<{ allowed: boolean | null }>("SELECT has_sequence_privilege(current_user,pg_get_serial_sequence($1,'id'),'USAGE,UPDATE') AS allowed", [`public.${table}`]);
    // nextval accepts either USAGE or UPDATE. Table INSERT alone is insufficient.
    if (sequence.rows[0]?.allowed !== true) throw new DatabaseTargetError("RUNTIME_SEQUENCE_MISSING", `The ${role} runtime cannot allocate an identifier for ${table}. Restore the reviewed sequence grant.`);
  }
  // has_table_privilege('SELECT,INSERT') means ANY, so test each grant separately.
  for (const [table, permissions] of PERMISSIONS[role]) {
    for (const permission of permissions.split(",")) {
      const grant = await db.query<{ allowed: boolean }>("SELECT has_table_privilege(current_user,$1,$2) AS allowed", [`public.${table}`, permission]);
      if (!grant.rows[0]?.allowed) throw new DatabaseTargetError("RUNTIME_GRANT_MISSING", `The ${role} runtime lacks ${permission} on ${table}. Apply the reviewed role migration; do not substitute an owner login.`);
    }
  }
}
