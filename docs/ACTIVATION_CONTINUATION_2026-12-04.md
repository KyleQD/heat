# HEAT activation continuation

Date: December 4, 2026. Review: https://github.com/KyleQD/heat/pull/4.

This continuation closes runtime and packaging defects found while preparing the
implemented audit changes for a real host and database. It does not mark a live
Flow/Tourify connection, source reconciliation or mobile release complete.

## Delivered changes

| Area | Previous failure | Implemented behavior |
| --- | --- | --- |
| Runtime packaging | The API image omitted the intelligence workspace and root TypeScript configuration. | The locked API dependency closure, required workspace source/configuration and migrations are staged together. CI starts the final Node 22 image and makes real API requests under the API role. |
| Background worker | All initial timers were unreferenced, allowing a new worker to exit before its first job. | Referenced scheduling keeps the process alive; a job cannot overlap itself. Shutdown cancels future ticks, signals active jobs and drains with a hard bound. |
| Operational commands | No explicit bounded job command established deployment-time worker success. | `--list` requires no database. `--once JOB --timeout-ms N` succeeds only when both work and its durable receipt succeed; skipped, failed and timed-out work exits unsuccessfully. |
| Score consistency | A score could commit before its audit snapshot failed, leaving a misleading model timestamp. | A pinned transaction locks the event and commits its score and snapshot together. Failed rollback discards the connection. |
| Runtime privileges | The worker lacked snapshot INSERT and expired-session DELETE; the API could edit migration history. | Migration 0027 adds only those worker permissions. Migration 0028 makes the ledger read-only for runtime roles. |
| Database activation | The runner could treat a familiar table name as an existing HEAT table in another application's public schema. | Metadata checks precede DDL, validate the migration prefix and its declared relations, reject mixed/missing/future schema state and serialize migration runners. Production DDL runs as the restricted `heat_migrator` group. |
| Runtime preflight | A connection could be an owner or have only some necessary grants. | A read-only command checks current migrations, separate roles, actual per-operation privileges, ownership, broad inherited roles and immutable migration history. |
| Host deployment | The workflow referenced an absent host script and used mutable image tags. | Final-image smoke precedes publication/migration. Release uses the tested digest and revision, a checked-in host script, candidate readiness, a bounded handoff and retained previous containers. |
| Flow/Tourify assets | A root build served from `/heat/` would request root asset paths; Next does not supply a directory index automatically. | A reproducible package builds with `/heat/`, scopes the web manifest and supplies a fixed `/heat` entry redirect. |
| Host source protection | A blind copy could replace newer Flow work or conflicting routes. | A portable read-only installation planner validates hashes, reports collisions and records authorization-source differences. It writes no host files. |

## Review and run

From the HEAT checkout with locked dependencies:

```sh
# Read-only database checks; use the appropriate configured runtime login.
npm run db:preflight -- --role=api --require-current
npm run db:preflight -- --role=worker --require-current

# Explicit worker inspection and one bounded operation.
node --import tsx apps/api/src/worker.ts --list
node --import tsx apps/api/src/worker.ts --once heat_model_refresh --timeout-ms 15000

# New output outside the checkout. Existing output directories are refused.
npm run host:package -- --output ../heat-host-package
npm run host:plan -- --package ../heat-host-package \
  --target /absolute/path/to/current-host-checkout \
  --output ../heat-host-installation-plan.json
```

The package contains built web assets, the current widget and intelligence SDK,
host gateway/identity bindings, proposed route files, an optional Discover shelf,
configuration examples and a file-hash manifest. Vendored runtime exports use
emitted ESM JavaScript, with original TypeScript retained for types; each build
verifies both libraries in an isolated Node consumer. Its default Flow sign-in path is
`/flow/login`; a separately reviewed Tourify host can use `--sign-in-path /login`.
The production build fixes live mode, `/api/heat` and `/heat/connect` and excludes
ambient public environment overrides. It still requires the host's actual
verified account, organization and workspace configuration.

The database bootstrap is a one-time privileged operation on a new dedicated
HEAT database. It creates extensions and NOLOGIN groups, not passwords, source
credentials, users or source grants. The automatic target guard inspects the
**public schema**; a dedicated HEAT database/project remains a provisioning
requirement. See [deployment](runbooks/deploy-api.md) and
[rollback](runbooks/rollback-api.md) for the complete operational contract.

