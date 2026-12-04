# Intelligence API contract

The public event map uses the existing HEAT database. The private analytics API is an additive module and remains disabled until storage, account linkage, and trusted connectors are provisioned. No production endpoint falls back to demonstration data.

## Routes

- `GET /v1/intelligence/layers` returns shared layer definitions, managed geography metadata, metric definitions, viewport limits and public provider capabilities. It does not expose configured tokens, workspace IDs, subject allowlists, or which customers have connected a provider.
- `GET /v1/intelligence/geographies?q=...` searches active city/metro identifiers and labels. Each geography includes its kind, timezone, managed version and available bounds. Results are bounded and expose `truncated`; search an exact canonical ID to check support.
- `GET /v1/intelligence/map?layer=events&period=7d&bbox=-115.4,35.95,-114.9,36.4&zoom=12` returns the shared `HeatDataset` shape. Published scheduled events use their public event locations. The period looks forward for events. The viewport is region bounded and results have a zoom-dependent cap; the `coverage.truncated` flag and a notice identify a partial result.
- Private `map` layers require a valid HEAT session, `workspaceId`, a `subjectType`, and active workspace membership. Example: `?layer=listeners&period=30d&workspaceId=...&subjectType=artist&subjectId=...`. The period looks backward for analytics. A namespace is always required to prevent parent artist totals from being mixed with event breakdowns; omitting `subjectId` intentionally requests all subjects in that namespace. The API returns `Cache-Control: private, no-store` and does not reuse the public map cache.
- `POST /v1/intelligence/ingest` accepts a server credential, not a user session. It requires both `HEAT_INTELLIGENCE_ENABLED=true` and an explicitly provisioned credential. Unconfigured ingestion returns `503 INGESTION_DISABLED`.

Existing `/v1/map/events`, event, star, session, and route endpoints remain available. Event `startsAt` is now nullable, with `localDate`, `startsAtPrecision` and `timezone` preserving uncertainty rather than inventing midnight. Consumers must tolerate the additive date metadata and nullable exact time.

`HeatDataset.measurement` exposes kind, time direction, absolute requested bounds, units and the actual score model. `HeatPoint.event` exposes public logistics and the internal JSON detail route; `ticketUrl` is the separate external ticket action. Pending source/organizer logistics conflicts have `logisticsStatus: review_pending` and reduced confidence. Date-only listings appear by local date with time to be announced; unknown-date events have no invented placement in a date-filtered map.

Analytics use completed source reporting windows. A full daily/weekly/monthly
report that ends within the requested period remains eligible after its
publication time, even when its start is earlier than the rolling wall-clock
cutoff. The whole reported cohort is preserved and measured dates are shown;
unique audiences are never prorated. Trends require a matching previous source
and coverage window. The repository reads at most two requested periods of
window ends to retain that baseline, filters layer metrics before the 5,000-row
budget, and selects only the latest hourly presence snapshot per source,
subject, and city. Presence needs only the current requested period because it
is a snapshot rather than an additive activity or trend series.

## Account linkage and database identity

Apply migrations `0023` through `0026` using the deployment's migration identity before enabling the upgraded API. Migration `0024` retires derived event scores from the feedback-prone model, adds separate source/score timestamps and nullable exact dates, and creates logistics review records. The bounded `heat_model_refresh` worker repopulates up to 200 scheduled listings per pass in the next 30 days, then catches up source changes; no user interaction is required and no derived upper bound is copied into a prior. Run the worker during activation and inspect its job receipts. Migration `0025` adds coverage, withdrawals, connection operations and the managed geography registry. Migration `0026` provides the separate verified host identity/lease boundary. These changes require a reviewed deployment migration; local tests do not apply them to production.

Create workspace/membership grants through the configured trusted host identity process or a deployment administrator. A Flow or Tourify account cannot claim an arbitrary HEAT workspace simply by sending its ID. Issuer credentials are distinct from ingestion credentials. The host must verify its real signed-in member and exact account/workspace grants before issuing a HEAT link assertion. Unconfigured identity and private analytics stay unavailable.

The runtime identity must inherit `heat_api`, must not inherit `heat_migrator`, and must not own private tables or hold superuser/BYPASSRLS privileges. The migration revokes inherited broad grants for new private tables and enables forced RLS. The API can read memberships but cannot create or edit them. The API sets transaction-local user/workspace context, checks membership before reading observations, and includes explicit scope predicates even when an administrator uses a powerful development database identity. Transaction context resets before a pooled connection is reused.

The connector ingestion context is server trusted. Never expose the runtime database identity, connector credential, or unrestricted SQL interface to a browser or mobile client.

## Trusted ingestion

Configure `HEAT_INTELLIGENCE_CONNECTORS` as an array of objects with `connectorId`, `sourceId`, `workspaceId`, `subjectType`, `subjectIds`, and a random `token` of at least 32 characters. Optional `authorityPriority` (0–100, default 0) and `allocationIds` (default empty) are server configuration, never accepted from an ingest request. Tokens stay in a server secret store. The subject namespace, ownership and disjoint allocation allowlist must be verified upstream. Use different tokens for different source/workspace/subject-type bindings. Token comparisons use fixed-size digests and constant-time comparison.

