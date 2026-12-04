/** Stable, redacted recovery vocabulary shared by browser clients and host proxies. */
export type HeatRecoveryAction = "sign-in" | "connect" | "choose-workspace" | "narrow-query" | "retry" | "wait" | "check-connection";

const RECOVERY = {
  AUTH_REQUIRED: ["Sign in to your workspace to view this map.", "sign-in"],
  FORBIDDEN: ["Your account does not have access to this workspace. Choose another workspace or ask its owner for access.", "choose-workspace"],
  WORKSPACE_ACCESS_DENIED: ["Your account does not have access to this workspace. Choose another workspace or ask its owner for access.", "choose-workspace"],
  CONNECTION_REQUIRED: ["Connect your HEAT workspace through the signed-in host application.", "connect"],
  WORKSPACE_REQUIRED: ["Choose a workspace to view this layer.", "choose-workspace"],
  SUBJECT_TYPE_REQUIRED: ["Choose an artist, event, venue, or market scope.", "choose-workspace"],
  VIEWPORT_TOO_BROAD: ["Zoom in to a smaller map area, then search again.", "narrow-query"],
  INVALID_VIEWPORT: ["Choose an ordered map area within supported coordinates.", "narrow-query"],
  CONNECTOR_REVOKED: ["Reconnect this source through your workspace connection settings.", "connect"],
  QUERY_TOO_BROAD: ["Choose a smaller area, a specific subject, or a shorter period.", "narrow-query"],
  INVALID_REQUEST: ["Review the map area and filters before trying again.", "narrow-query"],
  RATE_LIMITED: ["Too many requests. Wait before refreshing this map.", "wait"],
  INTELLIGENCE_DISABLED: ["Private analytics are not enabled for this service yet. Review your connection status.", "connect"],
  INTELLIGENCE_NOT_READY: ["This data connection is not ready yet. Review its setup and sync status.", "connect"],
  INVALID_RESPONSE: ["HEAT returned an unsupported response. Try refreshing this view.", "retry"],
  TIMEOUT: ["The map took too long to respond. Try again when your connection is stable.", "retry"],
  NETWORK_OFFLINE: ["Check your connection, then refresh this map.", "check-connection"],
  UNAVAILABLE: ["HEAT is temporarily unavailable. Please try again.", "retry"],
  UPSTREAM_UNAVAILABLE: ["The connected HEAT service is temporarily unavailable. Please try again.", "retry"],
} as const satisfies Record<string, readonly [string, HeatRecoveryAction]>;

export type HeatErrorCode = keyof typeof RECOVERY;

export class HeatClientError extends Error {
  readonly recovery: HeatRecoveryAction;
  constructor(public readonly code: string, message: string, public readonly status: number,
    public readonly retryAfterSeconds?: number) {
    super(message); this.name = "HeatClientError";
    this.recovery = RECOVERY[code as HeatErrorCode]?.[1] ?? "retry";
  }
}

function fallbackCode(status: number): HeatErrorCode {
  if (status === 401) return "AUTH_REQUIRED";
  if (status === 403) return "FORBIDDEN";
  if (status === 400 || status === 422) return "INVALID_REQUEST";
  if (status === 429) return "RATE_LIMITED";
  if (status === 408 || status === 504) return "TIMEOUT";
  return "UNAVAILABLE";
}

/** Never forward provider error messages, stack traces, URLs, or credentials. */
export function heatErrorFromPayload(status: number, payload: unknown, retryAfter?: string | null): HeatClientError {
  const raw = payload && typeof payload === "object" && "error" in payload ? payload.error : null;
  const candidate = raw && typeof raw === "object" && "code" in raw ? raw.code : null;
  const code = typeof candidate === "string" && Object.hasOwn(RECOVERY, candidate) ? candidate as HeatErrorCode : fallbackCode(status);
  const seconds = retryAfter && /^\d{1,4}$/.test(retryAfter) ? Math.min(3600, Number(retryAfter)) : undefined;
  return new HeatClientError(code, RECOVERY[code][0], status, seconds);
}

export async function readHeatError(response: Response): Promise<HeatClientError> {
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  return heatErrorFromPayload(response.status, body, response.headers.get("Retry-After"));
}

export function heatTransportError(error: unknown): HeatClientError {
  if (error instanceof HeatClientError) return error;
  const name = error && typeof error === "object" && "name" in error ? error.name : null;
  const code = name === "TimeoutError" ? "TIMEOUT" : "NETWORK_OFFLINE";
  return new HeatClientError(code, RECOVERY[code][0], code === "TIMEOUT" ? 408 : 0);
}
