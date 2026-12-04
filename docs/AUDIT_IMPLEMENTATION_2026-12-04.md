# HEAT audit implementation

**Date:** December 4, 2026

**Repository:** `KyleQD/heat`

**Branch:** `feat/heat-intelligence-platform`

**Review:** https://github.com/KyleQD/heat/pull/4

This implementation addresses the 34 recommendations from the HEAT product and
source audit. It updates the web app, native iOS app, shared measurement engine,
database/API, widget SDK and Flow/Tourify integration boundary. The machine-readable
acceptance register is [audit/implementation-status.json](audit/implementation-status.json).

The source changes and verification are distinct from production activation.
The review application continues to label its sample data explicitly. This change
does not invent source access, workspace grants, payment histories, provider
geography, successful production syncs, or a calibrated prediction model.

For the subsequent runtime, database and host-packaging work, see
[activation continuation](ACTIVATION_CONTINUATION_2026-12-04.md). That report also
records the remaining authoritative-host and live-source activation evidence.

## What changed across the requested categories

| Category | Delivered behavior |
| --- | --- |
| UX/UI | Task presets, visible data/scope context, full evidence details, useful empty/error states, permission-aware source actions, and save/share/export dialogs. |
| User flow | Event discovery to details/save/directions; audience inspection to comparison and an ordered plan; saved-view restoration; verified workspace connection and recovery. |
| Quality | Stable event recomputation, provider reconciliation, explicit uncertainty, regression fixtures, actual restricted-role Postgres tests, and independent identity/UI reviews. |
| Functionality | Persistent plans and constraints, complete exports, source health and sync requests, correction/withdrawal ingestion, account linking, typed recovery, native market detail/actions. |
| Visual appeal | HEAT, Flow and Tourify surface tokens with consistent layer meanings; clearer type hierarchy; neutral zero/missing values and visible low-quality/stale evidence. |
| Organization | Shared view and error contracts; separate plan/export/map models; extracted evidence, connection and place-search components; dedicated identity and operations modules. |
| Layout design | Responsive map/results switch, dedicated 360px widget layout, accessible dialogs, controlled label density and short-screen controls. |
| Navigation | Browser history and selected-location restoration, Map/Plan/Saved/Sources destinations, contextual back actions, and capability-aware widget expansion. |
| Data sets | Versioned metric definitions, provenance and comparison groups; managed geography; source coverage/health; canonical inventory reconciliation; forecasting evaluation and abstention. |

## Measurement correctness

### Stable event scores and real event logistics

The event engine now separates a provider/source attendance prior from calculated
attendance bounds. Re-running unchanged input no longer feeds the previous model
output back into the next prediction. The model identifies itself as
`heat-v0.2-source-prior`. Migration 0024 retires the affected old estimates. The
bounded `heat_model_refresh` worker repopulates scheduled, exact-time listings in
the upcoming 30 days and catches later source changes, up to 200 listings every
five minutes. Its first pass runs five seconds after worker startup.

Provider refreshes update canonical schedule and venue/geography together when
the source owns those fields. An explicit local logistics override records a
reviewable provider proposal rather than silently overwriting the override.
Unknown start times remain nullable; a known local date and time precision stay
available for date-only events. The app can say “time to be announced” without
inventing a midnight or UTC start time.

### Comparable markets and ticket totals

The shared model is now `heat-intelligence-v2.0.0`. Every metric can carry a
definition, coverage identity, actual measurement bounds, observation/sync times
and model provenance. A market is only eligible for a shared ranking when its
definitions, intervals, source coverage and required components are comparable.
Mixed reports remain inspectable; they do not produce an unsupported “strongest
market” claim. Selecting a compatible subset still permits a comparison; an
unrelated market with a different measurement window does not invalidate it.

Provider totals describing the same canonical ticket inventory reconcile instead
of adding merely because their provider IDs differ. Separately provisioned,
non-overlapping inventory allocations can be added under their explicit contract.
The native ticket bridge declares `net-paid-orders-created-v1`: current net paid
quantities grouped by the original order-creation day. That definition is not
payment-completion velocity. Refund and status revisions replace the original
window; remapping can withdraw the old natural key and create its replacement
atomically, with immutable retry receipts.

The opportunity model requires the defined audience, ticket and interest
components. Missing a component no longer promotes a market by changing the
denominator. Its raw available metrics remain visible while the composite
abstains. Zero is a measured value; missing/suppressed evidence is not zero.

### Freshness, coverage and operations

Source observation, successful synchronization and score calculation are separate
timestamps. Recalculating a score does not make a provider observation fresh.
Dataset source freshness follows the observations actually selected for the map,
so a new unrelated report cannot conceal old evidence.

The database geography registry supports reviewed cities/metros beyond the nine
sample markets. Search distinguishes moving to a supported place from filtering
already loaded results. Unsupported geography, no data, suppressed data, partial
coverage and measured zero have explicit meanings.

Source operations record configured/connected/syncing/partial/expired/error/revoked
states, watermarks, immutable completed run outcomes and reconciliation counts.
A requested sync stays pending until the host exporter reports its real outcome.
A successful aggregate delivery alone does not claim a complete successful sync.