The body is:

```json
{
  "workspaceId": "11111111-1111-4111-8111-111111111111",
  "sourceId": "tourify",
  "observations": [
    {
      "sourceRecordId": "sales-report-revision-1",
      "metric": "tickets_sold",
      "subjectType": "event",
      "subjectId": "owned-event-id",
      "geographyId": "us-nv-las-vegas",
      "periodStart": "2026-12-01T00:00:00Z",
      "periodEnd": "2026-12-02T00:00:00Z",
      "observedAt": "2026-12-02T01:00:00Z",
      "value": 120,
      "sampleSize": null,
      "evidence": "observed",
      "metricDefinition": "net-paid-orders-created-v1",
      "coverage": { "kind": "total", "id": "canonical" }
    }
  ]
}
```

Dates are illustrative and must be completed, not future, at ingestion. Send disjoint measurement windows with stable semantic definitions. Do not relabel cumulative lifetime counts as new daily activity. Only active canonical city/metro geography IDs are accepted. Exact user location, user IDs, email addresses, unknown fields, and arbitrary latitude/longitude fields are rejected by the strict input contract. A trusted administrator can add reviewed geographies and provider aliases in storage; an additional market does not require a hard-coded application allowlist release. Arbitrary connector coordinates remain prohibited.

Limits: 500 records/512 KB per batch; nonnegative integer values up to one billion; windows no longer than 31 days and no older than 400 days. Listener and presence aggregates require sample size. Presence uses exactly one completed UTC-aligned hour per observation, enforced by both API and database. The shared engine applies cohort thresholds before combining records, including for derived layers. These thresholds are product defaults, not a claim of mathematically guaranteed anonymization.

### Retry and correction semantics

The natural aggregate key is workspace, source, metric, subject type/ID, geography, exact period start/end, and coverage kind/ID. There is one current row per key. A correction, including refunds, has a new `sourceRecordId` and strictly later `observedAt`; it replaces the current value. It is not added to the prior revision. A repeated source record with identical content is an idempotent duplicate. Reusing its ID with changed content returns `409 IDEMPOTENCY_CONFLICT`. An older revision of the same natural aggregate returns `409 STALE_OBSERVATION`. Receipts preserve hashes of old revisions so retrying an old record cannot restore obsolete values. A conflicting row rolls back the entire batch. The metric definition cannot be silently changed within an active key.

For a mapping/window/ownership correction, submit `withdrawals` and replacement `observations` in one batch. An observation array may be omitted or empty when only withdrawing. Each withdrawal contains a new immutable `sourceRecordId`, the old natural-key fields, a strictly later `observedAt`, and `reason` (1–240 characters). Optional coverage defaults to total/canonical. The combined number of observations and withdrawals must be 1–500. Both old and new typed subjects and allocations must be authorized by the same credential.

A withdrawal leaves a permanent tombstone for that exact key. Old unchanged receipts remain duplicate retries but cannot restore the contribution; a new record attempting to reuse a retired key returns `409 AGGREGATE_WITHDRAWN`. Withdrawals execute first inside the same transaction as replacements. A replacement failure rolls back the withdrawal. There is no partial remap and no automatic resurrection endpoint.

`202` indicates accepted observations or withdrawals; `200` indicates a fully duplicate batch. The receipt reports `accepted` (new observations), `withdrawn` (new withdrawals), `duplicates` (either operation), `corrected` (subset of accepted) and `receivedAt`. `accepted + withdrawn + duplicates` equals the combined submitted count. Connector keys do not authorize membership changes or reads of private analytics.

## Reconciliation, comparison and evidence

Two sources reporting the same canonical inventory are reconciled, not added. An authoritative total supersedes channel allocations. Only explicitly authorized disjoint allocation IDs can add together; multiple reports of one allocation still count once. Conflicts choose a deterministic server-authorized source and expose a reconciliation reason, low confidence and ineligible comparison. A capacity snapshot remains a stock and is not added across reporting days.

`net-paid-orders-created-v1` means current net paid quantity grouped by the order's creation date. It is not payment-completion velocity. `paid-tickets-completed-v1` is a distinct declared clock requiring reliable payment timestamps. Definitions reach point provenance, units, comparison keys and exports. Unknown legacy definitions remain labeled as source-reported quantities.

The `heat-intelligence-v2.0.0` opportunity index requires audience, tickets and measured event interest with fixed weights. Missing components produce a null score and an explanation while available measurements remain inspectable. Comparison keys include source coverage, metric definition, exact intervals and component set. Incompatible groups retain their data but have no shared strongest-market claim. Unique listener cohorts are not prorated or summed across providers, days or cities.

