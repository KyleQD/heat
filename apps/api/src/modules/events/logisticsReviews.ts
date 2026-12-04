import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PgPoolLike } from "../types.js";
import { invalidRequest } from "../../lib/errors.js";
import { RATE_LIMITS } from "../../lib/limits.js";
import { resolveVenue } from "../ingestion/orchestrator.js";

const reviewDecision = z
  .object({
    decision: z.enum(["accept", "dismiss"]),
    expectedCreatedAt: z.string().datetime({ offset: true }),
  })
  .strict();

const proposalSchema = z
  .object({
    startsAt: z.string().datetime({ offset: true }).nullable(),
    endsAt: z.string().datetime({ offset: true }).nullable(),
    localDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    timePrecision: z.enum(["exact", "time_tbd", "date_tbd", "date_only"]),
    timezone: z.string().min(1).max(100),
    lat: z.number().finite().min(-90).max(90).nullable(),
    lng: z.number().finite().min(-180).max(180).nullable(),
    venueName: z.string().max(300).nullable(),
    venueExternalId: z.string().max(200).nullable(),
    locality: z.string().max(160).nullable().optional(),
    region: z.string().max(80).nullable().optional(),
    status: z.enum(["scheduled", "canceled", "postponed", "moved"]),
  })
  .strict();

function reviewError(message: string, code: string, statusCode: number): Error {
  return Object.assign(new Error(message), { code, statusCode });
}

/** Administrative review is deliberate. Source refresh never overrides an
 * organizer edit without a recorded decision against the exact proposal. */
