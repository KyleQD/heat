-- Runtime services may inspect the migration ledger but must never rewrite it.
-- Legacy0022 granted API DML to every then-existing public table, including it.
REVOKE ALL ON schema_migrations FROM PUBLIC,heat_api,heat_worker,heat_readonly,heat_identity_runtime;
GRANT SELECT ON schema_migrations TO heat_api,heat_worker,heat_readonly;
GRANT ALL ON schema_migrations TO heat_migrator;

-- Pre-activation rollback only: restores the legacy API ledger permissions.
-- Rollback: GRANT INSERT,UPDATE,DELETE ON schema_migrations TO heat_api;
