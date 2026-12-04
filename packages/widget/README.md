# @heat/widget

One HEAT map contract for the mobile app and Flow / Tourify web surfaces. This
package has no React dependency and exposes:

- `buildHeatEmbedURL(baseURL, options)` — an allowlisted, credential-free URL.
- `mountHeatWidget(container, baseURL, options)` — iframe mount, update and cleanup.
- `createHeatClient()` — same-origin authenticated API proxy client.
- `parseHeatMapQuery` / `serializeHeatMapQuery` — shared strict filter validation.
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
may be cross-origin. Iframes request no device-location/camera/microphone access.
This package never accepts a bearer token, ingestion secret or arbitrary headers.
Credentials belong on the server, not in URLs or component props.

The iframe is a trusted HEAT app, not an HTML sandbox. Permit only your approved
HEAT host in the parent's CSP `frame-src`; deploy an appropriate `frame-ancestors`
policy on the HEAT host. This SDK does not change deployment security headers.

Use the adapter and integration notes in `integrations/flow`. The React example
lives there so framework dependencies do not enter the core SDK.

Run `npm run typecheck --workspace @heat/widget` and
`npm test --workspace @heat/widget` from the monorepo root.