## User journeys and durable state

Version 2 views preserve task, layer, period, data mode, map camera, queried area,
result filter, confidence filter, selected item and appropriate scope references.
Saved views remain device-local. Public sharing removes private scope references;
workspace sharing requires access again and grants no permission by itself.

Market plans are independent of the visible map response. Changing layer or
filter does not erase planned stops or strand the plan at its limit. Web plans
have stable stop order, removal/reordering, notes and explicit constraints.
Native plans retain an ordered city shortlist with removal/reordering and JSON
export of those references. Private plans and saved views use the verified
user/workspace/subject namespace. Missing current evidence remains visible as
unavailable when access is still valid. Revocation clears private analytics
responses; confirmed identity or workspace changes also clear the active plan
scope. Native reference-only shortlist export does not contain private metrics.

Web comparison supports two to five candidate markets with definitions, measurement
bounds, component completeness and evidence caveats. Venue availability, travel
costs and other missing logistics are not invented. Ordered JSON/CSV exports are
the implemented handoff; direct Tourify tour creation remains gated on a verified
destination and write-authority contract.

Filtered result exports derive their rows and summary from the same filtered
collection. Plan exports contain the complete ordered plan independently of the
current map layer or result filter. CSV fields are escaped and spreadsheet-formula
prefixes are handled safely.

The event detail flow exposes known schedule/venue information, real configured
ticket/detail/directions links and event saving. A device-local save is described
as local; account synchronization is only claimed after the account request
succeeds. Sample events remain labeled and do not invent a ticket destination.

## Identity and host integration

The former callback-only adapter now has an implemented identity service and a
concrete Next host binding. See
[the host connection guide](../integrations/flow/next-host/README.md).

The Flow/Tourify server validates its real current session and canonical
organization capabilities. A reviewed mapping selects one provisioned HEAT
workspace. The API independently checks an issuer allowlist and database grant,
then issues a per-member one-hour session and bounded membership lease. A
separate `heat_identity_runtime` role can execute only the public identity
functions; ordinary `heat_api` cannot provision membership or invoke them.

The native path uses S256 PKCE and state verification. Its exact callback receives
only a single-use, two-minute code, never a host secret or session token. Code
digests, replay nonces, revocation cutoffs and serialized identity operations live
in Postgres. Revocation prevents previously signed but unused assertions from
restoring access. An independent review found this race in the first version;
the corrected implementation has regression coverage.

The host consent screen binds its form to the verified person, workspace, native
challenge and state. The same-origin gateway rechecks current organization access
on every private request, rejects project-only collaborations from organization
analytics, keeps bearer tokens on the server, and forwards only approved routes.
Rate limits and timeouts preserve their typed recovery behavior.

Native account changes clear personalized event-detail caches and saved-event
state. Generation checks prevent responses started under the previous account
from restoring that account's data after a switch.

## Recommendation register

“Implemented” below refers to source behavior, not to an unperformed live-data,
physical-device or participant acceptance session. External gates are listed
separately after the verification record.

| ID | Recommendation implemented | Principal source |
| --- | --- | --- |
| A01 | Stable event scoring from source priors | API heat engine; migration 0024; recalculation regression |
| A02 | Provider overlap and inventory allocation reconciliation | Shared intelligence engine; ingestion coverage contract |
| A03 | Schedule/venue refresh and local-override review | Provider orchestrator; event logistics review |
| A04 | Nullable start times and local date precision | Event schema/contracts/presenters; native models |
| A05 | Comparable market groups and complete composite requirements | Shared engine/definitions; comparison UI |
| A06 | Observation, sync and calculation freshness separation | Provenance contract; API repository; evidence panels |
| A07 | Atomic withdrawals, corrections and remapping | Ingestion transaction; receipt ledger; ticket bridge |
| A08 | Consistent sample/live event units and time/model metadata | Demo and public datasets; structured event evidence |
| A09 | Explicit order-created ticket cohort definition | Metric registry; ticket bridge and tests |
| A10 | Verified host/native workspace connection and selection | Identity service/migration 0026; Next binding; native PKCE |
| A11 | Task presets, scope and connection context | Web shell/context/source components |
| A12 | Event details and meaningful actions | Web evidence/actions; native event sheet |
| A13 | Place lookup distinct from result filtering and area updates | Place search; managed geography API; map state |
| A14 | Versioned saved/shared/embedded views | Widget view contract; web view model/history |
| A15 | Independent persistent ordered market plans | Web plan model; native IntelligencePlans |
| A16 | Consistent filtered exports and complete plan exports | Shared web export model; plan export |
| A17 | Full evidence, definitions and visible critical caveats | Evidence components; provenance contract; native sheet |
| A18 | Contextual navigation and history | Shell sections; browser state restoration; back controls |
| A19 | Saving available on mobile | Mobile header/action dialog; saved-view screen |
| A20 | Focus management, inert hidden maps and expanded state | Dialog/focus handling; mobile map/results switch |
| A21 | Explicit compact widget height and controls | Widget SDK; 360px responsive layout |
| A22 | Capability-aware embed and expansion | SDK capabilities; context-preserving expansion |
| A23 | Truthful density, neutral zero/missing and renderer parity | Map models; WebGL/compatible/native markers |
| A24 | Narrow layout and discoverable layer controls | Responsive styles; task/layer selectors |
| A25 | Clearer type, contrast, focus and touch controls | Theme tokens; responsive controls and evidence typography |
| A26 | Shared semantic layer colors and brand surfaces | Shared registry; HEAT/Flow/Tourify CSS; native colors |
| A27 | Native structured evidence and market actions | Native intelligence models, selection and plan UI |
| A28 | Typed recoverable errors and shared viewport bounds | Shared limits; SDK/API/native error contracts |
| A29 | Clustering, priority labels and dense-data fixtures | Map model; 100/500/2,000-point tests and CPU benchmark |
| A30 | Managed geography and explicit coverage | Geography registry/migration 0025; API coverage metadata |
| A31 | Source health, synchronization and reconciliation | Operations module; connection/run/request tables |
| A32 | Market comparison and persistent plan constraints | Planning UI/model; ordered JSON/CSV handoff |
| A33 | Forecast evaluation and abstention gates | Offline forecast evaluation/readiness module |
| A34 | Contract modules and behavioral quality gates | Regression suites; web modules; identity review; CI |

