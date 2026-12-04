# Intelligence API contract

The public event map uses the existing HEAT database. The private analytics API is an additive module and remains disabled until storage, account linkage, and trusted connectors are provisioned. No production endpoint falls back to demonstration data.

## Routes

- `GET /v1/intelligence/layers` returns shared layer/city definitions and public provider capability metadata. It does not expose configured tokens, workspace IDs, subject allowlists, or which customers have connected a provider.
- `GET /v1/intelligence/map?layer=events&period=7d&bbox=-115.4,35.95,-114.9,36.4&zoom=12` returns the shared `HeatDataset` shape. Published scheduled events use their public event locations. The period looks forward for events. The viewport is region bounded and results have a zoom-dependent cap; the `coverage.truncated` flag and a notice identify a partial result.
- Private `map` layers require a valid HEAT session, `workspaceId`, a `subjectType`, and active workspace membership. Example: `?layer=listeners&period=30d&workspaceId=...&subjectType=artist&subjectId=...`. The period looks backward for analytics. A namespace is always required to prevent parent artist totals from being mixed with event breakdowns; omitting `subjectId` intentionally requests all subjects in that namespace. The API returns `Cache-Control: private, no-store` and does not reuse the public map cache.
- `POST /v1/intelligence/ingest` accepts a server credential, not a user session. It requires both `HEAT_INTELLIGENCE_ENABLED=true` and an explicitly provisioned credential. Unconfigured ingestion returns `503 INGESTION_DISABLED`.

Existing `/v1/map/events`, event, star, session, and route endpoints retain their contracts.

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

Apply migration `0023_heat_intelligence.sql` using the deployment's migration identity. Create workspace/membership rows through a trusted account-linking process. A Flow or Tourify account cannot claim an arbitrary HEAT workspace simply by sending its ID. Until identity linkage is available, private widgets must remain unavailable or use clearly labeled local demo mode.

The runtime identity must inherit `heat_api`, must not inherit `heat_migrator`, and must not own private tables or hold superuser/BYPASSRLS privileges. The migration revokes inherited broad grants for new private tables and enables forced RLS. The API can read memberships but cannot create or edit them. The API sets transaction-local user/workspace context, checks membership before reading observations, and includes explicit scope predicates even when an administrator uses a powerful development database identity. Transaction context resets before a pooled connection is reused.

The connector ingestion context is server trusted. Never expose the runtime database identity, connector credential, or unrestricted SQL interface to a browser or mobile client.

## Trusted ingestion

Configure `HEAT_INTELLIGENCE_CONNECTORS` as an array of objects with `connectorId`, `sourceId`, `workspaceId`, `subjectType`, `subjectIds`, and a random `token` of at least 32 characters. Tokens stay in a server secret store. The subject namespace and allowlist must be created only after the upstream connector verifies ownership. Use different tokens for different source/workspace/subject-type bindings. Token comparisons use fixed-size digests and constant-time comparison.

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
      "evidence": "observed"
    }
  ]
}
```

Dates are illustrative and must be completed, not future, at ingestion. Send disjoint measurement windows with stable semantic definitions. Do not relabel cumulative lifetime counts as new daily activity. Canonical city geography IDs are the only locations accepted. Exact user location, user IDs, email addresses, unknown fields, and arbitrary latitude/longitude fields are rejected by the strict input contract. The current city registry deliberately defines the first rollout markets; expand registry and migration together for additional markets.

Limits: 500 records/512 KB per batch; nonnegative integer values up to one billion; windows no longer than 31 days and no older than 400 days. Listener and presence aggregates require sample size. Presence uses exactly one completed UTC-aligned hour per observation, enforced by both API and database. The shared engine applies cohort thresholds before combining records, including for derived layers. These thresholds are product defaults, not a claim of mathematically guaranteed anonymization.

### Retry and correction semantics

The natural aggregate key is workspace, source, metric, subject type/ID, geography, and exact period start/end. There is one current row per key. A correction, including refunds, has a new `sourceRecordId` and strictly later `observedAt`; it replaces the current value. It is not added to the prior revision. A repeated source record with identical content is an idempotent duplicate. Reusing its ID with changed content returns `409 IDEMPOTENCY_CONFLICT`. An older revision of the same natural aggregate returns `409 STALE_OBSERVATION`. Receipts preserve hashes of old revisions so retrying an old record cannot restore obsolete values. A conflicting row rolls back the entire batch.

`202` indicates accepted records; `200` indicates a fully duplicate batch. Both return accepted/duplicate/corrected counts and the receipt timestamp. Connector keys do not authorize membership changes or reads of private analytics.

## Provider semantics

Sources are capability definitions, not promises that a live provider connection exists. Flow and Tourify adapters must run in their respective trusted servers. Ticketmaster public discovery remains an event-listing source in the existing event ingestion pipeline; it is not a source of tickets sold. Eventbrite orders require organizer authorization. YouTube supplies views, which remain distinct from music streams and unique listeners. Spotify listener-city data is not assumed to be available in the ordinary Web API. Apple API access depends on provider entitlement. Audius listener-city access requires verification before enabling a connector.

Every response includes mode, generation time, source update timestamps, evidence/confidence metadata, and notices. Events are discovery locations. Opportunity values are a planning index, not a turnout or sellout probability. Missing or suppressed observations are not silently replaced with zero or sample data.

## Verification

Run `npm run test --workspace @heat/api -- test/intelligence.test.ts` for the Fastify injection suite. It covers session and membership isolation, no-store behavior, source scope, malformed coordinates, unknown/raw fields, batches, immutable retries, corrections, and rollback. Run the API TypeScript check as well. The fixture suite is not a substitute for applying the migration and checking RLS under a non-owner runtime role in the target database environment.
