# HEAT web and embeddable map

A responsive React/Vite client of `@heat/intelligence` and the HEAT API. The
map is the primary surface. It offers six layers, evidence details, typed
workspace scope, fixed intensity scales, tour shortlists, device-local saved
views, source status, JSON export, and Flow/Tourify widget themes.

## Run

From the repository root:

```sh
npm ci
VITE_HEAT_DEMO=true npm run dev
VITE_HEAT_DEMO=true npm run build:web
```

Demo must be explicit. Without `VITE_HEAT_DEMO=true` or `?mode=demo`, the app
requests the live API and displays connection/permission/empty states when
needed. Live failures never become sample data. Sample exports include mode
and source provenance. Fixtures use a fixed reference timestamp for repeatable
review; they are not observations of named cities, artists, or venues.

The Vite development proxy forwards `/v1` to local HEAT on port 8787. Production
should reverse-proxy the API or set the public map endpoint at build time.
Copy `.env.example` for supported public settings. All `VITE_` values are
browser-visible, so no private API key or session token belongs in them.

## Host integration

Standalone public event maps use `/v1/intelligence/map`. Host private widgets
inside the same application origin and build with
`VITE_HEAT_MAP_ENDPOINT=/api/heat/map`. The host server must implement the
verified-session/membership proxy in `integrations/flow`; browser-selected
workspace IDs do not grant permission. Use the SDK to validate widget options.

```text
?embed=1&theme=flow&layer=events&period=7d&mode=demo
?embed=1&theme=tourify&layer=listeners&period=30d&mode=demo
```

Optional `bbox=west,south,east,north` and `zoom=0..22` control the initial map
viewport as well as the live query. With both set, zoom centers on the bbox;
without zoom, the camera fits the bbox even when no observations are returned.

Private live links additionally need a verified workspace and subject type.
Never include credentials in a URL. Share-view links remove private selection
identifiers. The query string is display state, not an authorization mechanism.

## Rendering and accessibility

MapLibre renders vector maps and weighted heat fields when WebGL2 is available.
A lazy-loaded Leaflet renderer preserves real geography, hotspot selection,
pan/zoom, heat toggling, and the route sketch in browsers without WebGL2.
Both use the same dataset. Unknown scores remain markers without a heat value.
Every marker is also available in an accessible ranked list. The map resizes
with its parent, and mobile uses a list overlay with a persistent return control.

The fallback uses standard OSM tiles only as the initial review configuration,
with visible attribution, no prefetch/offline download, and bounded viewport
loading. A managed or self-hosted tile endpoint is a release configuration
decision. Do not assume the community endpoint is an unlimited commercial SLA.

The manifest supports an app-like mobile web surface. There is no offline
cache or background location service. The native SwiftUI app lives in `apps/ios`;
an Android application is a later rollout, not claimed by this web build.

## Interpretation

- Events look forward over the selected period; private analytics use compatible
  completed source windows looking backward. The evidence panel shows actual
  measured dates; an opportunity index shows outer contributing evidence bounds.
- Listener and presence cohorts are not summed into a purported unique total.
- Tour opportunity is an explainable planning index, not a calibrated sales forecast.
- The tour line connects chosen markets in order using geographic distance;
  it is not a road route, routing optimizer, or travel-time estimate.
- Saved views contain display settings only and are local to the device.
- "Near me" centers the local map; it does not enroll someone in presence sharing.
