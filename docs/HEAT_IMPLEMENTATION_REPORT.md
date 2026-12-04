# HEAT platform implementation report

> Baseline delivery record. The audit implementation, corrected measurement
> contracts and new validation evidence are recorded in
> [AUDIT_IMPLEMENTATION_2026-12-04.md](AUDIT_IMPLEMENTATION_2026-12-04.md).
> Preserve the baseline test results below as historical evidence.

**Date:** December 4, 2026

**Repository:** `KyleQD/heat`

**Base:** `933943318a1d70f89468d0176837444b88bc9b10`

**Feature branch:** `feat/heat-intelligence-platform`

## Outcome

Implemented a first working geographic intelligence slice on the existing HEAT
monorepo: a responsive web application, six shared analytic layers, a protected
aggregate API and migration, embeddable widgets, a first-party ticket exporter,
and native iOS layer integration. The accompanying master plan defines the
cross-product scope and production rollout.

The review web application intentionally uses labeled synthetic data. Production
Flow/Tourify accounts, ticket databases, external artist analytics, and opt-in
presence collection have not been connected by this change. The new private
service is disabled by default. A demonstration of the product and implementation
of the service contracts are separate from activation of production sources.

## Delivered components

| Component | Implementation | Status |
| --- | --- | --- |
| Shared intelligence | `packages/intelligence` | Implemented and tested: layer/source registries, nine pilot cities, comparable windows, suppression, score/confidence separation, explainable opportunity, demo fixtures, conservative pace helper. |
| Responsive web | `apps/web` | Built and browser-verified: map/list, six layers, period controls, search, confidence filter, provenance, saved display settings, tour shortlist, export and embeds. |
| Compatible rendering | `MapCanvas.tsx`, `FlatMapCanvas.tsx` | Vector renderer with lazy 2D fallback; fallback was exercised in a browser without WebGL2. Both receive the same data and viewport contract. |
| Public map API | `/v1/intelligence/map?layer=events` | Implemented against existing published event data, retaining the established consumer API. No new private feature flag required for public events. |
| Private map API | `apps/api/src/modules/intelligence` | Implemented and tested: session, active membership, typed subject scope, bounded queries, no-store responses, source evidence, empty/error states. |
| Aggregate ingestion | `/v1/intelligence/ingest` | Implemented and tested: server credentials bound to source/workspace/type/subject IDs, strict rows, atomic corrections, immutable receipt hashes, idempotent retries. |
| Persistence | `0023_heat_intelligence.sql` | Applied to real local PostGIS; rollback and reapplication verified. Forced RLS and runtime-role isolation tested. |
| Widget SDK | `packages/widget` | Implemented and tested: validated URLs/options, mount/update/destroy, same-origin client, HEAT/Flow/Tourify themes. |
| Host integration | `integrations/flow` | Optional React wrapper, authenticated server proxy, explicit per-member HEAT linkage callbacks. Host wiring and identity linkage remain activation work. |
| Ticket bridge | `integrations/flow/ticket-bridge.server.ts` | Implemented and tested: complete snapshot normalization, alias deduplication, refunds, daily revisions, city/capacity handling, scoped ingestion sender. |
| Native iOS extension | `apps/ios` | Implemented. GitHub macOS CI passed the core build/tests, simulator app build and staging archive validation. App-scheme tests also passed; physical-device validation remains. |
| Product plan | `docs/HEAT_PLATFORM_MASTER_PLAN.md` | Product surfaces, acquisition feasibility, interpretation, architecture, privacy, rollout gates and source references. |

## Product behavior

The web application presents event activity, ticket demand, audience, momentum,
tour potential, and community activity as distinct layers. Each has its own
palette, measurement unit, confidence, evidence, and source details. A fixed
normalization reference prevents a city changing intensity merely because the
viewport changed. Missing measurements remain unavailable.

People can inspect a point through the map or ranked list, switch 24-hour,
seven-day, and 30-day views, inspect actual measured dates, filter for stronger
evidence, and export the current view with provenance. Search and confidence
filtering do not remove cities already selected for a tour. The route sketch
connects up to eight chosen markets and reports straight-line distance; it is
not road routing, travel time, or an optimized itinerary.

Saved views store layer, period, mode and name on the device. They do not store
private analytics or credentials and are not cross-device account synchronization.
Sharing a view removes private workspace and subject selection identifiers.

The web manifest supplies a mobile web entry point. It does not implement an
offline cache, push notifications, a native Android app, or background location.
Native iOS keeps its existing event discovery, starring and navigation flows.
Selecting a private layer clears the previous overlay and requires explicitly
configured workspace scope and an authorized HEAT session.

