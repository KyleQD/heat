-- HEAT intelligence: authenticated workspace aggregates, never individual locations.
-- Provision workspaces/membership only through the trusted Flow/Tourify account
-- linking process using a migration/admin identity. Runtime users cannot self-join.
-- Runtime DATABASE_URL must use a non-owner, non-superuser identity inheriting
-- heat_api; no direct client access to that identity or its transaction settings.

CREATE TABLE heat_workspaces (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE heat_workspace_members (
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX idx_heat_workspace_members_user ON heat_workspace_members(user_id, workspace_id) WHERE revoked_at IS NULL;

-- Reviewed public city centers; private ingestion accepts IDs only.
CREATE TABLE heat_geographies (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'city' CHECK (kind = 'city'),
  country_code CHAR(2) NOT NULL,
  timezone TEXT NOT NULL,
  location geography(Point, 4326) NOT NULL
);
CREATE INDEX idx_heat_geographies_location ON heat_geographies USING GIST(location);
INSERT INTO heat_geographies(id, label, country_code, timezone, location) VALUES
  ('us-nv-las-vegas', 'Las Vegas', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-115.1398,36.1699),4326)::geography),
  ('us-ca-los-angeles', 'Los Angeles', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-118.2437,34.0522),4326)::geography),
  ('us-az-phoenix', 'Phoenix', 'US', 'America/Phoenix', ST_SetSRID(ST_MakePoint(-112.0740,33.4484),4326)::geography),
  ('us-ca-san-diego', 'San Diego', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-117.1611,32.7157),4326)::geography),
  ('us-co-denver', 'Denver', 'US', 'America/Denver', ST_SetSRID(ST_MakePoint(-104.9903,39.7392),4326)::geography),
  ('us-ca-san-francisco', 'San Francisco', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-122.4194,37.7749),4326)::geography),
  ('us-tx-austin', 'Austin', 'US', 'America/Chicago', ST_SetSRID(ST_MakePoint(-97.7431,30.2672),4326)::geography),
  ('us-or-portland', 'Portland', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-122.6784,45.5152),4326)::geography),
  ('us-wa-seattle', 'Seattle', 'US', 'America/Los_Angeles', ST_SetSRID(ST_MakePoint(-122.3321,47.6062),4326)::geography);

-- Immutable receipt ledger detects source-record reuse even after corrections.
-- Contains hashes/keys only; no raw user payload, token, email, or location.
CREATE TABLE heat_intelligence_receipts (
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_record_id TEXT NOT NULL CHECK (char_length(source_record_id) BETWEEN 1 AND 128),
  content_hash CHAR(64) NOT NULL,
  connector_id TEXT NOT NULL CHECK (char_length(connector_id) BETWEEN 1 AND 64),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, source_id, source_record_id)
);

-- One CURRENT revision per natural metric/window. Corrections (including
-- refunds) replace its value; historical revisions never inflate live totals.
CREATE TABLE heat_intelligence_observations (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES heat_workspaces(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (source_id IN ('flow','tourify','eventbrite','youtube','apple-music','spotify-import','audius')),
  source_record_id TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('listeners','streams','views','tickets_sold','ticket_capacity','event_interest','verified_attendance','presence')),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('artist','event','venue','market')),
  subject_id TEXT NOT NULL CHECK (char_length(subject_id) BETWEEN 1 AND 128),
  geography_id TEXT NOT NULL REFERENCES heat_geographies(id),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  value DOUBLE PRECISION NOT NULL CHECK (value >= 0 AND value <= 1000000000 AND value = trunc(value)),
  sample_size INTEGER CHECK (sample_size IS NULL OR sample_size BETWEEN 0 AND 1000000000),
  evidence TEXT NOT NULL CHECK (evidence IN ('observed','reported','estimated')),
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT heat_observation_window CHECK (period_start < period_end AND period_end - period_start <= interval '31 days' AND period_end <= observed_at AND observed_at <= ingested_at),
  CONSTRAINT heat_observation_private_sample CHECK (metric NOT IN ('listeners','presence') OR sample_size IS NOT NULL),
  CONSTRAINT heat_presence_fixed_bucket CHECK (metric <> 'presence' OR (period_end - period_start = interval '1 hour' AND extract(epoch FROM period_start) % 3600 = 0)),
  CONSTRAINT heat_observation_receipt FOREIGN KEY (workspace_id, source_id, source_record_id) REFERENCES heat_intelligence_receipts(workspace_id, source_id, source_record_id),
  UNIQUE (workspace_id, source_id, metric, subject_type, subject_id, geography_id, period_start, period_end)
);
CREATE INDEX idx_heat_observations_workspace_period ON heat_intelligence_observations(workspace_id, period_end DESC);
CREATE INDEX idx_heat_observations_subject_period ON heat_intelligence_observations(workspace_id, subject_type, subject_id, period_end DESC);
CREATE INDEX idx_heat_observations_metric_snapshot ON heat_intelligence_observations(workspace_id, metric, subject_type, subject_id, source_id, geography_id, period_end DESC, observed_at DESC);

