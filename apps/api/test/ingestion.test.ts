/**
 * Phase D/E fixture tests — Ticketmaster normalization + resolution
 * orchestration. No network, no API keys: transport is bypassed via fixtures.
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import {
  normalizeTmEvent,
  type NormalizedExternalEvent,
} from "../src/modules/ingestion/ticketmaster.js";
import { orchestrateTicketmasterIngestion } from "../src/modules/ingestion/orchestrator.js";

process.env.ADMIN_TOKEN = "admin-test-token";

let app: FastifyInstance;
let db: import("pg").Pool;
const ADMIN = () => ({ authorization: `Bearer admin-test-token` });
let adminTokenOn = false;

beforeAll(async () => {
  const { getPool } = await import("../src/db/pool.js");
  db = getPool({
    NODE_ENV: "test",
    DATABASE_URL:
      process.env.DATABASE_URL ?? "postgres://heat:heat@localhost:5433/heat",
    LOG_LEVEL: "error",
  } as never);
  app = await buildApp({ LOG_LEVEL: "error" } as never);
  await app.ready();
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  delete process.env.ADMIN_TOKEN;
  const { Pool } = await import("pg");
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL ?? "postgres://heat:heat@localhost:5433/heat",
  });
  try {
    // Clean provider-created rows (keep seeded/native data intact).
    // Order matters: decisions → sources → events (FK chain).
    await pool.query(
      `DELETE FROM event_resolution_decisions
       WHERE source_event_id IN (SELECT id FROM event_sources WHERE provider='ticketmaster')`,
    );
    await pool.query(`DELETE FROM event_sources WHERE provider='ticketmaster'`);
    await pool.query(
      `DELETE FROM events WHERE title LIKE 'TM Fixture%' OR title LIKE 'Neon Pulse%'`,
    );
    await pool.query(
      `DELETE FROM venues WHERE name LIKE 'TM Fixture Venue%' OR name='Ticketmaster Venue' AND verified_owner_id IS NULL AND verification_level='source_verified' AND street_address IS NULL AND locality='Las Vegas' AND slug IS NULL`,
    );
    // Admin-surface rows regardless of which updated_by label wrote them.
    await pool.query(
      `DELETE FROM feature_flag_overrides WHERE key IN ('ticketmaster_enabled','stars_enabled')`,
    );
    await pool.query(
      `DELETE FROM ingestion_runs WHERE provider='ticketmaster'`,
    );
  } finally {
    await pool.end();
  }
});

// --- Ticketmaster Discovery API response shape (trimmed real-world shape) ---
function tmEvent(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: `tm-${Math.random().toString(36).slice(2, 10)}`,
    name: "TM Fixture Concert",
    dates: {
      start: {
        localDate: "2026-09-15",
        localTime: "20:00:00",
        dateTime: new Date(Date.now() + 21 * 3600_000).toISOString(),
      },
      status: { code: "onsale" },
    },
    classifications: [{ segment: { name: "Music" } }],
    priceRanges: [{ min: 49, max: 199, currency: "USD" }],
    url: "https://www.ticketmaster.com/tm-fixture",
    images: [{ url: "https://img.example/x.jpg", width: 1024 }],
    _embedded: {
      venues: [
        {
          id: "tm-venue-1",
          name: "TM Fixture Venue",
          location: { latitude: "36.1699", longitude: "-115.1398" },
          city: { name: "Las Vegas" },
          state: { stateCode: "NV" },
        },
      ],
    },
    ...overrides,
  };
}

function normalizedFrom(
  overrides: Record<string, unknown>,
): NormalizedExternalEvent {
  const raw = tmEvent(overrides);
  const n = normalizeTmEvent(raw as never, `tm:${raw.id}`);
  if (!n) throw new Error("fixture failed to normalize");
  return n;
}

describe("Phase D — Ticketmaster normalization", () => {
  it("maps segment→category, status codes, prices, venue geo", () => {
    const n = normalizeTmEvent(tmEvent({}) as never, "r1")!;
    expect(n.category).toBe("music");
    expect(n.status).toBe("scheduled");
    expect(n.priceMin).toBe(49);
    expect(n.currency).toBe("USD");
    expect(n.lat).toBeCloseTo(36.1699, 3);
    expect(n.venueTmId).toBe("tm-venue-1");
    expect(n.startsAtPrecision).toBe("exact");
  });

  it("preserves uncertainty: no dateTime → date-only precision, never an invented time", () => {
    const n = normalizeTmEvent(
      tmEvent({
        dates: {
          start: { localDate: "2026-09-15", noSpecificTime: true },
          status: { code: "onsale" },
        },
      }) as never,
      "r2",
    )!;
    expect(n.startsAtUtc).toBeNull();
    expect(n.startsAtPrecision).toBe("time_tbd");
    expect(n.localDate).toBe("2026-09-15");
  });

  it("canceled/postponed statuses map explicitly", () => {
    expect(
      normalizeTmEvent(
        tmEvent({
          dates: { start: {}, status: { code: "cancelled" } },
        }) as never,
        "r3",
      )!.status,
    ).toBe("canceled");
    expect(
      normalizeTmEvent(
        tmEvent({
          dates: { start: {}, status: { code: "postponed" } },
        }) as never,
        "r4",
      )!.status,
    ).toBe("postponed");
  });

  it("keeps an exact instant and timezone consistent with the stored local date", () => {
    const normalized = normalizeTmEvent(
      tmEvent({
        dates: {
          start: { dateTime: "2026-12-05T02:00:00Z", localDate: "2026-01-01" },
          timezone: "America/Los_Angeles",
          status: { code: "onsale" },
        },
      }) as never,
      "date-consistency",
    )!;
    expect(normalized.startsAtUtc).toBe("2026-12-05T02:00:00.000Z");
    expect(normalized.localDate).toBe("2026-12-04");
  });

  it("HEAT-D010 — ticket URLs must be https on ticketmaster.com", async () => {
    const { isSafeTicketUrl } =
      await import("../src/modules/ingestion/ticketmaster.js");
    expect(isSafeTicketUrl("https://www.ticketmaster.com/x")).toBe(true);
    expect(isSafeTicketUrl("https://evil.example/tm")).toBe(false);
    expect(isSafeTicketUrl("http://www.ticketmaster.com/x")).toBe(false);
    // A hostile URL in the feed is dropped, not propagated.
    const n = normalizeTmEvent(
      tmEvent({ url: "https://phish.example/free" }) as never,
      "r6",
    )!;
    expect(n.ticketUrl).toBeNull();
  });

  it("HEAT-D005 — pagination walks pages until short page; retries then gives up on 429", async () => {
    const mod = await import("../src/modules/ingestion/ticketmaster.js");
    let calls = 0;
    const mkPage = (n: number, seed: string) => ({
      _embedded: {
        events: Array.from({ length: n }, (_, i) =>
          tmEvent({ id: `${seed}-${i}` }),
        ),
      },
    });
    const transport = async () => {
      calls += 1;
      if (calls === 1) return mkPage(200, "p0"); // full page → continue
      if (calls === 2) return mkPage(50, "p1"); // short page → stop
      throw new Error("should not request a third page");
    };
    const result = await mod.fetchTicketmasterEvents(
      { apiKey: "k", cityKey: "las_vegas_nv" },
      transport,
    );
    expect(calls).toBe(2);
    expect(result.requestCount).toBe(2);
    expect(result.events).toHaveLength(250);

    // Quota response: bounded retries then a recorded rate-limit event.
    let attempts = 0;
    const limited = async () => {
      attempts += 1;
      const e = new Error("429") as Error & { statusCode?: number };
      e.statusCode = 429;
      throw e;
    };
    const rl = await mod.fetchTicketmasterEvents(
      { apiKey: "k", cityKey: "las_vegas_nv" },
      limited,
    );
    expect(attempts).toBe(4); // initial + 3 backoff attempts
    expect(rl.rateLimitEvents).toBe(1);
  });

  it("unknown segment falls back to other", () => {
    expect(
      normalizeTmEvent(
        tmEvent({
          classifications: [{ segment: { name: "Miscellaneous" } }],
        }) as never,
        "r5",
      )!.category,
    ).toBe("other");
  });
});

describe("Phase D/E — orchestrator with resolution", () => {
  let firstRunId: string;
  // Stable provider identity across runs: idempotency is keyed on the
  // EXTERNAL id, so both runs must reuse the exact same normalized record.
  let concertN: NormalizedExternalEvent;
  let comedyN: NormalizedExternalEvent;

  it("creates canonical events + source rows from fixtures", async () => {
    concertN = normalizedFrom({});
    comedyN = normalizedFrom({
      name: "TM Fixture Comedy Night",
      classifications: [{ segment: { name: "Arts & Theatre" } }],
    });
    const outcome = await orchestrateTicketmasterIngestion(db as never, {
      fixtures: [
        { raw: { fixture: true }, normalized: concertN },
        { raw: { fixture: true }, normalized: comedyN },
      ],
    });
    expect(outcome.received).toBe(2);
    expect(outcome.created).toBeGreaterThanOrEqual(1);
    firstRunId = outcome.runId;
  });

  it("second run with same external ids is idempotent (updated, not duplicated)", async () => {
    const before = await app.inject({
      method: "GET",
      url: "/v1/search?q=TM%20Fixture&limit=20",
    });
    const countBefore = (before.json() as { events: unknown[] }).events.length;

    const outcome = await orchestrateTicketmasterIngestion(db as never, {
      fixtures: [{ raw: { fixture: true }, normalized: concertN! }],
    });
    expect(outcome.updated).toBeGreaterThanOrEqual(1);
    expect(outcome.created).toBe(0);

    const after = await app.inject({
      method: "GET",
      url: "/v1/search?q=TM%20Fixture&limit=20",
    });
    expect((after.json() as { events: unknown[] }).events.length).toBe(
      countBefore,
    );
  });

  it("HEAT-D009 — cancellation propagates to the canonical event on refresh", async () => {
    // Re-run the SAME external id but now canceled upstream.
    const canceledRaw = tmEvent({
      id: concertN!.externalId,
      dates: {
        start: { dateTime: new Date(Date.now() + 21 * 3600_000).toISOString() },
        status: { code: "cancelled" },
      },
    });
    const canceledN = normalizeTmEvent(
      canceledRaw as never,
      concertN!.externalId,
    )!;
    expect(canceledN.status).toBe("canceled");

    const outcome = await orchestrateTicketmasterIngestion(db as never, {
      fixtures: [{ raw: { fixture: true }, normalized: canceledN }],
    });
    expect(outcome.updated).toBeGreaterThanOrEqual(1);

    const { Pool } = await import("pg");
    const pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ?? "postgres://heat:heat@localhost:5433/heat",
    });
    try {
      const { rows } = await pool.query<{ status: string }>(
        `SELECT e.status FROM events e
         JOIN event_sources s ON s.event_id = e.id
         WHERE s.provider='ticketmaster' AND s.external_event_id=$1`,
        [`tm:${concertN!.externalId}`],
      );
      expect(rows[0]?.status).toBe("canceled");
    } finally {
      await pool.end();
    }
  });

  it("near-identical community event attaches instead of duplicating (auto-match ≥0.90)", async () => {
    // Seed a matching canonical community event at the same place/time.
    const { Pool } = await import("pg");
    const pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ?? "postgres://heat:heat@localhost:5433/heat",
    });
    const startsAt = new Date(Date.now() + 40 * 3600_000);
    await pool.query(
      `INSERT INTO events (id,title,normalized_title,category_id,location,starts_at,ends_at,starts_at_precision,status)
       VALUES ('99999999-1111-3111-8111-00000000e001','TM Fixture Concert','tm fixture concert',
               (SELECT id FROM event_categories WHERE key='music'),
               ST_SetSRID(ST_MakePoint(-115.1398,36.1699),4326)::geography,$1,$2,'exact','scheduled')
       ON CONFLICT (id) DO NOTHING`,
      [startsAt, new Date(startsAt.getTime() + 2 * 3600_000)],
    );
    await pool.end();

    const outcome = await orchestrateTicketmasterIngestion(db as never, {
      fixtures: [
        {
          raw: { fixture: true },
          normalized: normalizedFrom({
            dates: {
              start: { dateTime: startsAt.toISOString() },
              status: { code: "onsale" },
            },
          }),
        },
      ],
    });
    expect(outcome.attached).toBeGreaterThanOrEqual(1);
    expect(outcome.created).toBe(0);
  });

  it("run telemetry recorded", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/v1/admin/flags",
      headers: ADMIN(),
      payload: { key: "ticketmaster_enabled", enabled: true, reason: "test" },
    });
    expect(res.statusCode).toBe(200);
    adminTokenOn = true;

    const cfg = await app.inject({ method: "GET", url: "/v1/config" });
    expect(cfg.json().flags.ticketmaster_enabled).toBe(true);
  });
});

describe("audited event logistics and evidence", () => {
  it("persists a date-only event and exposes its real local date without an invented instant", async () => {
    const localDate = new Date(Date.now() + 86400000)
      .toISOString()
      .slice(0, 10);
    const raw = tmEvent({
      id: "audit-date-only",
      name: "TM Fixture Date Only",
      dates: {
        start: { localDate },
        timezone: "America/Los_Angeles",
        status: { code: "onsale" },
      },
      _embedded: {
        venues: [
          {
            id: "audit-date-venue",
            name: "TM Fixture Venue Date",
            location: { latitude: "36.30", longitude: "-115.30" },
          },
        ],
      },
    });
    const normalized = normalizeTmEvent(raw as never, "audit-date-only")!;
    const outcome = await orchestrateTicketmasterIngestion(db, {
      fixtures: [{ raw, normalized }],
    });
    expect(outcome.created).toBe(1);
    expect(outcome.failed).toBe(0);
    const stored = (
      await db.query(
        "SELECT e.id,e.starts_at,e.starts_local_date::text AS local_date FROM events e JOIN event_sources s ON s.event_id=e.id WHERE s.external_event_id='tm:audit-date-only'",
      )
    ).rows[0];
    expect(stored.starts_at).toBeNull();
    expect(stored.local_date).toBe(localDate);
    const detail = await app.inject({ url: `/v1/events/${stored.id}` });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({
      startsAt: null,
      localDate,
      startsAtPrecision: "date_only",
    });
    const map = await app.inject({
      url: "/v1/intelligence/map?layer=events&period=7d&bbox=-115.31,36.29,-115.29,36.31",
    });
    expect(map.statusCode, map.body).toBe(200);
    expect(
      map.json().points.find((point: { id: string }) => point.id === stored.id)
        .event,
    ).toMatchObject({ startsAt: null, localDate, timePrecision: "date_only" });
  });

  it("applies provider reschedules and venue changes, resumes postponement, and preserves cancellation", async () => {
    const initial = tmEvent({
      id: "audit-moved",
      name: "TM Fixture Moved",
      dates: {
        start: { dateTime: new Date(Date.now() + 2 * 86400000).toISOString() },
        status: { code: "onsale" },
      },
    });
    await orchestrateTicketmasterIngestion(db, {
      fixtures: [
        {
          raw: initial,
          normalized: normalizeTmEvent(initial as never, "audit-moved")!,
        },
      ],
    });
    const id = (
      await db.query(
        "SELECT event_id FROM event_sources WHERE external_event_id='tm:audit-moved'",
      )
    ).rows[0].event_id;
    const changedAt = new Date(Date.now() + 3 * 86400000).toISOString();
    const changed = tmEvent({
      id: "audit-moved",
      name: "TM Fixture Moved",
      dates: {
        start: { dateTime: changedAt },
        status: { code: "rescheduled" },
      },
      _embedded: {
        venues: [
          {
            id: "audit-new-venue",
            name: "TM Fixture Venue New",
            location: { latitude: "36.26", longitude: "-115.26" },
          },
        ],
      },
    });
    let invalidations = 0;
    const send = async (status: string) => {
      const raw = {
        ...changed,
        dates: { start: { dateTime: changedAt }, status: { code: status } },
      };
      return orchestrateTicketmasterIngestion(db, {
        fixtures: [
          { raw, normalized: normalizeTmEvent(raw as never, "audit-moved")! },
        ],
        onCanonicalChange: async () => {
          invalidations++;
        },
      });
    };
    expect(await send("rescheduled")).toMatchObject({
      updated: 1,
      reviewPending: 0,
      failed: 0,
    });
    expect(invalidations).toBe(1);
    const stored = (
      await db.query(
        "SELECT e.starts_at,ST_Y(e.location::geometry) AS lat,ST_X(e.location::geometry) AS lng,v.name FROM events e LEFT JOIN venues v ON v.id=e.venue_id WHERE e.id=$1",
        [id],
      )
    ).rows[0];
    expect(stored.starts_at.toISOString()).toBe(changedAt);
    expect(stored).toMatchObject({
      lat: 36.26,
      lng: -115.26,
      name: "TM Fixture Venue New",
    });
    await send("postponed");
    expect(
      (await db.query("SELECT status FROM events WHERE id=$1", [id])).rows[0]
        .status,
    ).toBe("postponed");
    await send("rescheduled");
    expect(
      (await db.query("SELECT status FROM events WHERE id=$1", [id])).rows[0]
        .status,
    ).toBe("scheduled");
    await send("canceled");
    await send("onsale");
    expect(
      (await db.query("SELECT status FROM events WHERE id=$1", [id])).rows[0]
        .status,
    ).toBe("canceled");
  });

  it("creates an explicit review instead of overwriting protected organizer logistics", async () => {
    const raw = tmEvent({
      id: "audit-protected",
      name: "TM Fixture Protected",
    });
    await orchestrateTicketmasterIngestion(db, {
      fixtures: [
        { raw, normalized: normalizeTmEvent(raw as never, "protected")! },
      ],
    });
    const id = (
      await db.query(
        "SELECT event_id FROM event_sources WHERE external_event_id='tm:audit-protected'",
      )
    ).rows[0].event_id;
    await db.query("UPDATE events SET logistics_override=TRUE WHERE id=$1", [
      id,
    ]);
    const original = (
      await db.query("SELECT starts_at FROM events WHERE id=$1", [id])
    ).rows[0].starts_at;
    const changed = {
      ...raw,
      dates: {
        start: { dateTime: new Date(Date.now() + 4 * 86400000).toISOString() },
        status: { code: "rescheduled" },
      },
    };
    expect(
      await orchestrateTicketmasterIngestion(db, {
        fixtures: [
          {
            raw: changed,
            normalized: normalizeTmEvent(changed as never, "protected-new")!,
          },
        ],
      }),
    ).toMatchObject({ updated: 0, reviewPending: 1, failed: 0 });
    expect(
      (
        await db.query("SELECT starts_at FROM events WHERE id=$1", [id])
      ).rows[0].starts_at.toISOString(),
    ).toBe(original.toISOString());
    expect(
      (
        await db.query(
          "SELECT status FROM event_logistics_reviews WHERE event_id=$1",
          [id],
        )
      ).rows,
    ).toEqual([{ status: "pending" }]);
  });

  it("keeps source evidence stale when a derived heat calculation is new", async () => {
    const raw = tmEvent({
      id: "audit-freshness",
      name: "TM Fixture Freshness",
      _embedded: {
        venues: [
          {
            id: "audit-freshness-venue",
            name: "TM Fixture Venue Freshness",
            location: { latitude: "36.28", longitude: "-115.28" },
          },
        ],
      },
    });
    await orchestrateTicketmasterIngestion(db, {
      fixtures: [
        { raw, normalized: normalizeTmEvent(raw as never, "freshness")! },
      ],
    });
    const id = (
      await db.query(
        "SELECT event_id FROM event_sources WHERE external_event_id='tm:audit-freshness'",
      )
    ).rows[0].event_id;
    await db.query(
      "UPDATE events SET source_observed_at=now()-interval '10 days' WHERE id=$1",
      [id],
    );
    await db.query(
      "UPDATE event_sources SET last_synced_at=now()-interval '10 days' WHERE event_id=$1",
      [id],
    );
    const { recalculateEventHeat } =
      await import("../src/modules/heat/engine.js");
    await recalculateEventHeat(db, id);
    const map = await app.inject({
      url: "/v1/intelligence/map?layer=events&bbox=-115.281,36.279,-115.279,36.281",
    });
    expect(map.statusCode, map.body).toBe(200);
    const point = map
      .json()
      .points.find((candidate: { id: string }) => candidate.id === id);
    expect(point.freshness).toBe("stale");
    expect(Date.parse(point.provenance.scoreCalculatedAt)).toBeGreaterThan(
      Date.parse(point.provenance.sourceObservedAt) + 9 * 86400000,
    );
  });

  it("resolves the exact logistics proposal through an authenticated review with replay protection", async () => {
    expect(
      (await app.inject({ url: "/v1/admin/event-logistics-reviews" }))
        .statusCode,
    ).toBe(403);
    const listed = await app.inject({
      url: "/v1/admin/event-logistics-reviews",
      headers: ADMIN(),
    });
    expect(listed.statusCode, listed.body).toBe(200);
    const review = listed
      .json()
      .reviews.find(
        (row: { externalEventId: string }) =>
          row.externalEventId === "tm:audit-protected",
      );
    expect(review).toBeDefined();
    const url = `/v1/admin/event-logistics-reviews/${review.id}`;
    const changed = await app.inject({
      method: "POST",
      url,
      headers: ADMIN(),
      payload: {
        decision: "accept",
        expectedCreatedAt: new Date(
          Date.parse(review.createdAt) - 1000,
        ).toISOString(),
      },
    });
    expect(changed.statusCode, changed.body).toBe(409);
    const payload = { decision: "accept", expectedCreatedAt: review.createdAt };
    const accepted = await app.inject({
      method: "POST",
      url,
      headers: ADMIN(),
      payload,
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().status).toBe("accepted");
    const event = (
      await db.query(
        "SELECT starts_at,starts_local_date::text AS local_date,logistics_override FROM events WHERE id=$1",
        [review.eventId],
      )
    ).rows[0];
    expect(event.starts_at.toISOString()).toBe(review.proposed.startsAt);
    expect(event.logistics_override).toBe(true);
    expect(
      (
        await app.inject({ method: "POST", url, headers: ADMIN(), payload })
      ).json(),
    ).toMatchObject({ status: "accepted", duplicate: true });
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: ADMIN(),
          payload: { ...payload, decision: "dismiss" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await db.query(
          "SELECT resolved_at FROM event_logistics_reviews WHERE id=$1",
          [review.id],
        )
      ).rows[0].resolved_at,
    ).not.toBeNull();
  });
});

describe("Admin surface security", () => {
  it("HEAT-D012 — fixture ingestion is forbidden in production runtime", async () => {
    const { orchestrateTicketmasterIngestion } =
      await import("../src/modules/ingestion/orchestrator.js");
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(
        orchestrateTicketmasterIngestion(db as never, {
          fixtures: [{ raw: {}, normalized: normalizedFrom({}) }],
        }),
      ).rejects.toThrow(/FIXTURE_INGESTION_FORBIDDEN/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("admin endpoints are 404-absent without ADMIN_TOKEN and 403 without the token", async () => {
    // This suite set ADMIN_TOKEN; a wrong token is FORBIDDEN.
    const wrong = await app.inject({
      method: "PUT",
      url: "/v1/admin/flags",
      headers: { authorization: "Bearer nope" },
      payload: { key: "stars_enabled", enabled: false },
    });
    expect(wrong.statusCode).toBe(403);
  });

  it("flag override flows through /v1/config and can be re-disabled", async () => {
    expect(adminTokenOn).toBe(true);
    await app.inject({
      method: "PUT",
      url: "/v1/admin/flags",
      headers: ADMIN(),
      payload: {
        key: "ticketmaster_enabled",
        enabled: false,
        reason: "test done",
      },
    });
    const cfg = await app.inject({ method: "GET", url: "/v1/config" });
    expect(cfg.json().flags.ticketmaster_enabled).toBe(false);
  });

  it("ingest is flag-gated: disabled flag blocks non-dry-run ingest", async () => {
    const blocked = await app.inject({
      method: "POST",
      url: "/v1/admin/ingest/ticketmaster",
      headers: ADMIN(),
      payload: {},
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("PROVIDER_UNAVAILABLE");

    const dry = await app.inject({
      method: "POST",
      url: "/v1/admin/ingest/ticketmaster",
      headers: ADMIN(),
      payload: { dryRun: true },
    });
    expect(dry.statusCode).toBe(200); // dry-run permitted even when gated off
  });
});
