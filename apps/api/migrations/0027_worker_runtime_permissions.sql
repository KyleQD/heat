-- The dedicated worker records score snapshots and removes expired sessions.
-- It receives neither API/identity roles nor private analytics privileges.
GRANT INSERT ON event_heat_snapshots TO heat_worker;
GRANT DELETE ON sessions TO heat_worker;

-- Rollback: REVOKE INSERT ON event_heat_snapshots FROM heat_worker; REVOKE DELETE ON sessions FROM heat_worker;
