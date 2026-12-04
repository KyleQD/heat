-- Versioned metric meaning, inventory coverage, withdrawal and connector health.
ALTER TABLE heat_intelligence_observations ADD COLUMN metric_definition TEXT;
ALTER TABLE heat_intelligence_observations ADD COLUMN coverage_kind TEXT NOT NULL DEFAULT 'total' CHECK(coverage_kind IN ('total','allocation'));
ALTER TABLE heat_intelligence_observations ADD COLUMN coverage_id TEXT NOT NULL DEFAULT 'canonical';
ALTER TABLE heat_intelligence_observations ADD COLUMN authority_priority INTEGER NOT NULL DEFAULT 0 CHECK(authority_priority BETWEEN 0 AND 100);
ALTER TABLE heat_intelligence_observations ADD COLUMN source_synced_at TIMESTAMPTZ;
ALTER TABLE heat_intelligence_observations ADD COLUMN connector_id TEXT;
UPDATE heat_intelligence_observations o SET connector_id=r.connector_id FROM heat_intelligence_receipts r WHERE r.workspace_id=o.workspace_id AND r.source_id=o.source_id AND r.source_record_id=o.source_record_id;
ALTER TABLE heat_intelligence_observations ADD COLUMN withdrawn_at TIMESTAMPTZ;
DO $$ DECLARE c RECORD; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='heat_intelligence_observations'::regclass AND contype='u' LOOP
    EXECUTE format('ALTER TABLE heat_intelligence_observations DROP CONSTRAINT %I',c.conname);
  END LOOP;
END $$;
ALTER TABLE heat_intelligence_observations ADD CONSTRAINT heat_observation_current_key UNIQUE(workspace_id,source_id,metric,subject_type,subject_id,geography_id,period_start,period_end,coverage_kind,coverage_id);

CREATE TABLE heat_intelligence_tombstones (
 workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
 source_id TEXT NOT NULL, metric TEXT NOT NULL, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL,
 geography_id TEXT NOT NULL REFERENCES heat_geographies(id), period_start TIMESTAMPTZ NOT NULL, period_end TIMESTAMPTZ NOT NULL,
 coverage_kind TEXT NOT NULL, coverage_id TEXT NOT NULL, source_record_id TEXT NOT NULL,
 withdrawn_at TIMESTAMPTZ NOT NULL, reason TEXT NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 240),
 PRIMARY KEY(workspace_id,source_id,metric,subject_type,subject_id,geography_id,period_start,period_end,coverage_kind,coverage_id),
 FOREIGN KEY(workspace_id,source_id,source_record_id) REFERENCES heat_intelligence_receipts(workspace_id,source_id,source_record_id)
);

ALTER TABLE heat_geographies DROP CONSTRAINT heat_geographies_kind_check;
ALTER TABLE heat_geographies ADD CONSTRAINT heat_geographies_kind_check CHECK(kind IN ('city','metro'));
ALTER TABLE heat_geographies ADD COLUMN version TEXT NOT NULL DEFAULT 'heat-geographies-v1';
ALTER TABLE heat_geographies ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE heat_geographies ADD COLUMN bounds JSONB;
CREATE TABLE heat_geography_aliases (
 provider TEXT NOT NULL, provider_place_id TEXT NOT NULL,
 geography_id TEXT NOT NULL REFERENCES heat_geographies(id), reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(provider,provider_place_id)
);