Provenance separates `sourceObservedAt`, `sourceSyncedAt`, `scoreCalculatedAt`, `scoreModelVersion`, observation references and metric definitions. Source connection health is independent of `evidenceFreshness` and `selectedEvidenceAt` for observations actually used by the current view. Coverage distinguishes measured zero, measured data, missing reports and privacy suppression. Unsupported geographies are rejected with an actionable registry lookup; unresolved upstream mappings are counted in source-sync health rather than mapped to a guessed location.

## Workspace and source operations

All member routes are private/no-store and recheck active workspace membership. `GET /v1/intelligence/workspaces` returns verified `userId`, up to 100 `{id,name,role,subjects,subjectsTruncated}` entries, and a truncation flag. Subjects use `{subjectType,subjectId,label}` and come from eligible stored evidence.

| Route | Authority | Result |
|---|---|---|
| `GET /v1/intelligence/connections?workspaceId=...` | Current workspace member | Configured/connected/syncing/partial/expired/error/revoked state, attempt/success times, watermark, coverage and reconciliation counts |
| `DELETE /v1/intelligence/connections/:connectorId?workspaceId=...` | Workspace owner | Revokes intake, hides prior contribution and cancels pending sync requests |
| `POST /v1/intelligence/connections/:connectorId/sync?workspaceId=...` | Owner/editor | `202` queued request; no claim that the host exporter executed |
| `GET /v1/intelligence/connector/sync-requests` | Bound server connector | Its own pending requests only |
| `POST /v1/intelligence/connector/sync-runs` | Bound server connector | Immutable run outcome and scoped operational health |

A sync run sends `runId`, optional `requestId`, `status`, `startedAt`, completion `finishedAt`, optional `watermarkAt`, bounded `received`/`accepted`/`unresolved` counts, and an optional safe error-code enum. `connected` is a completed successful snapshot: accepted must equal received, unresolved must be zero, and no error may be supplied. Incomplete work is `partial`. A delivered aggregate batch alone does not change partial/error health or claim a successful snapshot. A completed run can be retried unchanged but cannot be rewritten; older late runs cannot overwrite newer run health. Revocation is checked under a database row lock before delivery or sync operations. Reconnection requires the actual trusted host authorization/administrator process, not a cosmetic state toggle.

Source-specific extraction, scheduling and permitted OAuth/report access still belong to the trusted host. This module provides a real request/receipt/status boundary, not fabricated upstream access. No source is enabled automatically.

## Protected event logistics review

Provider-owned listings accept reliable date, timezone, venue and coordinate updates. Organizer/community overrides create a pending review with the exact proposed logistics and a public caveat. Administrative review uses the existing explicitly configured `ADMIN_TOKEN` surface:

- `GET /v1/admin/event-logistics-reviews?status=pending&limit=50` returns bounded review records.
- `POST /v1/admin/event-logistics-reviews/:id` accepts `{decision:"accept"|"dismiss", expectedCreatedAt}`. The timestamp binds the decision to the inspected proposal; a newer source proposal returns `409 REVIEW_CHANGED`.

Resolution is transactional, records the decision/time, preserves the human override, and invalidates map caches. Completed decisions are immutable and unchanged retries are idempotent. Scheduled provider workers invalidate the shared map-cache epoch when Redis is configured. Without shared Redis, independent API caches retain their existing bounded 15–60 second TTL; public intelligence HTTP responses have a 20-second cache lifetime.

## Forecast evaluation boundary

No calibrated popularity forecast ships with this change. `evaluateForecasts` evaluates explicit event outcomes against a declared baseline with time-separated training/forecast/outcome dates, at least 30 independent outcomes, three forecast dates, five outcomes per segment, baseline error comparison, and at least 80% empirical interval coverage. Threshold inputs must be finite and valid.

`assessForecastReadiness` abstains without matching model/horizon evaluation, complete payment-time history of at least 14 days, recent observations, valid evaluation metrics and a valid evaluation timestamp no older than 90 days. Passing only returns `eligible_for_review`; it never automatically enables a prediction. Existing attendance estimates are labeled uncalibrated planning scenarios.

## Provider semantics

Sources are capability definitions, not promises that a live provider connection exists. Flow and Tourify adapters must run in their respective trusted servers. Ticketmaster public discovery remains an event-listing source in the existing event ingestion pipeline; it is not a source of tickets sold. Eventbrite orders require organizer authorization. YouTube supplies views, which remain distinct from music streams and unique listeners. Spotify listener-city data is not assumed to be available in the ordinary Web API. Apple API access depends on provider entitlement. Audius listener-city access requires verification before enabling a connector.

Every response includes mode, generation time, source update timestamps, evidence/confidence metadata, and notices. Events are discovery locations. Opportunity values are a planning index, not a turnout or sellout probability. Missing or suppressed observations are not silently replaced with zero or sample data.

## Verification

Run `npm run test --workspace @heat/api -- test/intelligence.test.ts` for the Fastify injection suite. It covers session and membership isolation, no-store behavior, source scope, malformed coordinates, unknown/raw fields, batches, immutable retries, corrections, and rollback. Run the API TypeScript check as well. The fixture suite is not a substitute for applying the migration and checking RLS under a non-owner runtime role in the target database environment.