-- Undo inherited broad default grants from migration 0022 for these tables.
REVOKE ALL ON heat_workspaces, heat_workspace_members, heat_intelligence_receipts, heat_intelligence_observations, heat_geographies FROM PUBLIC, heat_api, heat_worker, heat_readonly;
GRANT ALL ON heat_workspaces, heat_workspace_members, heat_intelligence_receipts, heat_intelligence_observations, heat_geographies TO heat_migrator;
GRANT SELECT ON heat_workspaces, heat_workspace_members, heat_geographies TO heat_api;
GRANT SELECT, INSERT ON heat_intelligence_receipts TO heat_api;
GRANT SELECT, INSERT, UPDATE ON heat_intelligence_observations TO heat_api;
GRANT SELECT ON heat_geographies TO heat_worker, heat_readonly;

ALTER TABLE heat_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE heat_workspaces FORCE ROW LEVEL SECURITY;
ALTER TABLE heat_workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE heat_workspace_members FORCE ROW LEVEL SECURITY;
ALTER TABLE heat_intelligence_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE heat_intelligence_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE heat_intelligence_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE heat_intelligence_observations FORCE ROW LEVEL SECURITY;

CREATE POLICY heat_workspaces_admin ON heat_workspaces TO heat_migrator USING (true) WITH CHECK (true);
CREATE POLICY heat_members_admin ON heat_workspace_members TO heat_migrator USING (true) WITH CHECK (true);
CREATE POLICY heat_receipts_admin ON heat_intelligence_receipts TO heat_migrator USING (true) WITH CHECK (true);
CREATE POLICY heat_observations_admin ON heat_intelligence_observations TO heat_migrator USING (true) WITH CHECK (true);

CREATE POLICY heat_member_self_read ON heat_workspace_members FOR SELECT TO heat_api
  USING (user_id = nullif(current_setting('heat.user_id', true), '')::uuid AND revoked_at IS NULL);
CREATE POLICY heat_workspace_read ON heat_workspaces FOR SELECT TO heat_api
  USING (id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND
    (current_setting('heat.ingest', true) = 'true' OR EXISTS (
      SELECT 1 FROM heat_workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = heat_workspaces.id AND m.user_id = nullif(current_setting('heat.user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND u.status = 'active')));

CREATE POLICY heat_receipt_connector ON heat_intelligence_receipts TO heat_api
  USING (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND current_setting('heat.ingest', true) = 'true')
  WITH CHECK (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND current_setting('heat.ingest', true) = 'true');
CREATE POLICY heat_observation_member_read ON heat_intelligence_observations FOR SELECT TO heat_api
  USING (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND
    (current_setting('heat.ingest', true) = 'true' OR EXISTS (
      SELECT 1 FROM heat_workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = heat_intelligence_observations.workspace_id
        AND m.user_id = nullif(current_setting('heat.user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND u.status = 'active')));
CREATE POLICY heat_observation_connector_insert ON heat_intelligence_observations FOR INSERT TO heat_api
  WITH CHECK (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND current_setting('heat.ingest', true) = 'true');
CREATE POLICY heat_observation_connector_update ON heat_intelligence_observations FOR UPDATE TO heat_api
  USING (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND current_setting('heat.ingest', true) = 'true')
  WITH CHECK (workspace_id = nullif(current_setting('heat.workspace_id', true), '')::uuid AND current_setting('heat.ingest', true) = 'true');

-- Rollback: DROP POLICY heat_workspace_read ON heat_workspaces; DROP TABLE heat_intelligence_observations; DROP TABLE heat_intelligence_receipts; DROP TABLE heat_workspace_members; DROP TABLE heat_workspaces; DROP TABLE heat_geographies;
