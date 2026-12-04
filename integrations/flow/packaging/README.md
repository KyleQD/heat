# HEAT host activation package

This package stages the existing HEAT web app, widget SDK and verified host
connection for a Next.js host. It does not modify a Flow/Tourify checkout,
install dependencies, provision credentials, run migrations or deploy. Its
installation planner is read-only; it has no apply mode.

The reference authorization interfaces were inspected in `KyleQD/Flow` revision
`08347d600da934626c02af88d0c1e67efdcfe52d`. That is a compatibility reference,
not proof that GitHub contains the current local Flow source or production
deployment. Confirm the current host checkout before reviewing any insertion.
Preserve later local work and the host's existing branch/review process.

## Build a package from HEAT

Use the repository's locked dependencies (`npm ci`) and Node 22 or later. From
the HEAT root, choose a **new directory outside the checkout**:

```sh
node scripts/host-package.mjs --output ../heat-host-package
```

The build typechecks the web client, invokes Vite with an explicit `/heat/`
base, and compiles these fixed public settings:

| Setting | Packaged value |
| --- | --- |
| Asset base | `/heat/` |
| API gateway | `/api/heat` |
| Connection page | `/heat/connect` |
| Initial mode | Live |
| Map-only endpoint override | Unset |
| Source-settings destination | Unset |

Ambient `VITE_` settings and repository environment files are excluded. The
build uses the application's current default basemaps. A custom tile service
requires a separately reviewed build; credentials are never embedded.

The web manifest is scoped to `/heat/`, including its ID, launch URL, scope
and local icon. HTML, CSS, static/dynamic module imports and Vite's chunk graph
are checked against actual emitted files. A root `/assets/` reference, missing
chunk or root-scoped web manifest fails packaging.

`heat-host-manifest.json` records the exact HEAT commit, every build input's
SHA-256 and Git blob ID, the lockfile hash, Node version, build settings and
every packaged file's SHA-256 and size. `packageId` covers the complete
manifest. Changed inputs are marked and copied into `source-overrides/` so
the source can be reconstructed from the recorded commit. Do not call such an
artifact a clean-commit build. Source changes during the build abort packaging.

The package has no wall-clock timestamp or random content. The same input
bytes and locked toolchain produce the same package ID and output files.
Existing output directories are never emptied or reused. An interrupted or
failed package has no valid complete manifest; retry into a new directory.

## Inspect a current host without editing it

The planner is included in the package and needs only Node:

```sh
node ../heat-host-package/tools/host-install-plan.mjs \
  --package ../heat-host-package \
  --target /absolute/path/to/current-host-checkout \
  --output ../heat-host-installation-plan.json
```

The plan output must be a new file outside both the package and host checkout.
The planner validates the entire package before reading proposed destinations.
It labels each destination `add`, `identical` or `conflict`; differing files,
symlinks and blocked parents are never overwritten or followed. It also flags
overlapping Next routes and records whether the host's authorization source
matches the inspected reference. A changed hash means review the current
implementation; it is never a reason to replace it with the older reference.

Exit status is `0` for a completed plan without file/route collisions, `2` for
a completed plan with collisions and `1` for invalid inputs/integrity failures.
Status `0` does not establish source authority or production readiness.

## Reviewable host changes

`overlay/` contains only proposed new files. Review the plan and copy the
approved `add` entries using the host's normal change workflow. Skip identical
files and merge conflicts individually. Do not blanket-copy the overlay over
the checkout. The planner does not change root package files, the lockfile,
Next configuration, middleware, the current Discover component or environment
files.

