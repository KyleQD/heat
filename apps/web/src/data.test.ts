import { describe, expect, it } from "vitest";
import { createDemoDataset } from "@heat/intelligence";
import { eventSchedule, safeDestination } from "./data";
import { criticalNotices } from "./components";

describe("event precision and surfaced qualifications", () => {
  it("keeps a date-only report on its local calendar date without invented midnight", () => {
    const event = createDemoDataset({ layer: "events" }).points[0]!.event!;
    const schedule = eventSchedule({ ...event, startsAt: null, localDate: "2026-12-12", timePrecision: "date_only", timezone: "America/Los_Angeles" });
    expect(schedule.date).toContain("Dec 12"); expect(schedule.time).toBe("Time to be announced");
    expect(eventSchedule({ ...event, startsAt: null, localDate: null, timePrecision: "date_tbd" }).date).toBe("Date to be announced");
  });
  it("exposes a material caveat regardless of its position", () => {
    expect(criticalNotices(["one", "two", "three", "four", "Stale evidence; partial coverage"])).toEqual(["Stale evidence; partial coverage"]);
  });
  it("rejects unsafe or credential-bearing event destinations", () => {
    expect(safeDestination("javascript:alert(1)", "https://heat.example")).toBeNull();
    expect(safeDestination("https://name:password@example.test", "https://heat.example")).toBeNull();
    expect(safeDestination("https://tickets.example/event", "https://heat.example")).toBe("https://tickets.example/event");
  });
});
