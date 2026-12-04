import { describe, expect, it } from "vitest";
import {
  recalculateEventHeat,
  refreshEventHeatModel,
  SCORING_MODEL_VERSION,
} from "../src/modules/heat/engine.js";
describe("source-prior recalculation invariants", () => {
  it("never feeds a derived attendance high into subsequent calculations", async () => {
    let high: number | null = null,
      score: number | null = null,
      stars = 0,
      needsRebuild = true;
    const writes: unknown[][] = [];
    const db = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes("heat_model_version IS DISTINCT FROM")) {
          expect(values).toEqual([SCORING_MODEL_VERSION, 200]);
          return { rows: needsRebuild ? [{ id: "one" }] : [] };
        }
        if (sql.includes("e.source_attendance_prior"))
          return {
            rows: [
              {
                id: "one",
                starts_at: new Date(Date.now() + 3 * 86400000),
                ends_at: null,
                status: "scheduled",
                verificationLevel: "source_verified",
                sourceCount: 1,
                capacity: 1000,
                venueCapacity: 1000,
                sourceAttendancePrior: null,
                attendanceHigh: high,
              },
            ],
          };
        if (sql.includes("FROM event_stars"))
          return {
            rows: [{ total: String(stars), w15: "0", w1: "0", w6: "0" }],
          };
        if (sql.includes("FROM event_interactions")) return { rows: [] };
        if (sql.includes("SELECT heat_score")) return { rows: [{ score }] };
        if (sql.includes("UPDATE events SET")) {
          needsRebuild = false;
          writes.push(values);
          score = values[1] as number;
          high = values[4] as number;
          expect(sql).not.toContain("updated_at");
          return { rows: [] };
        }
        if (sql.includes("INSERT INTO event_heat_snapshots"))
          return { rows: [] };
        throw Error("Unexpected query");
      },
    };
    for (let pass = 0; pass < 10; pass++)
      await recalculateEventHeat(db as never, "one");
    expect(new Set(writes.map((values) => values[4]))).toEqual(new Set([875]));
    expect(new Set(writes.map((values) => values[1])).size).toBe(1);
    expect(writes[0]?.[6]).toBe(SCORING_MODEL_VERSION);
    stars = 10;
    await recalculateEventHeat(db as never, "one");
    const changed = score;
    expect(changed).not.toBe(writes[0]?.[1]);
    await recalculateEventHeat(db as never, "one");
    expect(score).toBe(changed);
    needsRebuild = true;
    expect(await refreshEventHeatModel(db as never)).toEqual({
      processed: 1,
      failed: 0,
    });
    expect(await refreshEventHeatModel(db as never)).toEqual({
      processed: 0,
      failed: 0,
    });
    expect(score).toBe(changed);
    await expect(refreshEventHeatModel(db as never, 501)).rejects.toThrow();
  });
});
