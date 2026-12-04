-- One-time privileged bootstrap for a NEW, DEDICATED HEAT database.
-- This script creates no logins, passwords, account grants or source credentials.
-- Stop on an occupied application schema. Never use a Flow/Tourify database here.
BEGIN;
DO $$ BEGIN
  IF current_schema() <> 'public' OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid='pg_catalog.pg_class'::regclass AND d.objid=c.oid
          AND d.refclassid='pg_catalog.pg_extension'::regclass AND d.deptype='e')
  ) THEN RAISE EXCEPTION 'Bootstrap requires an empty dedicated HEAT public schema'; END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
DO $$ DECLARE role_name TEXT; BEGIN
  FOREACH role_name IN ARRAY ARRAY['heat_migrator','heat_api','heat_worker','heat_readonly','heat_identity_runtime'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', role_name);
    ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls)) THEN
      RAISE EXCEPTION 'Existing HEAT group role has incompatible privileges';
    END IF;
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- Group-role ownership makes later migrations independent of a rotating login.
GRANT USAGE,CREATE ON SCHEMA public TO heat_migrator WITH GRANT OPTION;
GRANT USAGE ON SCHEMA public TO heat_api,heat_worker,heat_readonly,heat_identity_runtime;
COMMIT;