## Verification record

The combined local run passed **379 tests**: 170 API, 53 shared intelligence,
119 widget/host/bridge, 29 web behavior, four API contract compatibility and four
configuration tests. The API run includes 12 real intelligence database tests and
11 real identity database tests using restricted runtime roles on isolated
PostgreSQL 17.12/PostGIS 3.5.2. Migration 0026 rollback and reapplication passed.

All TypeScript workspace checks and the web production build passed. The
production dependency audit reported **zero vulnerabilities**. Independent review
covered the identity revocation race, workspace revalidation, account switching,
saved-event synchronization and document claims. `git diff --check` passed.

The four GitHub jobs attached to the implementation commit are the authoritative
release gates: API/shared/web, iOS core build/harness/XCTest, iOS simulator app
build/scheme tests, and unsigned Staging archive/content validation. Their exact
commit and final results are linked from [the pull request](https://github.com/KyleQD/heat/pull/4).
Local TypeScript checks are not evidence that an iOS build passed.

Browser review covers desktop, 320/390px mobile widths and 900×360/390×360 widgets,
including the compatible renderer when WebGL is unavailable. It checks task
navigation, event details, save restoration, plan persistence, filtered exports,
mobile focus isolation, compact controls and brand themes. The actual downloaded
Seattle-only JSON contains one point and a matching recomputed summary. Both
390×360 and 900×360 widgets fit their document bounds without overflow. This is a browser
journey review, not a claim of a physical-device or screen-reader user study.

Dense-data measurements isolate deterministic JavaScript preparation from actual
GPU rendering. The test fixtures enforce point preservation, selected-item
isolation, cluster/label limits and a recorded preparation budget. They do not
claim a measured mobile frame rate or production network latency. The combined
run's 30 warmed samples recorded preparation p95 of 4.983ms for 100 points,
6.263ms for 500 and 13.086ms for 2,000 against a 75ms CPU-only budget; these are
environment-specific observations, not device performance guarantees.

## Activation and evidence gates

1. **Live host activation.** Mount the bounded Next routes in the authoritative
   current Flow/Tourify checkout, serve the same-origin HEAT bundle, configure
   approved issuer/workspace bindings, and run the real-account connect/switch/
   revoke smoke test. No existing Flow checkout was replaced by an older copy.
2. **Authorized data.** Provision actual connector credentials, canonical
   event/artist mapping, complete snapshots and exporter scheduling. Broader
   listener sources and consented presence still depend on permitted coarse
   geography and source-specific access. Source health reports actual outcomes.
3. **Forecast validation.** Obtain authorized payment-completion histories and
   outcomes, run time-separated baseline/segment/interval evaluation and review
   the exact model/horizon. The software abstains until evidence is sufficient;
   synthetic fixtures are not historical calibration.
4. **Device and participant evidence.** Run the documented tasks with visitors,
   artists and organizers, and measure representative physical-device/network
   load, interaction and memory. Automated tests and browser inspection are
   recorded separately from those sessions.

### Migration handling

Migration 0024 adds source evidence/date precision and retires old derived event
estimates. Migration 0025 adds operations, allocation/withdrawal and geography
metadata. Migration 0026 adds the restricted identity broker, replay/cutoff
records and leased memberships. They are verified against isolated local
Postgres/PostGIS; production application is an environment activation step.

Migration 0025 has a semantic rollback boundary: after allocations, revised
definitions or withdrawals are used, an older engine cannot safely interpret the
data. Freeze intake and use a forward repair or restore a matched database and
application checkpoint. A schema rollback alone could revive withdrawn data or
misinterpret allocations.

The identity rollback revokes broker sessions and memberships before removing the
lease policy. It retains the compatible `host` provider discriminator on historical
user rows. Rollback does not fabricate a start time for an event whose time is
unknown or restore retired feedback-prone scores.