## Verification evidence

The combined local run passed **421 tests**: 195 API, 53 intelligence, 119
widget/host/bridge, 29 web, 4 contracts, 4 configuration and 17 host-package checks.
All TypeScript workspaces, the production web build and the production dependency
audit passed; the audit reported zero vulnerabilities. Migration 0028 was rolled
back and reapplied on the isolated fixture after the suite.

- A fresh disposable PostGIS database completed all 28 migrations under an
  ordinary login using `SET ROLE heat_migrator`; every HEAT table has that stable
  group owner. No superuser or RLS-bypass runtime was substituted.
- Eleven real-database activation tests cover occupied/mixed schemas, history
  integrity, missing relations, future-name collisions, provider/sequence grants,
  security-definer ownership, migration serialization and rollback/reapply.
- Worker tests cover process lifetime, non-overlap, cancellation during the
  completion write, unavailable receipts, actual restricted-role execution,
  expired-session cleanup and forced score/snapshot rollback.
- Seventeen host-package tests cover argument/path safety, symlinks, content
  integrity, source authority, route/file collisions and portable dry-run output.
- Two complete host builds produced byte-identical outputs despite intentionally
  conflicting ambient VITE settings in one build. HTML, stylesheet and lazy
  module references resolve below `/heat/`; all referenced files exist.
- A portable planner fixture reported 38 additions and one existing-file conflict
  without changing any host file.
- The isolated packaged-filesystem smoke passed with real API responses and a
  successful worker receipt under separate restricted logins. Exact-commit CI
  evidence for the Node 22 Docker image and existing iOS gates belongs on PR #4.
  Local filesystem checks do not establish a production deployment.

The initial package comparison used exact dirty-input hashes and source
reconstruction files while implementation was in progress. The final review
artifact is regenerated after the source commit for clean revision provenance.

## Remaining activation work and required evidence

| Work | What is needed | Evidence before it is called complete |
| --- | --- | --- |
| Current Flow host | The authoritative checkout/branch that includes the newer local work. The available Flow main reference is `08347d600da934626c02af88d0c1e67efdcfe52d` from November 28. | Review the planner against that source; merge bounded additions; host typecheck/build and real account/organization switching pass. |
| HEAT infrastructure | A dedicated database and approved API/worker host or equivalent deployment target, with separate runtime/migration identities and real HTTPS origin. Connected Tourify schemas are shared application databases. | Bootstrap, role preflights, final-image checks and the exact-revision HTTPS readiness check pass on the designated environment. |
| Public Flow events | An authorized projection with visibility rules, canonical aliases, exact venue coordinates, time precision, real ticket destinations and withdrawal handling. | Source-to-map/detail reconciliation; private/canceled/withdrawn records behave correctly. Embedding alone does not populate HEAT. |
| Private ticket/listener analytics | Complete consistent authorized snapshots, reliable refund quantities, geographic mappings and account-scoped source permissions. Existing capped sales screens are insufficient. | Aggregate counts reconcile to the source, and tenant/correction/revocation flows pass using real accounts. |
| Durable source processing | A host-specific source reader and durable scheduler/ledger, connected to the existing converter and sync-health API. | Persist aggregate-only batches before acknowledging requests; serialize per connector; checkpoint receipts; resume saved bytes after crashes; finalize only after reconciliation. |
| Geography expansion | Feed verified managed geography IDs into source normalization as well as the API registry. | A real additional-market import resolves consistently without inventing venue coordinates or silently dropping rows. |
| Popularity forecasts | Authorized historical payment and outcome data plus an agreed prediction target/horizon. | Historical evaluation, baseline comparison and uncertainty satisfy the existing readiness/abstention contract before predictive labels are enabled. |
| Mobile release | Real devices, accessibility/user validation, approved API/identity configuration and signing/distribution. | Device journeys, performance and evidence parity pass; simulator CI alone does not establish a shipped mobile app. |

The available Vercel connection currently exposes the older Tourify deployment
project; it does not establish the current Flow production target. No source
credentials, production database changes, current Flow deployment or live source
sync were inferred from that older target.
