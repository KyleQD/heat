import crypto from "node:crypto";
import { z } from "zod";
import type { Metric } from "@heat/intelligence";
import type { IngestBatch } from "./validation.js";

/** Public capability metadata is deliberately separate from deployment credentials. */
export const INTELLIGENCE_SOURCES = [
  { id: "heat-events", label: "HEAT published events", kind: "public", metrics: ["events"], access: "public", status: "available", url: null },
  { id: "flow", label: "Flow", kind: "native", metrics: ["listeners", "streams", "event_interest", "presence"], access: "workspace", status: "requires_connector", url: null },
  { id: "tourify", label: "Tourify", kind: "native", metrics: ["tickets_sold", "ticket_capacity", "verified_attendance", "event_interest"], access: "workspace", status: "requires_connector", url: null },
  { id: "eventbrite", label: "Eventbrite", kind: "import", metrics: ["tickets_sold", "ticket_capacity", "verified_attendance"], access: "organizer_authorized", status: "requires_connector", url: "https://www.eventbrite.com/platform/new/api" },
  { id: "youtube", label: "YouTube Analytics", kind: "import", metrics: ["views"], access: "channel_authorized", status: "requires_connector", url: "https://developers.google.com/youtube/analytics/channel_reports" },
  { id: "apple-music", label: "Apple Music Analytics", kind: "import", metrics: ["listeners", "streams"], access: "eligible_provider_or_import", status: "requires_connector", url: "https://itunespartner.apple.com/music/support/5241-music-analytics-api" },
  { id: "spotify-import", label: "Spotify artist report import", kind: "import", metrics: ["listeners", "streams"], access: "artist_report_import", status: "requires_connector", url: "https://support.spotify.com/us/artists/article/exporting-data/" },
  { id: "audius", label: "Audius", kind: "import", metrics: ["listeners", "streams"], access: "capability_verification_required", status: "requires_connector", url: "https://discoveryprovider.audius.co/v1/" },
] as const;

const sourceIds = new Set(INTELLIGENCE_SOURCES.filter((source) => source.id !== "heat-events").map((source) => source.id as string));
const credentialSchema = z.object({
  connectorId: z.string().min(1).max(64).regex(/^[a-z][a-z0-9-]*$/),
  token: z.string().min(32).max(512),
  sourceId: z.string().refine((value) => sourceIds.has(value)),
  workspaceId: z.string().uuid(),
  subjectType: z.enum(["artist", "event", "venue", "market"]),
  // An explicit subject allowlist is required. Credential provisioning belongs
  // to the trusted account-linking process, never a browser or an ingest body.
  subjectIds: z.array(z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)).min(1).max(500),
  authorityPriority: z.number().int().min(0).max(100).default(0),
  allocationIds: z.array(z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)).max(500).default([]),
}).strict();

export type ConnectorCredential = z.infer<typeof credentialSchema>;

export function parseConnectorCredentials(raw: string | undefined): ConnectorCredential[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = z.array(credentialSchema).max(50).parse(JSON.parse(raw));
    if (new Set(parsed.map((item) => item.connectorId)).size !== parsed.length || new Set(parsed.map((item) => item.token)).size !== parsed.length) throw new Error("duplicate");
    return parsed;
  } catch {
    // Never include JSON, token values, or validation input in config errors.
    throw new Error("SAFE_CONFIG_ERROR HEAT_INTELLIGENCE_CONNECTORS: invalid connector configuration");
  }
}

export function authenticateConnector(header: string | undefined, credentials: readonly ConnectorCredential[]): ConnectorCredential | null {
  const supplied = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const suppliedHash = crypto.createHash("sha256").update(supplied).digest();
  let matched: ConnectorCredential | null = null;
  // Compare fixed-size digests for every configured credential, including a
  // malformed or absent token. Do not use string equality for secrets.
  for (const credential of credentials) {
    const expected = crypto.createHash("sha256").update(credential.token).digest();
    if (crypto.timingSafeEqual(suppliedHash, expected)) matched = credential;
  }
  return matched;
}

export function connectorAllowsBatch(credential: ConnectorCredential, batch: IngestBatch): boolean {
  const source = INTELLIGENCE_SOURCES.find((item) => item.id === credential.sourceId);
  const allowedMetrics = new Set<string>(source?.metrics ?? []);
  return credential.workspaceId === batch.workspaceId && credential.sourceId === batch.sourceId
    && [...batch.observations, ...(batch.withdrawals ?? [])].every((row) => credential.subjectType === row.subjectType && credential.subjectIds.includes(row.subjectId) && allowedMetrics.has(row.metric)
      && (row.coverage?.kind !== "allocation" || credential.allocationIds.includes(row.coverage.id)));
}
