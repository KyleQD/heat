# HEAT platform master plan

**Decision date:** December 4, 2026

**Product:** HEAT, the geographic intelligence application and shared map capability for Flow and Tourify

**Implementation home:** `KyleQD/heat`

**Principle:** Every useful map answer should identify what was measured, where, when, from which source, for whom it is authorized, and how much confidence it deserves.

## 1. Product definition

HEAT helps people decide where to go, where to perform, where to invest attention,
and where an event or audience is gaining momentum. It is a standalone mobile
experience and a common map/data service used by Flow and Tourify. Those surfaces
share geographic definitions and analytics; their permissions and presentation
reflect the task at hand.

| Surface | Primary user question | Result |
| --- | --- | --- |
| HEAT consumer app | What is happening near me, tonight, or where I am going? | Public event hotspots, details, saved interest, directions, and visible evidence quality. |
| Flow Discover | What is interesting in this area? | Compact public event map, expandable to HEAT, coordinated with discovery filters. |
| Flow artist tools | Where is my audience and which markets are growing? | Authorized listener, stream, engagement, and regional reports. |
| Tourify artist/tour tools | Which cities should this artist play next? | Market comparisons, audience and ticket signals, shortlist, and eventually a feasible itinerary. |
| Tourify venue/organizer tools | Which events are building demand and how are my markets performing? | Private sales pace, capacity, scans, regional comparisons, and later calibrated projections. |
| Operations | Are sources current, complete, and trustworthy? | Connector health, coverage, quality, provenance, retention, and model-version controls. |

HEAT is a decision layer, not a public database of individual movements. Exact
public venue/event locations are useful and intentional. Individual device
coordinates, purchase addresses, and listening histories do not belong in a
public hotspot response.

## 2. Map layers and interpretation

Each layer needs its own metric, units, palette, time semantics, and access rule.
Different signals must not be disguised as one universal measure of popularity.

| Layer | Question | Evidence | Access and presentation |
| --- | --- | --- | --- |
| Event activity | What is happening and attracting interest here? | Published event locations; measured saves, event engagement and existing HEAT score. | Public. Exact public event points; activity is not attendance. Amber/orange. |
| Ticket demand | Where are my events selling? | Authorized net ticket quantities, disjoint sales windows, latest capacity, and later order-level conversion. | Private organization/artist scope. Coral. Refund corrections replace the old aggregate. |
| Audience | Where are my reported listener cohorts? | A qualifying source-reported listener cohort; streams and views remain separate supporting metrics. | Private artist scope. Violet. Streams/views alone do not create listener markers, and audiences are not summed across providers or time. |
| Momentum | Which markets are gaining pace? | Current and preceding windows with the same source/subject and comparable measurement coverage. | Private. Pink. Missing baseline remains unavailable; change from zero is not infinite growth. |
| Tour potential | Where should I consider touring? | Version 2 requires audience, ticket and interest components with comparable evidence; partial metrics remain inspectable but the composite abstains. | Private. Gold. Planning index, not an attendance/sellout probability. |
| Community activity | Which broad areas have activity from participating people? | Consented aggregate presence or verified attendance, released only above threshold. | Private pilot. Teal. Fixed areas/time buckets; never individual pins or travel trails. |

The first release has 24-hour, 7-day, and 30-day reporting durations. Events look
forward; analytics use completed measured periods. For additive metrics, disjoint
source windows within the lookback can be added, with partial coverage disclosed.
A source report exactly matching the selected duration remains eligible when its
end falls inside that lookback, even if publication lag puts its start before the
rolling cutoff. For example, a complete daily report ending at midnight remains
usable later that day. The latest eligible complete report replaces overlapping
shorter reports for the same source and subject; a partial tail is not added to
extend it. Larger weekly/monthly cohorts are never prorated into daily counts.

