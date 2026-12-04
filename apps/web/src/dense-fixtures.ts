import type { HeatPoint } from "@heat/intelligence";

/** Deterministic synthetic city events; never used as an implicit live-data fallback. */
export function denseEventFixture(count: 100 | 500 | 2000): HeatPoint[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `fixture-event-${String(index).padStart(4, "0")}`, label: `Synthetic event ${index + 1}`,
    lat: 36.11 + (index % 25) * .004, lng: -115.24 + (Math.floor(index / 25) % 40) * .004,
    value: 1, score: index % 17 === 0 ? null : index % 11 === 0 ? 0 : (index * 37) % 101, unit: "events", confidence: index % 17 === 0 ? "unavailable" as const : index % 7 === 0 ? "low" as const : "high" as const,
    freshness: index % 7 === 0 ? "stale" as const : "fresh" as const, observedAt: "2026-12-04T18:00:00.000Z", sampleSize: null, trendPct: null,
    reasons: ["Synthetic performance fixture; not a real event."], metrics: {}, sourceIds: ["performance-fixture"],
  }));
}
