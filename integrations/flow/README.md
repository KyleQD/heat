# Flow and Tourify integration

This directory is an integration adapter, not a claim that the deployed Flow
application is already connected. The current Flow source audited for this
implementation is `KyleQD/Flow@08347d600da934626c02af88d0c1e67efdcfe52d`.
Its Discover client is `components/discover/discover-page-client.tsx`; it has
no HEAT API/widget on that revision. Do not overwrite newer local work with it.

## Public Discover widget

Mount the HEAT web app with `@heat/widget` or copy the optional `HeatWidget.tsx`
adapter into the host's component tree. For public discovery, use `events`:

```tsx
<HeatWidget baseURL={approvedHeatWebURL}
  options={{ theme: "flow", layer: "events", period: "7d", size: "compact", mode: "live" }} />
```

The URL must be an approved HTTPS web-app URL with no existing query or fragment.
No private API/session key belongs in `baseURL`, options or React props.
`mode: "demo"` is an explicit synthetic-data experience; live never falls back to it.

## Private Tourify dashboard

Use `createHeatClient()` against the same-origin `/api/heat/map` route. For a
private iframe, host the HEAT bundle on the same application origin (for example
`/heat/`) and route the bundle's API requests through the authenticated proxy.
Configure the web bundle's API base according to `apps/web`; do not put credentials
or arbitrary API endpoints in iframe query parameters. Cross-origin private live
iframes are rejected by `mountHeatWidget`, avoiding third-party cookie assumptions.

```ts
import { createHeatClient } from "@heat/widget";
const heat = createHeatClient();
const data = await heat.map({
  layer: "listeners", period: "30d", workspaceId,
  subjectType: "artist", subjectId: artistId,
  bbox: [-125, 25, -66, 50], zoom: 4,
}, abortController.signal);
```

The browser's workspace/subject IDs are selection inputs, not authorization.
Never send the user's listening history or exact device coordinates to this API.
Every private query requires `subjectType`. Omitting `subjectId` requests all
authorized subjects of that one type, preventing artist/event totals being mixed.

### Server route wiring

Copy `heat-proxy.server.ts` into a server-only directory. It exports a Web
Request/Response handler, so the Next App Router route can re-export it as GET:

```ts
import "server-only";
import { createFlowHeatProxy } from "./heat-proxy.server";
import { requireVerifiedSession, canReadWorkspaceAnalytics, readMemberHeatLink } from "./your-existing-auth";

export const dynamic = "force-dynamic";
export const GET = createFlowHeatProxy({
  heatAPIOrigin: process.env.HEAT_API_ORIGIN!,
  getSession: requireVerifiedSession,
  canReadWorkspace: canReadWorkspaceAnalytics,
  getHeatSession: readMemberHeatLink,
});
```

These host callbacks are required and deliberately have no default implementation:

