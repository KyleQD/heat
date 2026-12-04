# Native HEAT intelligence integration

The existing event discovery map remains the default. Its search, event sheets,
stars, navigation and creation flows remain available. The Layers button opens a
sheet for events, ticket demand, listeners, momentum, tour opportunity and coarse
area activity. Private layers use the shared `/v1/intelligence/map` contract.

## Implemented

- `HeatKit/Intelligence.swift`: Codable wire types, viewport validation and a
  cancelable store that rejects demo responses to live reads.
- `APIClient.intelligenceMap`: existing Keychain session transport, URLQueryItem
  escaping, typed subject filters, and no credential in URLs.
- `IntelligenceLayersSheet`: layer/period selection, connection/error/empty
  states, market values, confidence, reasons, source status and timestamps.
- Map overlays use the selected layer's tint and the server's normalized score.
  Missing/suppressed scores do not produce visible hotspots. A market row centers
  the map. The public event map returns when opening an event search/deep link or
  creating an event.
- Private data is cleared synchronously on selection/workspace changes. The map
  uses content diffing rather than a throttle that could retain a previous
  workspace's overlays.

## Connection boundary

The current app has anonymous HEAT sessions; it does not yet have a Flow/Tourify
account-linking UI. Consequently private layers show an honest connection-required
state by default. A pre-existing anonymous session is not sufficient.

After a trusted account-linking flow establishes the user's active membership in
HEAT, the app composition root can call:

```swift
environment.intelligence.configureWorkspace(
    id: verifiedWorkspaceId,
    subjectId: selectedArtistId,
    subjectType: .artist
)
```

These values are selections, not authorization. The API checks the stored
session's active membership on each request. Call `configureWorkspace(id: nil)`
when signing out/unlinking; this removes private results immediately. Do not use
an ingestion credential, global workspace token or hardcoded sample workspace.
Every private context requires a subject type. Omit the subject ID to request all
authorized subjects of that type; artist and event reports are never mixed.

The server must have intelligence enabled and its reviewed schema provisioned.
Missing sources remain unavailable/empty; there is no implicit demo fallback.
No background location collection or personal location trail was added.

## Verification

`IntelligenceTests.swift` adds seven focused tests for decoding, sample suppression,
query escaping, header-only tokens, missing authorization, mode mismatch and
context clearing. Run on macOS with Swift/Xcode:

```sh
cd apps/ios/HeatKit
swift test
```

Then generate the Xcode project with the existing `project.yml` workflow and
build the iOS simulator target. This implementation was authored in Linux without
Swift or Xcode, so native compilation, these Swift tests and simulator interaction
are **not verified here**. The JavaScript widget/proxy tests run separately.