## Measurement and correctness decisions

### Audience and presence

Listener reports from different artists, sources or periods are not added into
an invented unique audience. A displayed listener value identifies a qualifying
reported cohort. Streams and video views remain distinct metrics and do not
substitute for a listener count. Audience and presence summary totals are null;
the web summary may show the largest individual qualifying cohort instead.

The implemented pilot requires at least 20 for qualifying audience cohorts and
50 for presence. These are minimum product suppression rules, not a proof of
anonymity. Presence accepts exactly one completed UTC-hour bucket, uses the latest
eligible snapshot, and becomes stale after two hours. No precise user coordinates
or identities are accepted by this aggregate contract. Opt-in collection, consent
controls, anti-differencing review, retention, and deletion integration still need
to be completed in the host product before presence launch.

### Dates and comparisons

Private analytics can use the latest complete source report of a compatible
duration ending within the lookback. A daily report does not disappear solely
because the current time is after midnight. The engine never prorates a weekly
unique cohort into a one-day number or adds a partial tail to a complete report.
Comparable prior reports are required for trends; missing or zero baselines do
not become invented percentages.

Optional point `periodStart` and `periodEnd` show the primary measurement bounds.
Opportunity points describe outer contributing evidence bounds, without claiming
continuous or deduplicated coverage. Observation time and response generation
time remain separate. Freshness uses the measured period end.

### Tickets and corrections

The bridge's daily metric is **current net paid ticket quantity for orders
created during that UTC day**. The existing source's `created_at` is not a payment
completion timestamp. It therefore does not establish exact payment velocity.

Completed quantities are reduced by explicit verified refunded quantities. Full
refunds become zero in the original order day. Pending, failed and canceled
orders do not count. Duplicate transactions, including verified aliases, count
once. Conflicting versions fail. Missing city and capacity are not guessed.

Capacity is a latest snapshot per canonical subject, not a daily flow. Current
capacity and selected-period net orders do not necessarily share lifetime
coverage; the model does not assume they establish a calibrated sell-through
probability. Artist exports require one sole reporting artist rather than
duplicating a sale across every performer.

Exact retries reuse stable receipt IDs. A later corrected snapshot produces a
new receipt for the same natural aggregate key and replaces its value atomically.
An old replay cannot restore a superseded value. A batch containing a conflict
rolls back in full. Identity/geography/ownership remapping needs explicit host
correction of old keys and is not performed silently.

### Planning and forecasts

Tour potential requires at least two distinct signal families and supplies
reasons for the evidence that contributes. Its weights and fixed reference
anchors are transparent starting rules, not fitted forecasts. A pure ticket
pace helper exists for sufficiently complete consecutive daily observations;
it is not presented as a calibrated sellout probability in the UI.

Forecasting needs historical outcome labels, aligned event lifecycles and
inventory, reliable refunds and timestamps, out-of-time backtesting, uncertainty
intervals, and calibration by market/venue/event segment. That is a separate
rollout gate in the master plan.

## Access and integration

Private queries require a current HEAT session, active workspace membership,
and `subjectType`. Selecting all subjects still stays within one namespace;
artist totals and event breakdowns are not mixed. Browser-selected IDs do not
grant access. The database's runtime role cannot provision memberships.

The host proxy requires verified Flow identity, current workspace permission,
and a server-vault link to the same member's HEAT session. There is no invented
Flow-to-HEAT token exchange in this implementation and no shared owner-token
fallback. Private iframe use requires the host's same origin and server proxy.

The upstream sender accepts only its fixed HTTPS endpoint and scoped server
credential, rejects redirects, validates batch limits and response receipts,
and performs one attempt. The host job owns schedule, checkpointing and retries
of the identical prepared batch. Host production data was not read or mutated.

The audited Flow revision is
`08347d600da934626c02af88d0c1e67efdcfe52d`.
It has discovery, canonical geography and ticket integration points, but no
usable listener-geography feed. Adapter code was added here without overwriting
the user's newer Flow working tree or claiming that deployed Flow was connected.

## Verification evidence