- `getSession` verifies the existing Flow session on the server (`auth.getUser()`,
  or the host's established verifier); do not trust an unverified cookie payload.
- `canReadWorkspace` checks current membership and analytics permission using the
  host's existing canonical account/organization model. Do not guess a table name.
- `getHeatSession` returns `{ token, flowUserId, workspaceId }` from a server vault
  after a real account-linking flow has established the same person's active HEAT
  workspace membership. The HEAT API independently checks that membership.

The concrete host binding in `next-host` now uses the implemented trusted
identity service. Existing Flow authentication and organization capabilities are
verified before a separate short-lived HEAT session is issued for that person.
The service remains disabled until an operator provisions the trusted issuer,
workspace mapping and distinct identity database role. Until configured, the
adapter returns `CONNECTION_REQUIRED`.
Never substitute a global owner token, ingestion credential, or Supabase service
role key. The proxy forwards only a per-member session as an Authorization header,
rejects unknown/duplicate query fields, disallows redirects, applies a timeout and
returns `private, no-store` responses. The token is never returned to the browser.

## Upstream data bridge

Existing Flow source inputs worth adapting with the backend ingestion contract:

| Signal | Flow source | Required normalization |
| --- | --- | --- |
| Published events | `app/api/events/discover/route.ts` merges `events`, `events_v2`, `artist_events` | Preserve source table + canonical promotion links; avoid double-counting. Honor public visibility. |
| Venue / city | `lib/geo/*` and `geo_places` | Preserve canonical ID and coordinate precision; city centers are not exact venues. |
| Ticket activity | `ticket_sales` and `events_v2.capacity` | Completed quantities, time buckets, refund/status corrections, owner scope. |
| Listening | `music_plays`, `music_engagement_events` | Existing source has no resolved listener geography. Add permitted coarse aggregation before ingesting. |

Flow's existing discovery endpoint samples up to 200 events per source and is not
a production spatial exporter. Use a cursor-based server adapter and bounded
aggregate ingestion; do not scrape the consumer endpoint for full analytics.

### Runnable first-party ticket bridge

`ticket-bridge.server.ts` implements the native ticket exporter and ingestion
sender. It consumes current `ticket_sales` rows plus host-verified authorization
and source-to-canonical event mapping; it does not connect to an unspecified
database or assume a membership table. Its output passes the actual HEAT backend
ingestion schema in the test suite.

```ts
import { buildTicketAggregatePlan, createNativeAggregateSender } from "./ticket-bridge.server";

const plan = buildTicketAggregatePlan({
  authority: verifiedExportScope,
  events: verifiedCanonicalEventMappings,
  snapshot: {
    complete: true,
    windowStart, // Closed UTC midnight, inclusive
    windowEnd,   // Closed UTC midnight, exclusive
    observedAt,  // Snapshot revision time; preserve for retries
    rows: allCurrentTicketRowsInWindow,
  },
  now: new Date().toISOString(),
});
const send = createNativeAggregateSender({
  apiOrigin: configuredHeatHTTPSOrigin,
  credential: provisionedServerConnectorScopeAndToken,
});
// Persist this exact plan in your existing server job/checkpoint before sending.
// Deliberately sequential; the host owns scheduling, retry policy and progress.
for (const batch of plan.batches) {
  const receipt = await send(batch);
  // Record receipt with the prepared batch in the existing job state.
}
```

The host's input contract is explicit:

- `authority`: workspace UUID; the authorized source event keys such as
  `events_v2:<id>`; one subject namespace (`event` or `artist`); allowed subject IDs.
- `events`: source `{ table, id }`, verified canonical `{ table, id }`, canonical
  city ID or `null`, capacity or `null`, and optionally a **sole** reporting artist.
  Legacy and promoted aliases must agree on canonical geography/capacity/owner.
- `rows`: stable transaction `id`, explicit `event_table`, `event_id`, `quantity`,
  `payment_status`, `created_at`, and verified `refunded_quantity` for partial refunds.
  `event_table` must come from the established FK/source mapping, not a guessed
  table based on an equal UUID. No buyer identity, email, IP or coordinate is sent.
- `complete: true`: only after a successful consistent read of **every** page in
  the authorized window. An empty successful full snapshot can produce measured
  zero; an error or a partial page must never be labeled complete.
  Include refunded and partially refunded rows in the snapshot query; do not
  silently omit supported paid/refund states when selecting records.

**Metric definition and corrections:** these daily values represent current net
paid ticket quantities for orders *created* in each UTC day. `created_at` is not a
payment-completion timestamp, so this adapter does not claim cash receipts or
exact purchase-completion velocity. Completed orders count their quantity less
verified refunded quantity. Full refunds contribute zero in the original order
day. Pending, failed and canceled records do not count. Partial refund amounts
cannot determine ticket quantities; a verified quantity is required.

Exactly repeated transactions are counted once. Conflicting revisions of the
same transaction ID are rejected: supply a single consistent current snapshot,
not a payment-event log. Equal transaction IDs across verified legacy aliases of
the same event also deduplicate; conflicting canonical events fail closed.

The logical aggregate key is source/workspace/metric/subject namespace+ID/city/UTC
day. `sourceRecordId` deterministically combines that identity with a snapshot
revision digest. Reordering rows or retrying the identical prepared snapshot does
not change it. A correction uses a **later** `observedAt` and a new receipt ID for
the same natural window; the backend replaces its value instead of incrementing
it. Reusing a receipt ID with changed content, or sending an older revision, is
rejected. Do not regenerate timestamps when retrying an unconfirmed batch.

Ticket payloads use `sourceId: "tourify"` even when the exporter runs inside the
Flow deployment: the Tourify connector owns ticket metrics. The `flow` connector
permits audience/stream/interest/presence metrics, not ticket sales. The sender
supports either provisioned native source but enforces its allowed metrics.

Unknown cities are skipped with diagnostics and never guessed. Unknown capacity
is omitted, not replaced with zero. Capacity is emitted once as a reported
snapshot in the last closed day, not added once per day. In artist mode, capacity
is unknown if any included owned event has unknown capacity. Artist exports need
one explicit reporting owner per event; do not fan out one ticket across every
performer. Use either canonical-event exports or reporting-artist exports for a
given report; the API requires the matching subject namespace.

The adapter does not silently rewrite past geography, canonical identity or artist
ownership. Use `buildAggregateRemap` with the previously acknowledged export
ledger and a complete, authorized replacement slice. It permanently withdraws
old natural keys absent from the replacement and sends the new observations in
one atomic batch. Unchanged keys use ordinary later-timestamp corrections.
A withdrawn key cannot be resurrected by sending another observation. Standard
refund/status corrections preserve their natural keys and do not need tombstones.

Limits are enforced before sending: 31 completed UTC days within 400 days,
100,000 current transaction rows and 500 event mappings per preparation,
500 combined observations/withdrawals and 512,000 encoded bytes per request, a bounded timeout, and
source/workspace/subject/metric scope matching the credential. The sender rejects
unknown aggregate fields, redirects and insecure/configurable request origins.
It makes one attempt; the host must explicitly retry the exact prepared batch.
It never reads location from IP addresses or creates listener geography.

## Verification scope

The SDK's tests cover allowed filters, credential rejection, explicit live mode,
response-mode mismatches and same-origin client enforcement. Proxy tests cover
verified-session and membership requirements, per-member token binding, header-only
forwarding and no-store output. Host UI/auth/database integration still needs
verification in the current Flow/Tourify checkout once its connection is configured.

### Registered definitions and inventory coverage

The ticket bridge emits `metricDefinition: "net-paid-orders-created-v1"` and
capacity emits `ticket-capacity-snapshot-v1`. These labels travel with the data,
so a consumer can distinguish an order-created cohort from verified payment
completion. Every bridge row uses `coverage: { kind: "total", id: "canonical" }`.
The API chooses one authoritative total per canonical subject across providers;
it never adds duplicate full totals. A generic sender may use an allocation only
when that exact allocation ID was provisioned on its connector. Source authority
is configured on the server and is not an accepted body field.

```ts
import { buildAggregateRemap } from "./ticket-bridge.server";
const batch = buildAggregateRemap({
  previous: acknowledgedLedgerSlice, // exact successful old rows, not guessed keys
  replacement: recomputedCompletePlan.batches,
  authority: provisionedServerConnectorScopeAndToken,
  observedAt: revisionTime, // strictly later; replacements use this same timestamp
  reason: "Canonical event geography corrected", // non-personal operational reason
  now: new Date().toISOString(),
});
const receipt = await send(batch);
// accepted + withdrawn + duplicates equals the submitted combined operation count.
```

Both retired and replacement subjects must be within the provisioned credential.
An empty replacement explicitly withdraws the supplied ledger slice. A remap over
500 combined operations is rejected; the helper never splits an atomic correction
into partially published requests. Persist the exact prepared batch for retries.

## Native account connection

The iOS app reads an approved clean HTTPS `HEAT_FLOW_CONNECT_URL` build setting,
pointing to the configured Flow `/heat/connect` handler. It uses an
`ASWebAuthenticationSession`, an in-memory PKCE S256 verifier and a random state.
Flow reuses its existing login, verifies current organization analytics access,
and shows a workspace connection consent page. Only a short single-use code is
returned to `heat://connect`; HEAT exchanges it using
`POST /v1/identity/token`. Session tokens are stored in the existing iOS Keychain,
never in callback URLs or app configuration.

`GET /v1/intelligence/workspaces` supplies the verified HEAT user ID and actual
workspace/subject choices. Empty memberships stay empty. Native plans store only
market references and coordinates, scoped to this verified identity, workspace
and subject. Private counts are not persisted in the plan or its export. Native
sign-out revokes the current bearer session and clears local private context;
network revocation failures remain visible and existing session expiry applies.