Map points expose optional `periodStart` and `periodEnd` for actual measured
bounds, separately from `observedAt` (the supporting report timestamp) and
`generatedAt` (response calculation time). For a multi-component opportunity index,
those bounds describe the outer extent of contributing evidence; they do not
assert continuous coverage or a deduplicated audience. Show these dates and any
partial/completed-window explanation. Trends still require the same source mix,
subject scope and measured coverage shifted by exactly the requested duration.
Public event points use forward schedule semantics and may omit measured bounds.

Presence shows the latest qualifying completed UTC-hour snapshot, with a two-hour
freshness limit independent of the selected longer reporting duration. Precise
calendar/date filters, genre and category filters should extend this contract
after the shared pipeline is live.

### Additional useful layers

Venue supply and capacity, competing events, verified work opportunities,
storefront demand, travel time, weather, transportation disruptions, accommodation
cost, and local economic/event calendars are useful follow-ons. Each must have
a clear decision it improves, an available licensed source, explicit freshness,
and a defined owner. Avoid adding a layer only because data can be collected.

## 3. Existing foundation and source reality

The HEAT repository already contains a Fastify TypeScript API, PostGIS schema,
native SwiftUI/MapKit app, event identity/resolution, Ticketmaster ingestion,
stars, route handoffs, heat calculation, workers, and operational runbooks.
This implementation extends those modules instead of replacing their contracts.

The Flow repository revision audited during this work is
`08347d600da934626c02af88d0c1e67efdcfe52d` (November 28, 2026). Its current
published source provides these integration points:

| Concern | Existing source | Required integration |
| --- | --- | --- |
| Discover UI | `components/discover/discover-page-client.tsx` | Mount the compact public HEAT widget near the discovery masthead/spotlight. |
| Event aggregation | `app/api/events/discover/route.ts` | Preserve `events`, `events_v2`, and `artist_events` namespaces and canonical promotion links. Build a cursor-based exporter rather than scraping the bounded consumer feed. |
| Public visibility | `lib/events/event-primitives.ts`, `lib/artist/artist-event-visibility.ts` | Reuse lifecycle/publication checks before export. |
| Geographic resolution | `lib/geo/*`, `geo_places`, aliases/external references | Resolve canonical places with confidence. A city center is not an exact venue. |
| Ticket source | `ticket_sales`, event capacity | Authorized snapshots with completed/refunded/pending distinctions and correction handling. |
| Native listening | `music_plays`, `music_engagement_events` | Add permitted coarse geographic aggregation. Existing records are not already a listener-city feed. |

More recent changes discussed in prior work are not present on that audited Flow
main revision. Do not replace the user's newer local build with the older source.
The integration adapter is supplied without pretending that production Flow is
already connected.

## 4. Architecture

```mermaid
flowchart TD
  A["Flow and Tourify data"] --> C["Authorized ingestion adapters"]
  B["External providers and artist reports"] --> C
  C --> D["Canonical events and aggregate observations"]
  D --> E["Access, aggregation, quality, scoring"]
  E --> F["Versioned HEAT map API"]
  F --> G["HEAT mobile and web"]
  F --> H["Flow and Tourify widgets"]
```

Keep raw source records in their existing restricted systems. Send normalized,
owner-authorized aggregates or published event records into HEAT. Connector
credentials remain server-side and are bound to source, workspace, subject type,
and subject allowlist. Browser-selected workspace identifiers never grant access.

### Shared packages

- `@heat/intelligence`: layer registry, geography definitions, contracts,
  deterministic aggregation/scoring, evidence semantics, and isolated sample data.
- `@heat/widget`: query validation, embed URL construction, mount/update/destroy,
  and an authenticated same-origin map client without a React runtime dependency.
- `apps/api/src/modules/intelligence`: bounded public maps, private workspace
  queries, connector ingest, source metadata, correction receipts, and role isolation.
- `apps/web`: map-first responsive experience with MapLibre and a compatible 2D
  fallback, tour shortlist, saved view settings, provenance, and widget themes.
- `apps/ios`: native layer selection, shared-contract transport/models, evidence
  sheet, and private map overlay integration while retaining current consumer flows.
- `integrations/flow`: optional React wrapper, verified host proxy, and trusted
  upstream bridge. Host authentication/account linkage must be supplied explicitly.

