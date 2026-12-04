# Verified Flow / Tourify host connection

This directory is an executable host binding for the current Flow authorization
interfaces. The reference imports were checked against `KyleQD/Flow` main:
`authenticateApiRequest`, `resolveActingAdminContext`, and
`requireAdminCapability`. The binding uses the existing user-scoped Supabase
session and organization capability checks; it does not use a service role to
guess membership. A tour-only collaboration is explicitly refused access to an
organization-wide HEAT workspace.

The binding and native protocol are implemented and tested in the HEAT repo.
Activation in the deployed Flow/Tourify app requires mounting the route files,
serving the HEAT web build and provisioning the exact reviewed workspace/issuer
configuration. No deployed host connection or production credential is implied.

## Host routes

Keep `integrations/flow/identity.server.ts` and this directory at the same paths
in the host. Add the two small route entry points:

| Source file | Host destination |
| --- | --- |
| `routes/api-route.ts` | `app/api/heat/[...path]/route.ts` |
| `routes/connect-route.ts` | `app/heat/connect/route.ts` |

The host must resolve the `@heat/widget` and `@heat/intelligence` packages from
this same HEAT revision, and include them in Next's `transpilePackages` when
consuming the TypeScript package sources. Do not copy an older full Flow
checkout over current work. Integrate these bounded files into the host's
current reviewed branch and update its lockfile with the host package manager.

The same-origin gateway accepts a closed set of routes: public event map and
event details, reviewed geography search, authorized workspace/subject choices,
source health, event saves, and disconnect. Arbitrary paths, ingestion routes,
duplicate/unknown query fields, and cross-origin mutations are rejected.
The gateway forwards narrowly scoped source synchronization/disconnect commands
to the API, which independently requires the appropriate editor/owner role.
The ordinary host connection mints a viewer membership, so its source controls
remain read-only unless an administrator separately grants an operational role.

## Server configuration

| Variable | Meaning |
| --- | --- |
| `HEAT_HOST_ORIGIN` | Fixed HTTPS Flow/Tourify host origin, without a path. |
| `HEAT_API_ORIGIN` | Fixed HTTPS HEAT API origin. |
| `HEAT_IDENTITY_ISSUER` | Registered issuer name such as `flow`; distinct from an ingestion connector. |
| `HEAT_IDENTITY_SECRET` | Dedicated random issuer secret, at least 32 characters; server-only. |
| `HEAT_WORKSPACE_BINDINGS` | JSON array of `{orgId, workspaceId, label}` using the canonical operational organization ID and its provisioned HEAT workspace UUID. |
| `HEAT_HOST_SIGN_IN_PATH` | Optional same-origin login path; defaults to `/login` and uses its `next` return parameter. |
| `HEAT_HOST_RETURN_PATH` | Optional fixed return path after web connection; defaults to `/heat/`. |

These values never use `NEXT_PUBLIC_` or iframe query parameters. The label is
displayed on the consent screen; the ID mapping only selects a provisioned
workspace. It does not replace current host authorization or HEAT's own RLS.
Both `tour.view` and `ticketing.view` must be present in the verified organization
capability set. More narrowly scoped collaborations need their own bounded
aggregate model before they can be admitted.

## Web build and widgets

Use the source-pinned host packager in `../packaging/README.md` to build and
verify the `/heat/` mount. An ordinary Vite root build is insufficient: assets
and the web manifest must use the subpath, and Next needs an entry route or
reviewed rewrite for a directory index. The package includes both. Its planner
only reports proposed additions/conflicts and never modifies a host checkout.

Serve the web bundle on the host origin, for example at `/heat/`. Configure its
build with `VITE_HEAT_API_BASE=/api/heat` and
`VITE_HEAT_HOST_SIGN_IN_URL=/heat/connect`. Keep `VITE_HEAT_MAP_ENDPOINT` unset
so the full API prefix is used consistently for maps, workspaces, sources and
event actions. Public Flow discovery can also use the public hosted widget;
private widgets must use the authenticated same-origin build.

For the inspected Flow source, explicitly set `HEAT_HOST_SIGN_IN_PATH=/flow/login`.
The binding's `/login` fallback belongs to Tourify. Packaging supplies a Flow
configuration example and supports `--sign-in-path /login` for a separately
reviewed Tourify target. A widget mount does not itself project Flow public
events into HEAT or activate a ticket source.

Opening `/heat/connect` shows the active authorized organization and an explicit
Connect action. The form is origin-checked, protected by a signed, short-lived
HttpOnly consent cookie, and bound to the verified user and workspace. Changing
account or organization between GET and POST invalidates consent.

Successful web consent sets a signed HttpOnly cookie that records the selected
connection, not a HEAT bearer token. Every private request verifies the current
Flow session and organization permissions again. Per-member HEAT sessions are
kept only in a bounded server cache, expire after one hour, and are reissued only
after current authorization succeeds. Separate host replicas can obtain their
own bounded sessions without a shared owner token. No private response is cached.

