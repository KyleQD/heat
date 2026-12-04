import { describe, expect, it } from "vitest";
import { createLocationSchema, navigationStartRequestSchema, routePreviewRequestSchema, starResponseSchema } from "../src/index.js";

// This real deterministic seed ID is already persisted and referenced by /v1.
const legacyEventId = "5773dbc5-4c83-3c1c-44d3-5d7ef24d6b65";
const rfcEventId = "11111111-1111-4111-8111-111111111111";
const route = { origin: { lat: 36.16, lng: -115.14 }, modes: ["drive"] };

describe("persisted identifier compatibility after Zod 4", () => {
  it("accepts legacy event identifiers in route and star contracts", () => {
    expect(routePreviewRequestSchema.safeParse({ ...route, eventId: legacyEventId }).success).toBe(true);
    expect(starResponseSchema.safeParse({ eventId: legacyEventId, starred: true, starCount: 1 }).success).toBe(true);
  });

  it("retains RFC identifiers and rejects malformed database identifiers", () => {
    expect(routePreviewRequestSchema.safeParse({ ...route, eventId: rfcEventId }).success).toBe(true);
    expect(routePreviewRequestSchema.safeParse({ ...route, eventId: "not-a-database-id" }).success).toBe(false);
  });

  it("preserves legacy venue references without changing persisted values", () => {
    const location = createLocationSchema.parse({ lat: 36.16, lng: -115.14, venueId: legacyEventId });
    expect(location.venueId).toBe(legacyEventId);
  });

  it("keeps newly generated route request IDs RFC validated", () => {
    const navigation = { eventId: legacyEventId, mode: "drive", provider: "apple_maps" };
    expect(navigationStartRequestSchema.safeParse({ ...navigation, routeRequestId: rfcEventId }).success).toBe(true);
    expect(navigationStartRequestSchema.safeParse({ ...navigation, routeRequestId: legacyEventId }).success).toBe(false);
  });
});
