# Runbook — Deploy the API

Environments: `staging` → `production` (GitHub Environments; secrets scoped
per environment). The pipeline is `.github/workflows/deploy-api.yml`.

## One-time provisioning per environment

1. **Dedicated HEAT database:** PostgreSQL 16/PostGIS 3.4 or a compatible managed
   instance with backups/PITR and approved networking. An existing Flow/Tourify
   application schema is not a HEAT deployment target. The migration guard
   checks public-schema application relations and matching HEAT migration history;
   provision a separate database even when another application's schema is empty.
2. **Privileged bootstrap, once:** review and run `infra/bootstrap-heat.sql` on
   that dedicated empty database with an operator identity that can install the
   extensions and create the five HEAT NOLOGIN group roles. This does not create
   passwords, source credentials, workspaces or user memberships. Never make a
   group role itself a login or substitute a database owner for a runtime login.
3. **Separate login identities:** provision NOSUPERUSER/NOBYPASSRLS logins with
   membership in only the required HEAT role. A migrator login belongs to
   `heat_migrator`; the API login to `heat_api`; the worker login to `heat_worker`.
   Identity activation additionally uses a distinct `heat_identity_runtime`
   login. Reporting logins use `heat_readonly`. Supply passwords through the
   environment's approved secret provisioning. Production migration DDL executes
   as `heat_migrator` so subsequent ALTER operations have a stable owner.
4. **Linux Docker host:** install Docker, `flock` (util-linux), and coreutils;
   permit the deployment SSH account to install the reviewed script and invoke
   it with sudo. Configure Docker's approved read access to GHCR if the package
   is private. The workflow installs the checked-in
   `infra/deploy/rolling-deploy.sh` after verifying its SHA256; there is no
   untracked host script prerequisite.
5. **Protected runtime files:** create root-owned `/opt/heat/env` with mode 0700.
   Fill `infra/deploy/api.env.example` and `worker.env.example` with their
   environment-specific values and install them as `/opt/heat/env/api.env` and
   `/opt/heat/env/worker.env`, root-owned mode 0600. The worker uses its own login
   and does not receive the identity broker or ingestion credentials. Optional
   Redis must be the same approved cache for API and worker; omit it for the
   documented single-node in-memory cache mode.
6. **HTTPS ingress:** configure the approved external TLS proxy to route to
   `127.0.0.1:8787` on this host. The checked-in single-host script binds only
   loopback. It provides a bounded restart window, not zero-downtime routing.
7. **GitHub environment configuration:** secrets `DEPLOY_DATABASE_URL` (the
   migrator login), `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, and
   `DEPLOY_SSH_KNOWN_HOSTS`; variable `HEAT_PUBLIC_BASE_URL` (the approved HTTPS
   origin). Verify the SSH host key through the operator's trusted channel before
   recording the known-hosts entry. Strict host-key checks remain enabled.

For an existing installation originally migrated by an owner/superuser, review
table, function and grant ownership before enabling the production pipeline.
Production migrations now execute as `heat_migrator`; legacy objects may still
belong to the original login. An operator must plan the specific ownership/grant
repair to that group. Do not replace runtime or migrator credentials with an
owner login to make a failure disappear, and do not run a blanket `REASSIGN OWNED`
against a database that may contain unrelated objects. The verified fresh
bootstrap path does not establish that a production ownership transfer occurred.

## Standard deploy

```text
Actions → deploy-api → Run workflow → environment
```

The pipeline enforces this fixed order:

1. build the Node 22 image with the exact Git revision label;
2. smoke that final image against an isolated PostGIS fixture: privileged
   bootstrap, migrations as `heat_migrator`, read-only runtime preflights, real
   API health/readiness/map requests as `heat_api`, and a recorded successful
   one-shot worker run as `heat_worker`;
3. publish only the tested image and retain its `ghcr.io/kyleqd/heat-api@sha256:…`
   digest; subsequent migration and deployment steps use that digest;
4. apply migrations from that image using the environment's migrator login;
5. verify the checked-in host script checksum, image digest/revision, protected
   files and HEAT ownership labels; read-only API/worker preflights must accept
   the current schema and separate runtime roles;
6. start an unexposed candidate API and require readiness before touching the
   previous API/worker; gracefully stop the worker, perform the brief API port
   handoff, validate the API again, then start the new worker;
7. verify that the scheduler stays running without a restart, retain the stopped
   previous containers, and check the external HTTPS readiness route.

The script serializes deployments with `flock`, bounds readiness/pull/stop waits,
and restores the prior owned containers if the local handoff fails. It refuses
foreign containers named `heat-api`, `heat-worker`, candidate, preflight or
previous, and refuses a foreign `heat-runtime` network. It never removes unknown
containers or changes database schema. Container-level rollback retains the old
environment settings; it does not reverse migrations. This handoff requires a
reviewed backwards-compatible schema transition. The external TLS smoke verifies
the separately provisioned ingress and does not claim an automatic load-balancer
switch or reversal of a database migration.

## Reproduce the packaging gate

From the repository root on a Docker-capable host:

```sh
docker build -f apps/api/Dockerfile --build-arg GIT_SHA="$(git rev-parse HEAD)" -t heat-api:local .
bash scripts/smoke-api-image.sh heat-api:local
```

The smoke creates and removes its own internal Docker network and disposable
PostGIS container. It passes no provider, identity or production database
credentials. The API and one-shot worker use different restricted fixture
logins. Migration/bootstrap failures, missing workspace code/configuration,
unready API, wrong roles, worker failure, missing run receipt or a stuck shutdown
all fail the gate. The final runtime runs as the `heat` user, with a read-only
filesystem and a bounded temporary directory.

Without Docker, `node scripts/stage-api-package.mjs NEW_DIRECTORY [--offline]`
reproduces the Dockerfile's dependency and runtime COPY sets and typechecks that
isolated tree. `scripts/check-api-package.mjs PATH_TO_STAGED_RUNTIME` can exercise
the processes with `HEAT_PACKAGING_SMOKE=1`, `HEAT_SMOKE_NODE_ENV=test`, and
`HEAT_SMOKE_API_DATABASE_URL` / `HEAT_SMOKE_WORKER_DATABASE_URL` pointing to
separate restricted logins on a dedicated disposable local database. Bootstrap
and migrate that fixture first. This fallback uses the host Node version and is
not a substitute for the Node 22 Docker job in CI.

## Verifying

- `/v1/health` → status ok and version equal to the reviewed full Git revision;
- `/v1/ready` → database ok and ready status; cache may be local, and a worker
  that has never ingested or is stale is reported without blocking first boot;
- `/v1/metrics` scrape shows request counters moving after smoke traffic.
- `heat-worker` stays running; `job_runs` records actual success/failure and
  completion timestamps. Container liveness alone does not establish source
  sync success. A bounded operational run uses
  `node --import tsx apps/api/src/worker.ts --once heat_model_refresh` from the
  same image and restricted worker environment. Provider jobs remain flag/key
  gated; Flow/Tourify aggregate exporters require their own authorized host
  scheduling and reconciliation.

## See also

- rollback: `rollback-api.md`
- migration policy: `14_DATABASE_MIGRATION_STRATEGY.md` (handoff suite)