export function registerLogisticsReviewRoutes(
  app: FastifyInstance,
  db: PgPoolLike,
  requireAdmin: (headers: Record<string, unknown>) => void,
): void {
  app.get(
    "/v1/admin/event-logistics-reviews",
    {
      config: { rateLimit: RATE_LIMITS.detailRead },
    },
    async (req, reply) => {
      requireAdmin(req.headers);
      reply.header("Cache-Control", "private, no-store");
      const parsed = z
        .object({
          status: z
            .enum(["pending", "accepted", "dismissed"])
            .default("pending"),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        })
        .strict()
        .safeParse(req.query);
      if (!parsed.success) throw invalidRequest("Invalid review filter");
      const result = await db.query(
        `SELECT r.id,r.event_id AS "eventId",e.title,r.provider,
        r.external_event_id AS "externalEventId",r.proposed,r.reason,r.status,
        r.created_at AS "createdAt",r.resolved_at AS "resolvedAt"
       FROM event_logistics_reviews r JOIN events e ON e.id=r.event_id
       WHERE r.status=$1 AND e.deleted_at IS NULL ORDER BY r.created_at,r.id LIMIT $2`,
        [parsed.data.status, parsed.data.limit + 1],
      );
      return {
        reviews: result.rows.slice(0, parsed.data.limit),
        truncated: result.rows.length > parsed.data.limit,
      };
    },
  );

  app.post(
    "/v1/admin/event-logistics-reviews/:id",
    {
      bodyLimit: 4_000,
      config: { rateLimit: RATE_LIMITS.eventCreate },
    },
    async (req, reply) => {
      requireAdmin(req.headers);
      reply.header("Cache-Control", "private, no-store");
      const parsed = reviewDecision.safeParse(req.body);
      const id = z
        .string()
        .uuid()
        .safeParse((req.params as { id: string }).id);
      if (!parsed.success || !id.success)
        throw invalidRequest(
          "Choose a review decision and the observed proposal timestamp",
        );
      const client = await db.connect();
      let eventId: string | null = null;
      let status: "accepted" | "dismissed";
      try {
        await client.query("BEGIN");
        const target = await client.query<{ event_id: string }>(
          "SELECT event_id FROM event_logistics_reviews WHERE id=$1",
          [id.data],
        );
        if (!target.rows[0])
          throw reviewError("Review not found", "REVIEW_NOT_FOUND", 404);
        eventId = target.rows[0].event_id;
        // Match the source refresher's lock order: canonical event, then review.
        const event = await client.query(
          "SELECT id FROM events WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
          [eventId],
        );
        if (!event.rowCount)
          throw reviewError("Event not found", "EVENT_NOT_FOUND", 404);
        const review = (
          await client.query<{
            created_at: Date;
            status: string;
            proposed: unknown;
            external_event_id: string;
          }>(
            "SELECT created_at,status,proposed,external_event_id FROM event_logistics_reviews WHERE id=$1 FOR UPDATE",
            [id.data],
          )
        ).rows[0]!;
        status = parsed.data.decision === "accept" ? "accepted" : "dismissed";
        if (
          review.created_at.toISOString() !==
          new Date(parsed.data.expectedCreatedAt).toISOString()
        ) {
          throw reviewError(
            "The source proposal changed; refresh and inspect it before deciding",
            "REVIEW_CHANGED",
            409,
          );
        }
        if (review.status !== "pending") {
          if (review.status !== status)
            throw reviewError(
              "This review has already been resolved",
              "REVIEW_ALREADY_RESOLVED",
              409,
            );
          await client.query("COMMIT");
          return { id: id.data, eventId, status, duplicate: true };
        }
        if (status === "accepted") {
          const proposal = proposalSchema.safeParse(review.proposed);
          if (!proposal.success)
            throw reviewError(
              "Stored logistics require manual correction",
              "REVIEW_PROPOSAL_INVALID",
              409,
            );
          const p = proposal.data;
          try {
            new Intl.DateTimeFormat("en", { timeZone: p.timezone });
          } catch {
            throw reviewError(
              "The source timezone is invalid",
              "REVIEW_PROPOSAL_INVALID",
              409,
            );
          }
          const localInstant =
            p.localDate == null ? null : Date.parse(`${p.localDate}T00:00:00Z`);
          if (
            (p.timePrecision === "exact" && !p.startsAt) ||
            (localInstant != null &&
              (!Number.isFinite(localInstant) ||
                new Date(localInstant).toISOString().slice(0, 10) !==
                  p.localDate)) ||
            (p.startsAt &&
              p.endsAt &&
              Date.parse(p.endsAt) < Date.parse(p.startsAt)) ||
            (p.lat == null) !== (p.lng == null)
          ) {
            throw reviewError(
              "Stored logistics have inconsistent dates or geometry",
              "REVIEW_PROPOSAL_INVALID",
              409,
            );
          }
          const venueId = await resolveVenue(client, {
            externalId: review.external_event_id,
            lat: p.lat,
            lng: p.lng,
            venueTmId: p.venueExternalId,
            venueName: p.venueName,
            timezone: p.timezone,
            ...(p.locality ? { locality: p.locality } : {}),
            ...(p.region ? { region: p.region } : {}),
          });
          await client.query(
            `UPDATE events SET starts_at=$2,ends_at=$3,starts_at_precision=$4,
            starts_local_date=COALESCE($5::date,($2::timestamptz AT TIME ZONE $6)::date),timezone=$6,
            venue_id=COALESCE($7::uuid,venue_id),
            location=CASE WHEN $8::float8 IS NOT NULL THEN ST_SetSRID(ST_MakePoint($9,$8),4326)::geography ELSE location END,
            status=$10,logistics_override=TRUE,updated_at=now()
           WHERE id=$1`,
            [
              eventId,
              p.startsAt,
              p.endsAt,
              p.timePrecision,
              p.localDate,
              p.timezone,
              venueId,
              p.lat,
              p.lng,
              p.status === "moved" ? "scheduled" : p.status,
            ],
          );
        }
        await client.query(
          "UPDATE event_logistics_reviews SET status=$2,resolved_at=now(),reason=reason || E'\nResolved through the authenticated administrator review endpoint.' WHERE id=$1",
          [id.data, status],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      if (status === "accepted" && eventId) app.heat.markDirty(eventId);
      await app.mapCache.invalidateAll();
      return { id: id.data, eventId, status };
    },
  );
}
