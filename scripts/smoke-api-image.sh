#!/usr/bin/env bash
# Exercise the final image against an isolated, disposable PostGIS fixture.
set -euo pipefail
image=${1:?Usage: scripts/smoke-api-image.sh IMAGE}
repo_root=$(cd "$(dirname "$0")/.." && pwd)
smoke_id="heat-package-smoke-$$-${RANDOM}"
smoke_network="$smoke_id-net"
smoke_db="$smoke_id-db"
smoke_runtime="$smoke_id-runtime"
cleanup() {
  result=$?
  if [ "$result" -ne 0 ]; then docker logs "$smoke_db" 2>/dev/null | tail -30 || true; fi
  docker rm -f "$smoke_runtime" "$smoke_db" >/dev/null 2>&1 || true
  docker network rm "$smoke_network" >/dev/null 2>&1 || true
  exit "$result"
}
trap cleanup EXIT
test "$(docker image inspect "$image" --format '{{json .Config.Cmd}}')" = '["node","--import","tsx","apps/api/src/server.ts"]'
test "$(docker image inspect "$image" --format '{{.Config.User}}')" = heat
docker network create --internal "$smoke_network" >/dev/null
docker run -d --name "$smoke_db" --network "$smoke_network" --network-alias db \
  -e POSTGRES_USER=heat -e POSTGRES_PASSWORD=heat -e POSTGRES_DB=heat \
  postgis/postgis:16-3.4 >/dev/null
database_ready=false
for attempt in $(seq 1 30); do
  if docker exec "$smoke_db" pg_isready -h 127.0.0.1 -U heat -d heat >/dev/null 2>&1; then database_ready=true; break; fi
  sleep 1
done
test "$database_ready" = true
# Privileged bootstrap is confined to this dedicated empty fixture. All schema
# migration DDL then runs as heat_migrator, matching the deployment path.
docker exec -i "$smoke_db" psql -U heat -d heat -v ON_ERROR_STOP=1 < "$repo_root/infra/bootstrap-heat.sql"
docker exec "$smoke_db" psql -U heat -d heat -v ON_ERROR_STOP=1 -c \
  "CREATE ROLE heat_package_migrator LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'packaging-fixture-only' IN ROLE heat_migrator;"
docker run --rm --network "$smoke_network" -e DATABASE_URL=postgres://heat_package_migrator:packaging-fixture-only@db:5432/heat \
  "$image" node --import tsx apps/api/src/db/migrateCli.ts up
# Passwords belong only to this throwaway fixture, never to a deployed role.
docker exec "$smoke_db" psql -U heat -d heat -v ON_ERROR_STOP=1 -c \
  "CREATE ROLE heat_package_api LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'packaging-fixture-only' IN ROLE heat_api; CREATE ROLE heat_package_worker LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'packaging-fixture-only' IN ROLE heat_worker;"
timeout 120s docker run --rm --name "$smoke_runtime" --network "$smoke_network" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --cap-drop ALL --security-opt no-new-privileges --no-healthcheck \
  -v "$repo_root/scripts/check-api-package.mjs:/checks/check-api-package.mjs:ro" \
  -e HEAT_PACKAGING_SMOKE=1 \
  -e HEAT_SMOKE_API_DATABASE_URL=postgres://heat_package_api:packaging-fixture-only@db:5432/heat \
  -e HEAT_SMOKE_WORKER_DATABASE_URL=postgres://heat_package_worker:packaging-fixture-only@db:5432/heat \
  "$image" node /checks/check-api-package.mjs
