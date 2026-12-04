# HEAT web and embeddable map

A map-first React/Vite client of `@heat/intelligence`, the HEAT API and the
canonical `@heat/widget` view contract. It supports three tasks over the same
engine: **Discover**, **Audience & markets**, and **Event performance**.
Task-specific controls keep public event discovery separate from authorized
artist/organizer analytics. The header exposes task, mode and selected scope.

## Run and verify

From the repository root:

```sh
npm ci
VITE_HEAT_DEMO=true npm run dev
npm run test --workspace @heat/web
npm run build:web
```

Sample mode must be explicit (`VITE_HEAT_DEMO=true` or `?mode=demo`). Live errors
never become fixture data. Sample event logistics, sources and exports are
labeled illustrative. The Vite development proxy forwards `/v1` to local HEAT
on port 8787. The production host must configure its same-origin gateway and
identity linkage; credentials must never be placed in a `VITE_` variable, URL,
saved view or widget message.

## Host and source context

For a Next host mounted at `/heat/`, use the reproducible package command
`node scripts/host-package.mjs --output ../heat-host-package`. It sets Vite's
asset base, scopes the web manifest and checks emitted references; setting only
the API URL on an ordinary root build does not establish a working subpath.
The package includes a read-only installation planner and a small `/heat`
entry route. See `integrations/flow/packaging/README.md` for the exact source
manifest, conflict handling and activation requirements.

Build the host bundle with `VITE_HEAT_API_BASE=/api/heat` for the complete
same-origin gateway described in `integrations/flow`. The gateway covers map,
workspaces, source health/operations, geography search, public event details
and stars. `VITE_HEAT_MAP_ENDPOINT` is a map-only compatibility override; it does
not configure the remaining endpoints.

`VITE_HEAT_HOST_SIGN_IN_URL` points to the trusted account-connection page,
for example `/heat/connect`. `VITE_HEAT_SOURCE_SETTINGS_URL` may point to a
real source-settings workflow. Both accept safe HTTPS destinations or
same-origin relative paths. Missing configuration produces explicit setup
guidance rather than a simulated login or connection.

Workspace and subject choices come from the verified directory endpoint.
Private rendering, plans and exports require current membership and a typed
scope. Focus revalidation hides/clears private cached evidence until the
directory verifies access again. A changed identity, rejected request or
missing membership clears private selection, comparisons and source state.
Private persisted plans and views are bound to the verified user ID as well
as workspace/subject; sample plans contain no private account references.

Source cards distinguish configured, syncing, connected, partial, expired,
error and revoked states from selected-evidence freshness. Last attempt,
successful sync and source watermark are separate. Owners/editors can request
a host sync; the UI reports a queued request, not a completed job. Only owners
can disconnect a source, through a confirmation and server-authorized delete.
Account unlinking takes place in the real host account workflow.

## User workflows

- **Discover:** choose a supported city and upcoming period, inspect structured
  local date/time precision, venue, status and current event details, save an
  event and follow an authoritative ticket destination or directions. Pending
  logistics review is surfaced before travel/purchase actions. Raw JSON API
  detail endpoints are fetched internally and never presented as organizer
  websites. A device-only save is labeled as such; account stars are synchronized
  using the existing authenticated `PUT`/`DELETE` surface only after a verified
  host session. Past/out-of-query saved listings remain inspectable with an
  unavailable index and independently refreshed event detail.
- **Audience & markets:** choose an authorized artist/market, inspect actual
  measured intervals and complete evidence, compare up to five cities, and add
  ordered cities to a durable plan. Incompatible definitions, intervals,
  coverage or component sets are not silently ranked together.
- **Event performance:** choose an event, venue, or explicit workspace-wide
  event/venue report. Ticket units retain their source definition; an order
  creation cohort is distinct from completed-payment velocity. Exports and
  source health support an evidence-backed operational review.

“Go to a city” searches the managed public geography registry. Sample mode,
or a failed registry request, can expose the bundled pilot city list with an
explicit label. It does not pretend to be a global geocoder. “Filter these
results” only filters the loaded response. Camera bounds and last requested
result bounds remain distinct; panning/location centering exposes **Update
this area**. Unsupported coverage, withheld samples and missing evidence do
not imply measured zero.

## Durable view, plan and export contracts

The SDK's `HeatViewState` v2 is the single serialized view contract. It includes
task, section, layer, period, mode, theme, camera bounds/zoom, independent query
bounds, result filter, confidence filter, selected record and safe subject
references. Meaningful navigation uses browser history; camera changes replace
the current entry. Contextual evidence opens a dialog without unmounting the map.
Saved views restore that state; reset removes stale bounds from the URL.

