#!/usr/bin/env bash
# Single-host HEAT handoff with a short restart window, not zero-downtime routing.
# Migrations are a separate prior gate. This script never changes database schema.
# Usage: sudo /opt/heat/bin/rolling-deploy ghcr.io/kyleqd/heat-api@sha256:DIGEST GIT_SHA
set -euo pipefail
image=${1:?Supply the immutable image digest.}
revision=${2:?Supply the expected full Git commit.}
[[ "$image" =~ ^ghcr\.io/kyleqd/heat-api@sha256:[a-f0-9]{64}$ ]] || { echo "Expected a digest-pinned HEAT image." >&2; exit 2; }
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || { echo "Expected a full Git commit." >&2; exit 2; }
test "$EUID" -eq 0 || { echo "Run with sudo on the provisioned HEAT host." >&2; exit 2; }
for command in docker flock timeout stat install; do command -v "$command" >/dev/null || { echo "Missing host command: $command" >&2; exit 2; }; done
docker_bin=$(command -v docker)
# Explicit longer waits below cover pull, preflight and graceful stop. Routine
# daemon operations also have a deadline if the Docker socket becomes unhealthy.
docker() { timeout 20s "$docker_bin" "$@"; }
for directory in /opt/heat /opt/heat/env; do
  test -d "$directory" && test ! -L "$directory" && test "$(stat -c %u "$directory")" = 0 || { echo "Provision root-owned HEAT directories first." >&2; exit 2; }
  permissions=$(stat -c %a "$directory")
  (( (8#$permissions & 0022) == 0 )) || { echo "HEAT directories must not be writable by other users." >&2; exit 2; }
done
test "$(stat -c %a /opt/heat/env)" = 700 || { echo "Protect /opt/heat/env with mode0700." >&2; exit 2; }
if [ -e /opt/heat/state ]; then
  test -d /opt/heat/state && test ! -L /opt/heat/state && test "$(stat -c %u /opt/heat/state)" = 0 && test "$(stat -c %a /opt/heat/state)" = 700 || { echo "Refusing an unprotected deployment state directory." >&2; exit 2; }
fi
install -d -m 0700 /opt/heat/state
exec 9>/opt/heat/state/deploy.lock
flock -w 5 9 || { echo "Another HEAT deployment is active." >&2; exit 1; }
api_env=/opt/heat/env/api.env
worker_env=/opt/heat/env/worker.env
for file in "$api_env" "$worker_env"; do
  test -f "$file" && test ! -L "$file" || { echo "Missing regular protected env file: $file" >&2; exit 2; }
  test "$(stat -c %u "$file")" = 0 || { echo "Environment files must be owned by root." >&2; exit 2; }
  case "$(stat -c %a "$file")" in 400|600) ;; *) echo "Environment files must have mode0400 or0600." >&2; exit 2 ;; esac
done

exists() { docker container inspect "$1" >/dev/null 2>&1; }
owned() {
  test "$(docker container inspect "$1" --format '{{index .Config.Labels "io.heat.managed"}}')" = single-host-v1 &&
    test "$(docker container inspect "$1" --format '{{index .Config.Labels "io.heat.service"}}')" = "$2"
}
verify_name() {
  if exists "$1" && ! owned "$1" "$2"; then echo "Refusing foreign container name: $1" >&2; return 1; fi
}
remove_owned() { if exists "$1"; then verify_name "$1" "$2" && docker rm -f "$1" >/dev/null; fi; }
for name in heat-api heat-api-candidate heat-api-previous heat-api-preflight; do verify_name "$name" api; done
for name in heat-worker heat-worker-previous heat-worker-preflight; do verify_name "$name" worker; done
if { exists heat-api-previous && ! exists heat-api; } || { exists heat-worker-previous && ! exists heat-worker; }; then
  echo "A previous service is retained without its current name. Recover that interrupted deployment before replacing it." >&2
  exit 1
fi

api_stopped=false; api_moved=false; worker_stopped=false; worker_moved=false
api_replacement=false; worker_replacement=false; complete=false
finish() {
  result=$?
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  rollback_failed=false
  if [ "$complete" != true ]; then
    echo "Deployment did not complete; restoring the previous owned services." >&2
    # A signal can arrive after Docker renamed the old service but before the
    # shell recorded that result. Reconcile the owned names before restoring.
    if [ "$api_stopped" = true ] && [ "$api_moved" = false ] && ! exists heat-api && exists heat-api-previous && owned heat-api-previous api; then api_moved=true; fi
    if [ "$worker_stopped" = true ] && [ "$worker_moved" = false ] && ! exists heat-worker && exists heat-worker-previous && owned heat-worker-previous worker; then worker_moved=true; fi
    if [ "$worker_replacement" = true ]; then remove_owned heat-worker worker || rollback_failed=true; fi
    if [ "$api_replacement" = true ]; then remove_owned heat-api api || rollback_failed=true; fi
    if [ "$api_moved" = true ]; then docker rename heat-api-previous heat-api || rollback_failed=true; fi
    if [ "$api_stopped" = true ]; then
      if owned heat-api api; then docker start heat-api >/dev/null || rollback_failed=true; else rollback_failed=true; fi
    fi
    if [ "$worker_moved" = true ]; then docker rename heat-worker-previous heat-worker || rollback_failed=true; fi
    if [ "$worker_stopped" = true ]; then
      if owned heat-worker worker; then docker start heat-worker >/dev/null || rollback_failed=true; else rollback_failed=true; fi
    fi
    if [ "$rollback_failed" = true ]; then echo "Automatic service restoration was incomplete. Inspect the retained owned containers before retrying." >&2; fi
    result=1
  fi
  remove_owned heat-api-candidate api || result=1
  remove_owned heat-api-preflight api || result=1
  remove_owned heat-worker-preflight worker || result=1
  exit "$result"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

timeout 180s docker pull "$image" >/dev/null
test "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$revision" || { echo "Image revision does not match the reviewed commit." >&2; exit 1; }
test "$(docker image inspect "$image" --format '{{.Config.User}}')" = heat || { echo "Image must run as the non-root heat user." >&2; exit 1; }
if docker network inspect heat-runtime >/dev/null 2>&1; then
  test "$(docker network inspect heat-runtime --format '{{index .Labels "io.heat.managed"}}')" = single-host-v1 || { echo "Refusing foreign heat-runtime network." >&2; exit 1; }
else docker network create --label io.heat.managed=single-host-v1 heat-runtime >/dev/null; fi

common=(--network heat-runtime --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m
  --cap-drop ALL --security-opt no-new-privileges --label io.heat.managed=single-host-v1
  --label "org.opencontainers.image.revision=$revision")
for service in api worker; do
  remove_owned "heat-$service-preflight" "$service"
  timeout 60s docker run --rm --name "heat-$service-preflight" "${common[@]}" --label "io.heat.service=$service" \
    --no-healthcheck --env-file "/opt/heat/env/$service.env" -e NODE_ENV=production \
    "$image" node --import tsx apps/api/src/db/preflightCli.ts "--role=$service" --require-current
done
ready() {
  local deadline=$((SECONDS + 60))
  local expected_revision=${2:-$revision}
  while ((SECONDS < deadline)); do
    if timeout 5s docker exec "$1" node -e '
      const expected=process.argv[1];
      fetch("http://127.0.0.1:8787/v1/ready", {signal:AbortSignal.timeout(3000)})
        .then(async r=>{const b=await r.json();if(!r.ok||b.status!=="ready"||b.database!=="ok"||b.version!==expected)process.exit(1)})
        .catch(()=>process.exit(1));' "$expected_revision" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "API readiness failed within sixty seconds. Inspect local container logs." >&2
  return 1
}
# A SIGKILL cannot run rollback traps. Never delete the last known-good backup
# on a retry unless the current pair matches the atomically committed state.
if exists heat-api || exists heat-worker || [ -e /opt/heat/state/current.json ]; then
  exists heat-api && exists heat-worker || { echo "Current service pair is incomplete; recover the interrupted deployment first." >&2; exit 1; }
  test -f /opt/heat/state/current.json && test ! -L /opt/heat/state/current.json && test "$(stat -c %u /opt/heat/state/current.json)" = 0 || { echo "No trusted committed deployment state; recover before replacing services." >&2; exit 1; }
  current_api_image=$(docker container inspect heat-api --format '{{.Config.Image}}')
  current_api_revision=$(docker container inspect heat-api --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
  current_worker_image=$(docker container inspect heat-worker --format '{{.Config.Image}}')
  current_worker_revision=$(docker container inspect heat-worker --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --no-healthcheck \
    "$image" node -e '
      const fs=require("node:fs");
      try { const state=JSON.parse(fs.readFileSync(0,"utf8")); const [ai,ar,wi,wr]=process.argv.slice(1);
        if(state.image!==ai||ai!==wi||state.revision!==ar||ar!==wr||!Number.isFinite(Date.parse(state.activatedAt)))process.exit(1);
      } catch { process.exit(1); }' "$current_api_image" "$current_api_revision" "$current_worker_image" "$current_worker_revision" \
    < /opt/heat/state/current.json || { echo "Current services do not match the committed deployment. Preserve the previous pair and recover manually." >&2; exit 1; }
  ready heat-api "$current_api_revision"
  test "$(docker container inspect heat-worker --format '{{.State.Running}}')" = true || { echo "Committed worker is not running; review recovery before replacing its backup." >&2; exit 1; }
fi
remove_owned heat-api-candidate api
docker run -d --name heat-api-candidate "${common[@]}" --label io.heat.service=api \
  --env-file "$api_env" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e PORT=8787 -e "GIT_SHA=$revision" "$image" >/dev/null
ready heat-api-candidate

# The candidate is ready before the previous pair is touched. A missing/stale
# worker degrades API readiness metadata but does not block initial activation.
remove_owned heat-api-previous api
remove_owned heat-worker-previous worker
if exists heat-worker; then
  worker_stopped=true
  timeout 50s docker stop --time 40 heat-worker >/dev/null
  docker rename heat-worker heat-worker-previous; worker_moved=true
fi
if exists heat-api; then
  api_stopped=true
  timeout 30s docker stop --time 20 heat-api >/dev/null
  docker rename heat-api heat-api-previous; api_moved=true
fi
api_replacement=true
docker run -d --name heat-api "${common[@]}" --label io.heat.service=api \
  --restart unless-stopped -p 127.0.0.1:8787:8787 --env-file "$api_env" \
  -e NODE_ENV=production -e API_HOST=0.0.0.0 -e PORT=8787 -e "GIT_SHA=$revision" "$image" >/dev/null
ready heat-api
worker_replacement=true
docker run -d --name heat-worker "${common[@]}" --label io.heat.service=worker \
  --restart unless-stopped --no-healthcheck --env-file "$worker_env" -e NODE_ENV=production -e "GIT_SHA=$revision" \
  "$image" node --import tsx apps/api/src/worker.ts >/dev/null
# A worker has no HTTP health endpoint. Verify the scheduler remains alive and
# has not restarted; observe actual job outcomes separately through job_runs.
sleep 10
test "$(docker container inspect heat-worker --format '{{.State.Running}} {{.RestartCount}}')" = 'true 0' || { echo "Worker exited or restarted during startup." >&2; exit 1; }
printf '{"image":"%s","revision":"%s","activatedAt":"%s"}\n' "$image" "$revision" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >/opt/heat/state/current.json.tmp
chmod 0600 /opt/heat/state/current.json.tmp
# This atomic rename is the commit point. Defer interruption for these two
# local operations; a later retry can prove the active pair was committed.
trap '' INT TERM HUP
mv /opt/heat/state/current.json.tmp /opt/heat/state/current.json
complete=true
echo "HEAT API and worker activated at $revision; previous owned containers retained for rollback."