### Storage model

Migration `0023_heat_intelligence.sql` adds canonical pilot cities, workspaces,
memberships, current aggregate observations, immutable ingestion receipts, indexes,
grants, and forced row-level policies. A normalized observation contains:

```text
workspace, source, source record/revision,
subject type + subject ID, canonical geography,
metric + value, period start/end, observed time,
sample size, evidence classification
```

The current private registry covers nine US pilot markets. Expand it by importing
verified canonical places from Flow's geography foundation and adding indexed
region/cell geometry, not by silently accepting arbitrary individual coordinates.

A natural aggregate key includes workspace, source, metric, subject namespace/ID,
geography and exact measurement window. Later corrections replace current values.
Old receipts preserve content hashes so replaying an old revision cannot restore
superseded totals. A conflicting batch rolls back atomically.

## 5. Data acquisition roadmap

| Source | Realistic input | Connection requirement | Delivery status |
| --- | --- | --- | --- |
| Flow | Published events/venues, authorized engagement, future coarse listening/presence | Verified host identity and aggregate collection | Shared intake and host adapter implemented; production connection pending. |
| Tourify | Net sales, capacity, refunds, verified scans | Organizer/event ownership and server credential | Aggregate intake and ticket bridge implemented; production connection pending. |
| Ticketmaster | Event, performer, venue, time and status metadata | Discovery API key | Existing provider ingestion retained. Discovery `sales` represents on-sale dates, not actual tickets sold. |
| Eventbrite | Organizer-owned orders/events and sales data | Owner OAuth/token and API entitlement | Source definition/intake available; provider-specific OAuth ingestion remains. |
| YouTube Analytics | Owner-authorized views/watch time by geographic dimension | Channel/content-owner OAuth | Distinct views metric defined; OAuth/report connector remains. |
| Apple Music | Aggregated artist/provider listening reports | Artist report or eligible iTunes Connect Music Analytics API access | Import/source contract defined; entitlement and connector remain. |
| Spotify | Artist-owned audience reports where available | Artist authorization/report or partner access | Import contract defined; ordinary Web API listener-city access is not assumed. |
| Audius | Catalog/streams; possible listener-city aggregates | Capability/response/auth/freshness verification | Source defined; geography connector remains unverified. |
| Basemaps | Roads, places and geographic context | Correct provider license, attribution and scale configuration | Vector and compatible raster map paths implemented. |

Public event supply is useful, but it cannot prove private ticket-sales velocity.
Do not scrape artist dashboards, infer listeners from self-written profile cities,
or invent provider access from catalog API availability.

## 6. Intelligence model

Preserve three independent ideas: activity score, confidence, and attendance.
The existing event engine's Expected/Intent/Presence/Momentum model stays intact.
The new cross-market model is separate and explicitly versioned.

### V1 calculation

Counts use bounded logarithmic normalization against fixed metric/period anchors:

```text
normalized_signal = clamp(100 * log(1 + measured_value)
                              / log(1 + fixed_reference), 0, 100)
```

This avoids a stadium-scale count flattening smaller signals and prevents the
same city changing score simply because the viewport moved. Benchmarks are
product configuration, not learned or calibrated promises of commercial results.

Opportunity combines available independent components using documented weights
in the shared engine. At least two signal families are needed. Unknown components
remain missing, and the explanation names the evidence that actually contributed.
Do not add audience, views, streams and purchases as if they were the same unit.
Listeners, streams and views belong to one audience family; having both streams
and views does not satisfy the two-family requirement.

For unique cohorts, select and identify a report instead of manufacturing a
cross-provider or cross-period union. For flows such as sales, sum only valid
disjoint windows within the selected subject namespace and honor the complete-report
rule above. The adapters must use canonical subject identity and must not emit a
cumulative lifetime total as new daily activity. Do not combine an artist-level
rollup with that same artist's event-level breakdown. Untyped mixed-namespace
input is refused rather than presented as a workspace total.

