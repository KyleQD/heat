# @heat/widget

One HEAT map contract for the mobile app and Flow / Tourify web surfaces. This
package has no React dependency and exposes:

- `buildHeatEmbedURL(baseURL, options)` — an allowlisted, credential-free URL.
- `mountHeatWidget(container, baseURL, options)` — iframe mount, update and cleanup.
- `createHeatClient()` — same-origin authenticated API proxy client.
- `parseHeatMapQuery` / `serializeHeatMapQuery` — shared strict filter validation.
- `parseHeatView` / `serializeHeatView` — versioned saved-view and URL state.
- `buildShareURL` / `buildExpandURL` — safe public presets or access-gated workspace links.
- `readHeatError` / `HeatClientError` — redacted errors with explicit recovery actions.
- Shared intelligence types from `@heat/intelligence`.

```ts
import { mountHeatWidget } from "@heat/widget";
const widget = mountHeatWidget(container, approvedHeatWebURL, {
  theme: "flow", layer: "events", size: "compact", mode: "live",
});
// Later: widget.update({ theme: "tourify", layer: "events", size: "full" });
// On unmount: widget.destroy();
```

Allowed themes: `heat`, `flow`, `tourify`. Allowed sizes: `compact`, `full`.
Layers: `events`, `tickets`, `listeners`, `momentum`, `opportunity`, `presence`.
Periods: `24h`, `7d`, `30d`. Every private live query requires a `subjectType`;
`subjectId` is optional for reports across all authorized subjects of that type.
Public events reject workspace/subject filters.

Live is the default. Demo must be chosen explicitly and remains labeled in the
web app. Live API clients reject demo responses instead of falling back silently.

Private live iframe hosting must be same-origin, with the host's authenticated
proxy protecting all data. Public events and explicitly selected demo widgets
may be cross-origin. Device location is denied by default. An explicit host
`capabilities: { location: true }` grants only the configured iframe origin; the
user still controls browser permission. Camera and microphone remain denied.
`capabilities: { expand: false }` hides expansion; expansion otherwise opens the
app's own full view, never a query-supplied redirect.
This package never accepts a bearer token, ingestion secret or arbitrary headers.
Credentials belong on the server, not in URLs or component props.

The iframe is a trusted HEAT app, not an HTML sandbox. Permit only your approved
HEAT host in the parent's CSP `frame-src`; deploy an appropriate `frame-ancestors`
policy on the HEAT host. This SDK does not change deployment security headers.

Use the adapter and integration notes in `integrations/flow`. The React example
lives there so framework dependencies do not enter the core SDK.

Run `npm run typecheck --workspace @heat/widget` and
`npm test --workspace @heat/widget` from the monorepo root.

## State, sizing and recovery

Compact embeds reserve **360px minimum height** and support narrow mobile widths.
Full embeds reserve at least 480px. Changing props updates the same iframe and
identical URLs do not reload it. The React adapter shows invalid configuration
as a recoverable error rather than throwing during render.

`HeatViewState` version 2 preserves task, section, layer, period, explicit
live/demo mode, theme, camera `bbox`, separately requested `resultBounds`, zoom,
search, confidence, selection and typed workspace scope. Camera geography may
cover the world. Query bounds are validated against the shared layer limits:
events 45° × 15°, private 100° × 65°, latitude ±85° and zoom 0–22. Unsupported areas yield
an explicit narrowing action rather than silently retaining an old query.

```ts
import { parseHeatView, serializeHeatView, buildShareURL, buildExpandURL } from "@heat/widget";
const view = parseHeatView(window.location.search);
const canonicalQuery = serializeHeatView(view); // omitted fields are removed
const publicPreset = buildShareURL(approvedHeatWebURL, view);
const workspaceLink = buildShareURL(approvedSameOriginURL, view, { visibility: "workspace" });
const fullView = buildExpandURL(approvedSameOriginURL, view);
```

Public sharing strips workspace/subject identifiers. A live private-layer link
also drops selected IDs and is explicitly a `displayPreset`, requiring the
recipient's own workspace access. Workspace sharing keeps selection/context and
continues to require server authorization. Expansion preserves safe view intent
but omits iframe and device-capability query flags. No helper accepts tokens,
arbitrary endpoints, duplicate query keys or secret-bearing base URLs.

Typed failures retain connection-required 409, viewport 422 and throttling 429
semantics; the proxy also returns a bounded timeout 504. Recovery actions are
`sign-in`, `choose-workspace`, `connect`, `narrow-query`, `wait`, `retry` and
`check-connection`. Provider messages and credentials are never forwarded.