CREATE TABLE heat_source_connections (
 workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
 connector_id TEXT NOT NULL, source_id TEXT NOT NULL, subject_type TEXT NOT NULL, subject_ids TEXT[] NOT NULL,
 status TEXT NOT NULL DEFAULT 'configured' CHECK(status IN ('configured','connected','syncing','partial','authorization_expired','error','revoked')),
 last_attempt_at TIMESTAMPTZ, last_successful_sync_at TIMESTAMPTZ, watermark_at TIMESTAMPTZ,
 coverage_status TEXT NOT NULL DEFAULT 'unknown' CHECK(coverage_status IN ('unknown','complete','partial')),
 received INTEGER NOT NULL DEFAULT 0 CHECK(received>=0), accepted INTEGER NOT NULL DEFAULT 0 CHECK(accepted>=0), unresolved INTEGER NOT NULL DEFAULT 0 CHECK(unresolved>=0),
 error_code TEXT, revoked_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,connector_id)
);
CREATE TABLE heat_source_sync_runs (
 workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
 connector_id TEXT NOT NULL, run_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('syncing','connected','partial','authorization_expired','error')),
 started_at TIMESTAMPTZ NOT NULL, finished_at TIMESTAMPTZ, watermark_at TIMESTAMPTZ,
 received INTEGER NOT NULL DEFAULT 0 CHECK(received>=0), accepted INTEGER NOT NULL DEFAULT 0 CHECK(accepted>=0), unresolved INTEGER NOT NULL DEFAULT 0 CHECK(unresolved>=0),
 error_code TEXT, PRIMARY KEY(workspace_id,connector_id,run_id),
 FOREIGN KEY(workspace_id,connector_id) REFERENCES heat_source_connections(workspace_id,connector_id) ON DELETE CASCADE,
 CHECK(finished_at IS NULL OR finished_at>=started_at)
);
CREATE TABLE heat_source_sync_requests (
 id UUID PRIMARY KEY, workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE, connector_id TEXT NOT NULL,
 requested_at TIMESTAMPTZ NOT NULL DEFAULT now(), requested_by UUID NOT NULL REFERENCES users(id),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','acknowledged','canceled')),
 FOREIGN KEY(workspace_id,connector_id) REFERENCES heat_source_connections(workspace_id,connector_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_heat_sync_request_pending ON heat_source_sync_requests(workspace_id,connector_id) WHERE status='pending';

REVOKE ALL ON heat_intelligence_tombstones,heat_source_connections,heat_source_sync_runs,heat_source_sync_requests,heat_geography_aliases FROM PUBLIC,heat_api,heat_worker,heat_readonly;
GRANT ALL ON heat_intelligence_tombstones,heat_source_connections,heat_source_sync_runs,heat_source_sync_requests,heat_geography_aliases TO heat_migrator;
GRANT SELECT,INSERT,UPDATE ON heat_intelligence_tombstones,heat_source_connections,heat_source_sync_runs,heat_source_sync_requests TO heat_api;
GRANT SELECT ON heat_geography_aliases TO heat_api,heat_worker,heat_readonly;
-- Same tenant/active-user boundary as observations. Mutation rules stay in the
-- API; its role is a trusted server identity, never exposed directly to clients.
DO $$ DECLARE tab TEXT; BEGIN
 FOREACH tab IN ARRAY ARRAY['heat_intelligence_tombstones','heat_source_connections','heat_source_sync_runs','heat_source_sync_requests'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY %I ON %I TO heat_migrator USING(true) WITH CHECK(true)',tab||'_admin',tab);
  EXECUTE format('CREATE POLICY %I ON %I TO heat_api USING(workspace_id=nullif(current_setting(''heat.workspace_id'',true),'''')::uuid AND (current_setting(''heat.ingest'',true)=''true'' OR EXISTS(SELECT 1 FROM heat_workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=%I.workspace_id AND m.user_id=nullif(current_setting(''heat.user_id'',true),'''')::uuid AND m.revoked_at IS NULL AND u.status=''active''))) WITH CHECK(workspace_id=nullif(current_setting(''heat.workspace_id'',true),'''')::uuid AND (current_setting(''heat.ingest'',true)=''true'' OR EXISTS(SELECT 1 FROM heat_workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=%I.workspace_id AND m.user_id=nullif(current_setting(''heat.user_id'',true),'''')::uuid AND m.revoked_at IS NULL AND m.role IN (''owner'',''editor'') AND u.status=''active'')))',tab||'_tenant',tab,tab,tab);
 END LOOP;
END $$;
-- Rollback boundary: this is an additive schema with new data semantics.
-- After intake uses definitions, allocations or withdrawals, reverting to an
-- older engine could revive retired contributions or double-count inventory.
-- Freeze intake and prefer a forward repair. Restoring an older release after
-- activation requires a matched database backup and application checkpoint.
-- A pre-activation teardown must first verify that no new-semantics rows exist,
-- restore the prior natural unique key, and remove these columns/tables in
-- dependency order. Never drop tombstones while their receipts remain replayable.