Capacity uses the latest snapshot per canonical subject across repeated providers,
then adds distinct selected subjects in the same reporting namespace. It is never
summed across time. If sales and capacity describe different subjects, their
values do not support a sell-through percentage. Audience and presence summaries
remain nonadditive: a largest reported cohort may be highlighted, but a combined
unique-person total is unavailable. Missing values remain unavailable, while an
explicitly measured zero ticket count remains zero.

### Forecasts and tour decisions

The implemented pace helper requires at least three complete consecutive current
days, returns a bounded current-pace scenario, and respects capacity. It does
not estimate a calibrated sellout probability. It is a helper, not a claimed live
forecast product in the review UI.

Later forecasting requires historical demand trajectories, refund-adjusted sales,
event lead time, capacity, comparable events, genre/price context, holdout tests,
calibration and confidence ranges. Track prediction date and model version so
forecasts can be compared with actual outcomes without future-data leakage.

Tour potential should then add historical audience-to-ticket conversion, venue
fit, available dates, competing shows, routing cost and budget. The implemented
shortlist connects selected cities with a labeled straight-line route sketch;
road routing, scheduling optimization and profit estimates remain separate work.

## 7. Identity and privacy

Flow remains the intended universal user identity. Production HEAT maps must
receive those account rights through a verified server linkage; the supplied
proxy and API boundaries support that design, but production account linkage is
not yet connected. A public anonymous HEAT session is not entitled to private
artist or organizer analytics.

Private requests require an authenticated HEAT user, active workspace membership,
and an explicit subject namespace. The host proxy additionally verifies the Flow
session and current analytics permission. It forwards a vault-stored per-member
HEAT session, never a global owner token. Production account-linking UI/exchange
is a connection gate, not an endpoint invented in this implementation.

Location rules:

1. Near-me map centering processes device location transiently and locally.
2. Presence participation is a separate explicit choice with revocation and retention.
3. Private observations reference approved city/area IDs, not arbitrary GPS coordinates.
4. Audience cohorts below 20 and presence/verified-attendance cohorts below 50 are
   withheld before aggregation, including when used as supporting context.
5. Presence uses exactly one completed UTC hour; its freshness threshold remains
   short even when a 30-day analytic window is selected.
6. Public maps never return identities, emails, order addresses, device paths,
   provider credentials, or private workspace totals.

These thresholds are engineering defaults. They are not a proof against all
re-identification. Before public aggregate presence, assess fixed-cell/time releases,
anti-differencing controls, sensitive-place exclusions, retention and deletion.
The aggregate schema and thresholded map path do not establish a live presence
collection system. Consent, upstream collection, revocation, retention and deletion
must be connected before real device-derived presence is activated.

## 8. User experience and visual system

HEAT uses a dark map canvas, ember identity, deliberate layers, and restrained
controls. Color identifies the selected data type and its intensity; confidence
and freshness have text labels so color is never the sole explanation.

The default screen includes search, layer selection, time window, heat legend,
map controls, and a ranked accessible location list. Selection explains the
underlying counts, sources, confidence, and changes. A missing connection is a
useful explicit state; it never falls back to unmarked fixtures.

On mobile, the map stays primary and the location list is a bottom/overlay surface.
The native app retains event selection, stars, directions, and creation. Web
supports a mobile app-like manifest; Android native delivery is a later gate.
GitHub macOS CI has validated the native Swift core, simulator app build,
app-scheme tests and staging archive; the implementation report records evidence.
Physical-device/product testing and App Store distribution remain release gates.
The web manifest does not constitute an Android native application.

Widgets reuse the same map contract. Flow uses softer sky-blue presentation;
Tourify uses its dark purple tools identity; HEAT retains ember. Public widgets
can run on a separate origin. Private live widgets use a same-origin authenticated
host/proxy and never encode secrets in an iframe URL.

## 9. Scale and operations

The first release is a bounded pilot, not a claim of unlimited global coverage.
Existing PostGIS event queries and new indexed private aggregates are viewport/time
bounded. Public event responses expose truncation at the zoom-dependent cap. Avoid
loading every event or every listening record into a widget.