| Check | Observed result |
| --- | --- |
| All TypeScript workspace typechecks | Passed, including new web app, API, domain intelligence and widget SDK. |
| Shared intelligence tests | 34 passed. |
| Widget, proxy and native aggregate bridge tests | 63 passed: 36 SDK/proxy and 27 bridge. |
| Full API suite | 131 passed across 11 test files, including six actual database tests with SCRAM password authentication matching CI. |
| API contract compatibility regressions | Four passed, covering persisted legacy event/venue IDs and strict newly generated route IDs after the Zod upgrade. |
| Production dependency audit | Passed with zero reported vulnerabilities after updating Fastify, Zod and transitive fast-uri. |
| Postgres/PostGIS | PostgreSQL 17.12 and PostGIS 3.5.2; all migrations 0001–0023 applied. |
| Migration 0023 rollback and reapplication | Both passed after dependency-order correction. |
| Web production build | Passed with TypeScript and Vite. |
| Browser map interactions | Actual geography/heat, layer changes, location list, tour selection, route sketch, saved view and data-mode controls exercised. |
| Responsive browser checks | 390px mobile and 390×460 Flow embed rendered; no horizontal overflow. Mobile list overlay opened. |
| Native Swift core in GitHub CI | Swift build, 49 verification checks and 32 XCTest cases passed, including all seven new intelligence tests. |
| Native simulator build and staging archive | Both passed in GitHub macOS CI, including archive-content validation. |
| Native app-scheme tests | Passed in GitHub macOS CI. All four jobs in the verified implementation run completed successfully. |

The real database tests use a non-owner, non-superuser `heat_api` role. They
exercise FORCE RLS, membership revocation, cross-workspace denial, inability to
provision memberships, pooled context reset, idempotent revisions and rollback.
A regression with 5,400 hourly presence rows proves unrelated data does not
consume the listener query cap and presence resolves to nine latest city
snapshots rather than accumulated people.

CI now installs all workspaces, typechecks the added packages and web app, runs
contract/intelligence/widget tests, builds the web client, and enables the real
PostGIS suite. Existing dependency audit, migration rollback and native gates
remain enabled. Native checks ran on GitHub macOS runners because the local
environment has no Swift/Xcode toolchain. These results were observed for code
revision `cc2d45b58568fe801f804150ebbe19f9ba340bab` in
[CI run 47410117776](https://github.com/KyleQD/heat/actions/runs/47410117776)
at 11:47 a.m. Pacific on December 4, 2026. This report was finalized after that
implementation run; subsequent documentation edits do not change the tested
application code. Simulator/CI verification does not replace physical-device
testing, product acceptance or App Store distribution.

The production audit required Fastify 5.12.8, Zod 4.6.7 and fast-uri 4.2.4/3.1.9
in the resolved lockfile. Zod 4 strengthens UUID validation. Persisted legacy
event/venue identifiers retain their historical GUID-shaped acceptance using
`z.guid()`, while newly generated route IDs and private workspace IDs retain
strict UUID validation. No persisted identifiers were remapped. This follows
the [official Zod migration guide](https://zod.dev/v4/changelog).

Late review also fixed typed workspace query serialization, filtered shortlist
loss, result-selection camera reset, initial widget bounds/zoom, obsolete capacity
selection, overlapping presence buckets, mixed subject namespaces, and report
window boundaries. No production database migrations were executed.

## Activation order

1. **Staging service and identity:** deploy the existing API with PostGIS,
   apply reviewed migrations through the normal release process, provision
   trusted workspace membership, and implement verified Flow/Tourify member
   linkage. Keep private flags off until the access path is verified.
2. **Public discovery:** connect existing Ticketmaster credentials and publish
   eligible first-party events through canonical resolution. Mount the public
   Flow Discover widget in the current host checkout.
3. **Organizer ticket pilot:** connect the bridge to a complete authorized
   snapshot job, canonical aliases and cities, a single reporting namespace,
   durable checkpoints, and scoped ingestion credentials. Reconcile known event
   totals/refunds before enabling private ticket maps.
4. **Audience pilot:** add consented coarse Flow collection or authorized artist
   report ingestion. Connect provider-specific OAuth/imports according to actual
   entitlement; keep listeners, streams and views distinct.
5. **Native beta:** test the verified build on physical
   devices; validate host account linking, stale overlays, location permissions,
   accessibility, performance and battery use. Define the Android rollout.
6. **Broader intelligence:** expand canonical markets, add competition and
   routing costs, backtest forecasts, and enable presence only after the complete
   consent, retention and privacy release gate.

At scale, configure a managed or self-hosted basemap and appropriate licensing,
monitoring and rate controls. The review's community raster endpoint is not an
unlimited commercial service assumption. Nine fixed pilot cities, bounded
queries and a conservative model are the initial implementation, not a claim
of worldwide complete coverage or real-time predictive accuracy.

For the detailed product plan, architecture, phase gates and official provider
references, see [HEAT_PLATFORM_MASTER_PLAN.md](HEAT_PLATFORM_MASTER_PLAN.md).
