import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest } from "@/lib/auth/api-auth";
import { resolveActingAdminContext, requireAdminCapability } from "@/lib/auth/admin-context";
import { createHeatHostHandlers, type HeatWorkspaceBinding } from "./gateway.server";

/**
 * Concrete Next binding for the verified Flow APIs in KyleQD/Flow main.
 * Keep in the host repository's integrations/flow/next-host directory.
 * Credentials are read lazily; missing configuration yields a recoverable state.
 */
let handlers: ReturnType<typeof createHeatHostHandlers> | undefined;
function configuredHandlers() {
  if (handlers) return handlers;
  const hostOrigin = process.env.HEAT_HOST_ORIGIN;
  const heatAPIOrigin = process.env.HEAT_API_ORIGIN;
  const issuer = process.env.HEAT_IDENTITY_ISSUER;
  const secret = process.env.HEAT_IDENTITY_SECRET;
  const rawBindings = process.env.HEAT_WORKSPACE_BINDINGS;
  if (!hostOrigin || !heatAPIOrigin || !issuer || !secret || !rawBindings) return null;
  let bindings: HeatWorkspaceBinding[];
  try { bindings = JSON.parse(rawBindings); if (!Array.isArray(bindings)) return null; }
  catch { return null; }
  handlers = createHeatHostHandlers({
    hostOrigin, heatAPIOrigin, issuer, secret, bindings,
    signInPath: process.env.HEAT_HOST_SIGN_IN_PATH ?? "/login",
    returnPath: process.env.HEAT_HOST_RETURN_PATH ?? "/heat/",
    async resolveAccess(request) {
      const nextRequest = request instanceof NextRequest ? request : new NextRequest(request);
      const auth = await authenticateApiRequest(nextRequest);
      if (!auth) return NextResponse.json({ error: { code: "AUTH_REQUIRED", message: "Sign in to Flow." } }, { status: 401 });
      const admin = await resolveActingAdminContext(nextRequest, auth);
      if (admin instanceof NextResponse) return admin;
      const denied = requireAdminCapability(admin, "tour.view") ?? requireAdminCapability(admin, "ticketing.view");
      if (denied) return denied;
      // A project-only collaboration must never mint an organization-wide grant.
      if (admin.scope === "tour_collaborator") return NextResponse.json({ error: { code: "FORBIDDEN", message: "Organization analytics access is required." } }, { status: 403 });
      return { userId: auth.user.id, orgId: admin.orgId, scope: "organization" as const, capabilities: admin.capabilities };
    },
  });
  return handlers;
}
const unavailable = () => NextResponse.json({ error: { code: "CONNECTION_REQUIRED", message: "HEAT workspace sign-in has not been configured for this host." } }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
export async function heatHostAPI(request: NextRequest): Promise<Response> {
  try { return await (configuredHandlers()?.api(request) ?? unavailable()); }
  catch { return unavailable(); }
}
export async function heatHostConnect(request: NextRequest): Promise<Response> {
  try { return await (configuredHandlers()?.connect(request) ?? unavailable()); }
  catch { return unavailable(); }
}