Grow through these steps:

- Cursor-based upstream exports, idempotent event deliveries, and watermark/backfill jobs.
- Canonical event/venue identity resolution and recorded source relationships.
- Fixed spatial cells/time buckets and materialized aggregates for dense data.
- Regional/vector tiles when bounded GeoJSON no longer meets measured budgets.
- Per-source freshness/error/lag dashboards and kill switches; stale evidence remains visible.
- Tenant-aware caching only after permission-safe cache keys and invalidation are verified.
- Model registry with immutable snapshots, input fingerprints, shadow mode and rollback.
- Retention policies for observations and receipts; aggregate recomputation after corrections.

Measure p95/p99 query latency, viewport payload size, frame rate/interaction latency,
ingestion lag, duplicate rate, unresolved geographies, source coverage, suppressed
cells and forecast calibration. Set production performance targets from pilot
traffic and real device measurement rather than presenting untested SLOs as achieved.

## 10. Delivery phases and acceptance gates

| Phase | Work | Completion gate | Status after this implementation |
| --- | --- | --- | --- |
| Foundation | Shared registry/contracts, ingestion, corrections, authorization, new data schema | Deterministic scoring, isolated workspaces, retries/corrections and migrations verified | Implemented; validation recorded in implementation report. |
| Review experience | Responsive web map, six layers, explanations, shortlist, saved views, source transparency and embeds | Usable map/list interactions, honest demo/live state, compatible renderer | Implemented and browser-reviewed. |
| Native extension | iOS layer selection, contracts, overlays, evidence, private connection states | Build and simulator tests on macOS/Xcode plus real device checks | Core tests, simulator build, app-scheme tests and archive verified in CI; physical-device acceptance remains. |
| First-party activation | Production migration, runtime role separation, identity linkage, host proxy/widget insertion, ticket exporter | One authorized artist/organizer workspace end to end; no cross-workspace access | Connection/deployment work remains; no production mutation was attempted. |
| External sources | Ticketmaster activation, Eventbrite orders, authorized music/video reports/imports | Credentials/entitlements, correct metric mappings, freshness, backfills and errors verified | Existing Ticketmaster adapter retained; additional connector execution remains. |
| Prediction and tour operations | Calibrated forecasts, venue/date fit, road itinerary, budget and routing optimization | Historical backtests and actual organizer/artist workflows | Planned; v1 exposes explainable evidence and shortlist only. |
| Broader mobile and scale | Android, expanded regions, spatial tiles, public aggregate presence if approved | Native QA, source rights, capacity/cost validation and privacy release review | Planned. |

The immediate activation order is: complete native acceptance, establish the shared
identity link, provision the private schema/roles in the selected environment,
connect one Tourify ticket source, install one Flow public widget, connect one
authorized artist audience report, then expand sources and predictive capability.

## 11. Primary references

- MapLibre weighted heatmap example: https://maplibre.org/maplibre-gl-js/docs/examples/create-a-heatmap-layer/
- Leaflet stable API: https://leafletjs.com/reference-1.9.4.html
- OpenFreeMap styles and setup: https://openfreemap.org/quick_start/
- OpenStreetMap tile policy: https://operations.osmfoundation.org/policies/tiles/
- Ticketmaster Discovery: https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/
- Eventbrite API: https://www.eventbrite.com/platform/new/api
- YouTube owner analytics: https://developers.google.com/youtube/analytics/channel_reports
- Apple Music Analytics API: https://itunespartner.apple.com/music/support/5241-music-analytics-api
- Spotify artist analytics: https://artists.spotify.com/en/analytics
- Spotify data exports: https://support.spotify.com/us/artists/article/exporting-data/
- Audius discovery API: https://discoveryprovider.audius.co/v1/

The earlier HEAT signal catalog, scoring/confidence, heat-engine, rendering and
threat-model specifications were reviewed and preserved where compatible with
the expanded scope. The user's current broader product definition supersedes
the historical Las Vegas-only, Now/Tonight-only pilot scope.