| Package destination | Purpose |
| --- | --- |
| `public/heat/` | Built app, scoped manifest and assets |
| `app/heat/route.ts` | Fixed redirect from `/heat` to `/heat/index.html`, preserving view query parameters |
| `app/heat/connect/route.ts` | Existing verified host consent/connection route |
| `app/api/heat/[...path]/route.ts` | Existing closed, same-origin API gateway |
| `integrations/flow/` | Host binding, gateway, identity client, widget wrapper and aggregate converter |
| `vendor/heat/packages/intelligence/` | Emitted ESM plus original typed source from this HEAT revision |
| `vendor/heat/packages/widget/` | Emitted ESM plus original typed SDK source from this HEAT revision |
| `components/discover/heat-shelf.tsx` | Optional small Discover shelf; not automatically mounted |

Next serves `/heat/index.html` from `public/heat/index.html`; it does not
automatically serve an index at `/heat/`. The fixed entry redirect supplies
that behavior without server filesystem reads or special output tracing.
All assets remain below `/heat/`, so direct reloads and shared query views work.
Review the host's middleware and CSP for these paths and same-origin embedding.

Merge these entries into the host's existing `package.json` dependencies, then
use its established package manager to update the lockfile:

```json
{
  "@heat/intelligence": "file:./vendor/heat/packages/intelligence",
  "@heat/widget": "file:./vendor/heat/packages/widget"
}
```

The SDK's internal dependency also points to the adjacent vendored intelligence
package. Neither package falls back to an unpinned registry dependency. Runtime
exports point to emitted JavaScript; original TypeScript remains the type entry
and source evidence. Explicit `.js` imports therefore resolve without a custom
Next/Webpack/Turbopack extension alias. Packaging executes both libraries in
an isolated Node consumer before issuing the manifest. Runtime packages omit
development-only tests and scripts. The host already needs Next, React and
`server-only` for the current binding.

Append `@heat/intelligence` and `@heat/widget` to the host's existing
`transpilePackages` array. Preserve its other Next settings. Add the shelf to
the **current reviewed** Discover component with a bounded import/insertion:

```tsx
import { DiscoverHeatShelf } from "@/components/discover/heat-shelf";

// Within the appropriate Discover view:
<DiscoverHeatShelf />
```

In the inspected Flow reference, the relevant component is
`components/discover/discover-page-client.tsx`. Suitable areas are the nearby
events section and Events view. Preserve the current location and navigation
flows. The sample deliberately labels its contents as the **HEAT public
catalog**. It requests no location permission and exposes a full-map link.

## Configure the real connection

`host.env.example` contains placeholders, not working credentials. Review
`docs/host-connection.md` for the existing identity broker, database-role,
issuer and workspace-grant requirements. Map the operational
`organizations.id` to an explicitly provisioned HEAT workspace; a public
organizer profile ID is not that tenant ID.

The package defaults its server configuration example to:

```sh
HEAT_HOST_SIGN_IN_PATH=/flow/login
HEAT_HOST_RETURN_PATH=/heat/
```

For a separately reviewed Tourify host, generate the example with
`--sign-in-path /login`. The existing binding still reads the explicit
`HEAT_HOST_SIGN_IN_PATH` setting; changing the example does not provision or
activate anything. The older Tourify authorization implementation is not
automatically certified by the Flow reference checks.

## Source activation remains explicit

Embedding does not populate HEAT's event database. This package uses the
existing HEAT public catalog. A Flow event projection needs reviewed public
visibility, canonical event aliases, **exact venue coordinates**, local time
precision, real ticket destinations and update/withdrawal handling. City
centroids cannot become venue markers. No source feed is fabricated here.

The ticket bridge is a pure aggregate converter, not a source reader or job
runner. Bind a complete authorized snapshot, verified refund quantities,
canonical geography and durable sync processing separately. The existing
Flow sales-order screen caps results and includes purchaser data; it is not
the exporter. Its ticket report counts issued admissions and must not be
relabeled as HEAT's net-paid order-creation cohort.

Validate the installed host with its own typecheck/build, real session and
organization switching, membership removal, public map/detail paths and one
authorized source synchronization before enabling the Discover shelf. The
package's subpath and integrity checks do not replace that activation evidence.
