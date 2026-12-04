-- Event evidence is independent of derived scores. Unknown times stay unknown.
ALTER TABLE events ALTER COLUMN starts_at DROP NOT NULL;
ALTER TABLE events ADD COLUMN starts_local_date DATE;
ALTER TABLE events ADD COLUMN source_attendance_prior INTEGER CHECK (source_attendance_prior >= 0);
ALTER TABLE events ADD COLUMN source_observed_at TIMESTAMPTZ;
ALTER TABLE events ADD COLUMN heat_calculated_at TIMESTAMPTZ;
ALTER TABLE events ADD COLUMN heat_model_version TEXT;
ALTER TABLE events ADD COLUMN logistics_override BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE events SET starts_local_date = (starts_at AT TIME ZONE timezone)::date WHERE starts_at IS NOT NULL;
ALTER TABLE events ADD CONSTRAINT event_exact_time_known CHECK (starts_at_precision <> 'exact' OR starts_at IS NOT NULL);
CREATE INDEX idx_events_local_date ON events(starts_local_date) WHERE starts_at IS NULL;
-- Retire estimates from the feedback-prone model. Recompute from source inputs
-- through the normal recalculation job; never migrate derived highs into priors.
UPDATE events SET heat_score=NULL, heat_confidence=NULL, attendance_low=NULL, attendance_high=NULL, attendance_estimate_type='unknown';

CREATE TABLE event_logistics_reviews (
  id UUID PRIMARY KEY,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  proposed JSONB NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX idx_event_logistics_pending ON event_logistics_reviews(event_id,provider,external_event_id) WHERE status='pending';
REVOKE ALL ON event_logistics_reviews FROM PUBLIC,heat_readonly;
GRANT SELECT,INSERT,UPDATE ON event_logistics_reviews TO heat_api,heat_worker;
GRANT ALL ON event_logistics_reviews TO heat_migrator;
-- Rollback: DROP TABLE event_logistics_reviews; DROP INDEX idx_events_local_date; ALTER TABLE events DROP CONSTRAINT event_exact_time_known; ALTER TABLE events DROP COLUMN logistics_override, DROP COLUMN heat_model_version, DROP COLUMN heat_calculated_at, DROP COLUMN source_observed_at, DROP COLUMN source_attendance_prior, DROP COLUMN starts_local_date;
