import { describe, expect, it } from "vitest";
import {
  assessForecastReadiness,
  evaluateForecasts,
  type ForecastCase,
} from "./forecast-evaluation.js";
const cases: ForecastCase[] = Array.from({ length: 30 }, (_, index) => ({
  eventId: `event-${index}`,
  segment: index < 15 ? "small" : "large",
  forecastAt: new Date(Date.UTC(2026, 9, 1 + index)).toISOString(),
  trainingThrough: "2026-09-01T00:00:00Z",
  outcomeAt: new Date(Date.UTC(2026, 9, 8 + index)).toISOString(),
  actual: 100,
  predicted: 95,
  baseline: 80,
  lower: 85,
  upper: 115,
}));
const input = {
  modelVersion: "candidate-1",
  horizonDays: 7,
  cases,
  asOf: "2026-12-04T18:00:00Z",
};
describe("forecast promotion gates", () => {
  it("evaluates completed time-separated cases against a declared baseline", () => {
    expect(evaluateForecasts(input)).toMatchObject({
      status: "passed",
      mae: 5,
      baselineMae: 20,
      intervalCoverage: 1,
      cases: 30,
    });
  });
  it("rejects leakage, repeated outcomes and insufficient segment evidence", () => {
    expect(
      evaluateForecasts({
        ...input,
        cases: cases.map((row) => ({ ...row, trainingThrough: row.outcomeAt })),
      }).status,
    ).toBe("insufficient_evaluation");
    expect(
      evaluateForecasts({ ...input, cases: [...cases.slice(0, 29), cases[0]!] })
        .status,
    ).toBe("failed");
    expect(
      evaluateForecasts({ ...input, cases: cases.slice(0, 3) }).status,
    ).toBe("insufficient_evaluation");
  });
  it("fails a worse model or uncalibrated intervals", () => {
    expect(
      evaluateForecasts({
        ...input,
        cases: cases.map((row) => ({ ...row, predicted: 60 })),
      }).status,
    ).toBe("failed");
    expect(
      evaluateForecasts({
        ...input,
        cases: cases.map((row) => ({ ...row, upper: 90 })),
      }).status,
    ).toBe("failed");
  });
  it("abstains without model-bound evaluation and payment-time history", () => {
    const request = {
      evaluation: evaluateForecasts(input),
      modelVersion: "candidate-1",
      horizonDays: 7,
      metricDefinition: "paid-tickets-completed-v1",
      daysOfHistory: 14,
      latestHistoryAt: "2026-12-04T00:00:00Z",
      asOf: input.asOf,
    };
    expect(assessForecastReadiness(request).status).toBe("eligible_for_review");
    expect(
      assessForecastReadiness({
        ...request,
        metricDefinition: "net-paid-orders-created-v1",
      }).status,
    ).toBe("abstained");
    expect(
      assessForecastReadiness({ ...request, evaluation: null }).status,
    ).toBe("abstained");
  });
  it("rejects nonfinite thresholds instead of bypassing evaluation gates", () => {
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(() =>
        evaluateForecasts({ ...input, minimumCases: value }),
      ).toThrow();
      expect(() =>
        evaluateForecasts({ ...input, minimumSegmentCases: value }),
      ).toThrow();
      expect(() =>
        evaluateForecasts({ ...input, minimumIntervalCoverage: value }),
      ).toThrow();
    }
    expect(() => evaluateForecasts({ ...input, minimumCases: 1.5 })).toThrow();
    expect(() =>
      evaluateForecasts({ ...input, minimumIntervalCoverage: 1.1 }),
    ).toThrow();
  });
  it("abstains for invalid, future, stale or malformed evaluation evidence", () => {
    const evaluation = evaluateForecasts(input);
    const request = {
      evaluation,
      modelVersion: "candidate-1",
      horizonDays: 7,
      metricDefinition: "paid-tickets-completed-v1",
      daysOfHistory: 14,
      latestHistoryAt: "2026-12-04T00:00:00Z",
      asOf: input.asOf,
    };
    for (const evaluatedAt of [
      "not-a-date",
      "2027-01-01T00:00:00Z",
      "2026-08-01T00:00:00Z",
    ]) {
      expect(
        assessForecastReadiness({
          ...request,
          evaluation: { ...evaluation, evaluatedAt },
        }).status,
      ).toBe("abstained");
    }
    expect(
      assessForecastReadiness({
        ...request,
        evaluation: { ...evaluation, mae: NaN },
      }).status,
    ).toBe("abstained");
    expect(
      assessForecastReadiness({
        ...request,
        evaluation: { ...evaluation, intervalCoverage: 0.1 },
      }).status,
    ).toBe("abstained");
  });
});