The gateway returns only the active authorized workspace from the HEAT directory,
even if that person recently connected other workspaces. Forging a selection,
cookie, or workspace query cannot widen access. Disconnect uses the signed
revocation endpoint, clears the local server session and connection cookie, and
invalidates outstanding native authorizations for that member/workspace.

## Native PKCE connection

The iOS build uses its configured HTTPS `HEAT_FLOW_CONNECT_URL`:

1. Generate and retain a random verifier and state. Send only its SHA-256
   `code_challenge` plus `code_challenge_method=S256`, `client_id=heat-ios`,
   `redirect_uri=heat://connect`, and state to `/heat/connect` in the authenticated
   browser session.
2. Flow verifies the current account/organization and presents the connection
   consent screen. A form mutation, cross-origin POST, changed workspace, or
   custom redirect is rejected.
3. After consent, the server sends a short-lived signed host assertion to HEAT's
   `/v1/identity/authorize`. The consent nonce is the assertion's unique replay
   key, so the authorization form cannot be used twice across host replicas.
4. Flow returns to the exact `heat://connect` callback with only a two-minute,
   single-use authorization code and the original state.
5. Native validates state and exchanges `{code,verifier,clientId,redirectUri}`
   with `/v1/identity/token`. The server atomically checks the code digest, S256
   challenge, exact client/redirect, expiry, issuer grant and account status.
6. Native stores the per-member session in Keychain, loads the authenticated
   workspace/subject directory, and lets the user choose a scope. A session
   expires after one hour; fresh SSO checks host membership again. Disconnect
   calls `/v1/identity/logout` before clearing native state.

No verifier, host assertion, bearer token, Flow cookie, or provider credential
appears in a callback URL. The API stores only authorization-code digests; it
retains the existing HEAT session-token storage contract for bounded sessions.

## HEAT API provisioning

Apply reviewed migration `0026_verified_identity.sql` through the migration
identity. It creates no enabled issuers or workspace grants. Provision a
separate login inheriting **only** `heat_identity_runtime`, with no owner,
superuser or RLS-bypass privileges. Set its connection string as
`HEAT_IDENTITY_DATABASE_URL`. The regular API continues using its `heat_api`
identity through `DATABASE_URL`.

Set `HEAT_IDENTITY_ISSUERS` to reviewed entries of
`{issuer,secret,workspaceIds}`. Register the same issuer and exact workspace
grant rows in `heat_identity_issuers` and `heat_identity_workspace_grants`.
Do not derive these grants from browser input. The API configuration and
database grants must both permit the requested workspace.

The broker role can execute only the four public identity functions. It cannot
read identity tables, call the internal minting helper or write membership rows
directly. Ordinary `heat_api` cannot call any broker function. Issuance creates
at most a viewer membership with a one-hour lease; a restrictive RLS policy
enforces lease expiration in every API membership query. Unrelated manual admin
memberships remain separately managed without a lease. If an administrator
elevates this broker-linked membership, renewal preserves its role but still
applies the bounded lease. Elevated roles are never created by assertions.

Host assertions use a fixed `HEAT1` HMAC-SHA256 envelope, a 45-second host expiry
(maximum accepted lifetime 60 seconds), an exact audience/purpose, a unique UUID
nonce, a verified external subject, and one workspace. Replay protection is in
Postgres, not per-process memory. Revocation invalidates the member's sessions,
membership and unconsumed authorization codes in the selected workspace. A
persistent issued-before cutoff also rejects unused older assertions, and a
shared identity lock serializes issuance with revocation across replicas.
Future issue times are rejected. Because issue times use whole seconds, reconnect
with a newly signed assertion in a later second after revocation.

Membership removal in Flow blocks new host requests immediately. A previously
issued native session is bounded to its remaining one-hour lease; hosts should
call `/v1/identity/revoke` on membership removal for immediate native revocation.
Disabling an issuer prevents new issuance; for an incident, also revoke its
existing sessions through the administrative runbook. Do not claim instantaneous
native revocation without connecting that membership-removal hook.

## Verification

`apps/api/test/identity.test.ts` tests the signer/verifier, malformed/expired
claims, workspace limits, native redirect binding, no-store transport, and
own-session logout. `identity.database.test.ts` uses actual restricted Postgres
logins to prove scope isolation, atomic assertion replay protection, PKCE
single-use/concurrent exchange, suspension, leases and revocation.

`packages/widget/src/host-binding.test.ts` executes the host connection page and
gateway, including consent, state mutation, account changes, forged cookies,
project-only access rejection, active-workspace filtering, credential handling
and disconnect. These tests cover the reusable boundary; a deployment smoke test
with the real host login, approved workspace and native callback remains part of
environment activation.