Public sharing removes private references. A private-layer public share becomes
an explicitly labeled display preset requiring the recipient's own authorized
scope. Workspace sharing preserves identifiers but never grants access. Both
carry settings rather than analytics or credentials. Embedded capability flags
are projected separately from the canonical view and preserve an explicitly
granted host location capability.

Plans persist up to eight city records independently of the current query.
They retain order, notes, desired dates and optional user-supplied venue/budget/
distance constraints. Missing current evidence remains an explicit unresolved
stop. Plans are reopenable from Saved. Stored city stops do not persist private
metric values; exports may include the current authorized evidence. A ninth
stop gives limit feedback. The route is a straight-line sketch, not a road route,
travel-time calculation or cost estimate. Direct Tourify plan creation remains
unavailable until a real downstream write contract is configured; JSON/CSV
are the functioning handoff.

Observation export recomputes summary for the exact filtered points, removes
dangling comparison/source references, preserves complete measurement and
provenance, and labels full-query coverage separately. Listener/presence cohorts
and unlike ticket definitions are never added into a fabricated combined total.
CSV includes scope, filter basis, intervals and sources, with spreadsheet formula
injection neutralized. Comparison CSV declares explicit selected-market scope.
Plan export is separate and always contains every stop in order, including
unavailable evidence and unverified logistics.

## Rendering, layout and accessibility

HEAT uses obsidian surfaces with restrained ember accents; Flow uses complete
light sky-blue surfaces; Tourify uses complete purple surfaces. Layer names and
colors remain the shared registry semantics in every theme. Regular controls
and decision text are readable at 14 px or greater, explanatory prose at 16 px,
and compact secondary information at 12 px. Primary mobile actions target 44 px.

MapLibre renders a zoom-dependent **relative event activity density** field;
individual fixed scores are separate evidence. Private city/metro reports use
fixed index rings that do not claim neighborhood coverage. Zero and missing
scores remain neutral, selectable markers without active heat. Low-confidence
and stale evidence have additional non-color text/marker cues.

The lazy compatible Leaflet renderer uses approximate overlapping event halos
and the same fixed city rings. Its legend states those different semantics.
The renderer uses spatial clustering, selected-point isolation, bounded
single-line labels and collision suppression. Map layers have their own
stacking context so their panes cannot cover UI controls. All records remain
reachable through a 50-row paged accessible list, including clustered records.

Mobile map and results are explicit alternate views. Hidden map controls are
hidden and inert; opening results focuses its heading, selecting a row focuses
detail, and closing detail restores the same row. Active/expanded navigation,
live result counts, native dialog focus and reduced-motion behavior are present.
Mobile has the same Save current view workflow as desktop.

`embed=1&size=compact` is a real 360 px height budget, with an internally scrolling
evidence panel and an **Expand** action. At narrow widths it switches between
map and results. The height includes header, selected layer/period, scope,
legend and critical-evidence status. Unsupported geolocation is hidden by
default. Explicitly granted `allowLocation=1` survives view round-trips but
still depends on host permissions and browser consent. Centering never enrolls
someone in presence collection. `size=full` retains the broader interface.

## Behavioral and performance checks

The web suite covers view/capability round-trips, resetting bounds, verified
identity/membership isolation, independent plan persistence and limits,
incompatible comparisons, consistent filtered exports, event date precision,
complete caveats, safe destinations, and zero/missing rendering semantics.

Deterministic 100/500/2,000-event fixtures verify every ID survives clustering,
selected records remain individually selectable, regional clusters stay
bounded, and label candidates are capped at 60 for WebGL and 12 for the
compatible renderer before collision suppression. The CPU-only preparation
probe uses 30 warmed iterations and a 75 ms p 95 budget. One isolated worker run
measured 0.256 ms /0.510 ms /2.220 ms for 100/500/2,000 points; concurrent build loads
can vary. These measurements cover clustering, label selection and weights,
not browser paint, GPU frame time, memory or real mobile-device performance.
Those remain separate measured release checks.

The default review basemaps require network access and visible attribution.
The fallback does not prefetch or cache OSM tiles for offline use. Production
must configure a suitable managed/self-hosted tile service and its terms.
The web manifest supports an app-like surface; this client is not an offline
data cache or background location collector. Native iOS remains in `apps/ios`.
