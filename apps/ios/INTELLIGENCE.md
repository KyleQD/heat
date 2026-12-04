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

GitHub macOS CI at code revision
`cc2d45b58568fe801f804150ebbe19f9ba340bab` passed `swift build`, all 49 verification
harness checks and 32 XCTest cases, including these seven intelligence tests.
The generated simulator app build and unsigned staging archive also passed,
including archive-content validation. The app-scheme tests also passed. All
four jobs in [CI run 47410117776](https://github.com/KyleQD/heat/actions/runs/47410117776)
completed successfully at 11:47 a.m. Pacific on December 4, 2026.

The local environment does not have Swift/Xcode. To repeat native checks, generate
the project using `project.yml` and build/test the simulator target on macOS.
Physical-device interaction, account linking, accessibility and distribution
validation remain release work. JavaScript widget/proxy tests run separately.
