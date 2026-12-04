# Runbook — Roll back the API

## Decide whether the target is compatible

For a readiness failure, error-rate regression or incorrect business behavior,
record the active image digest, full Git revision and migration history before
choosing a recovery action. A prior image is not automatically compatible with a
newer schema or measurement definition. Stop concurrent deployment attempts and
use the approved ingress maintenance procedure when traffic cannot safely remain
on the current version.

Migration 0025 establishes allocation, withdrawal and source-operation semantics
that are intentionally forward-only after activation. Do not automatically roll
back code or schema across that boundary. Review each intervening migration and
its actual data use; a forward correction using the current schema may be the
required recovery. A `-- Rollback:` footer is a reviewed development mechanism,
not permission to reverse production data semantics blindly.

## Reviewed code rollback

1. Obtain the known-good **digest and full commit**, using the reviewed
   `deploy-api` workflow output and `/opt/heat/state/current.json` or the retained
   container metadata. Inspect only the necessary fields, rather than dumping
   container environment variables:

   ```sh
   sudo docker inspect heat-api-previous --format '{{.Config.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
   sudo docker inspect heat-worker-previous --format '{{.Config.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
   ```

2. Confirm schema and runtime-role compatibility for the proposed image. The
   host script runs `preflightCli.ts --role=api|worker --require-current` against
   the protected runtime files. An image with a different migration history is
   refused. Do not bypass this failure with owner credentials or a forged ledger;
   build a reviewed forward correction with the current manifest when necessary.

3. If the current committed pair is healthy enough for an ordinary handoff and
   the target passes that review, invoke the checked-in script with both required
   arguments. Set these variables to the reviewed values first:

   ```sh
   sudo /opt/heat/bin/rolling-deploy "$HEAT_REVIEWED_IMAGE_DIGEST" "$HEAT_REVIEWED_FULL_SHA"
   ```

   The image must be `ghcr.io/kyleqd/heat-api@sha256:<64 hexadecimal characters>`;
   the second argument is the matching 40-character Git revision. A mutable tag
   or an omitted revision is rejected. The single-host handoff has a brief
   restart window and restores the previous owned services if its local checks
   fail. It does not run migration rollback.

4. Verify the external route's exact version, not only HTTP 200. Export
   `HEAT_PUBLIC_BASE_URL` and `HEAT_EXPECTED_REVISION` with the approved values:

   ```sh
   set -euo pipefail
   curl --fail --silent --show-error --connect-timeout 3 --max-time 5 \
     "${HEAT_PUBLIC_BASE_URL%/}/v1/ready" |
     python3 -c 'import json,os,sys; b=json.load(sys.stdin); assert b.get("status")=="ready" and b.get("database")=="ok" and b.get("version")==os.environ["HEAT_EXPECTED_REVISION"]; print("Reviewed revision is ready")'
   curl --fail --silent --show-error --connect-timeout 3 --max-time 10 \
     "${HEAT_PUBLIC_BASE_URL%/}/v1/intelligence/map?layer=events&period=7d" -o /dev/null
   ```

   Check worker liveness and actual `job_runs` completion/failure records, and
   monitor API error metrics. Process liveness does not establish a successful
   provider or Flow/Tourify sync.

## Failed or interrupted handoff

The host script keeps the previous API and worker containers with their original
environment settings until the new pair is ready and its metadata is committed.
Ordinary errors and termination signals trigger bounded restoration. If an
unrecoverable interruption leaves missing services, uncommitted versions, or a
current pair that disagrees with `current.json`, another deployment stops before
deleting the retained previous pair.

Use an operator-reviewed recovery in that case: verify the HEAT ownership labels
and digest/revision of every current/previous container; preserve the failed
containers for investigation; review the schema compatibility of the retained
pair; restore the approved pair's service names and startup state; then verify
its local and external exact-version readiness before repairing the committed
metadata. Do not delete the backup or edit `current.json` merely to make the next
deployment pass. The script reports incomplete restoration explicitly.

If neither version is compatible or data damage occurred, follow the reviewed
[database restore procedure](restore-db.md). Database restoration and migration
ownership/grant repair are explicit operator actions, with separate validation
before traffic resumes.
