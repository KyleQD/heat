/** Offline evaluation only. No calibrated forecast is shipped merely because
 * a pace scenario or opportunity index exists. Production promotion requires
 * recorded out-of-time outcomes and a successful, model-bound evaluation. */
export interface ForecastCase {
  eventId: string;
  segment: string;
  forecastAt: string;
  trainingThrough: string;
  outcomeAt: string;
  actual: number;
  predicted: number;
  baseline: number;
  lower: number;
  upper: number;
}
export interface ForecastEvaluation {
  modelVersion: string;
  target: "net-paid-tickets-at-event";
  horizonDays: number;
  evaluatedAt: string;
  status: "passed" | "failed" | "insufficient_evaluation";
  cases: number;
  mae: number | null;
  baselineMae: number | null;
  intervalCoverage: number | null;
  segments: {
    segment: string;
    cases: number;
    mae: number;
    baselineMae: number;
  }[];
  reasons: string[];
}
/** Pilot review policy: refresh evaluation at least quarterly and after model changes. */
export const MAX_FORECAST_EVALUATION_AGE_MS = 90 * 86_400_000;
export function evaluateForecasts(input: {
  modelVersion: string;
  horizonDays: number;
  cases: readonly ForecastCase[];
  asOf: Date | string;
  minimumCases?: number;
  minimumSegmentCases?: number;
  minimumIntervalCoverage?: number;
}): ForecastEvaluation {
  const asOf = new Date(input.asOf).getTime();
  if (
    !Number.isFinite(asOf) ||
    !input.modelVersion.trim() ||
    !Number.isInteger(input.horizonDays) ||
    input.horizonDays < 1 ||
    input.horizonDays > 365
  )
    throw new Error(
      "Valid model version, horizon and evaluation time required",
    );
  for (const value of [input.minimumCases, input.minimumSegmentCases]) {
    if (value != null && (!Number.isSafeInteger(value) || value < 1))
      throw new Error(
        "Evaluation sample thresholds must be positive finite integers",
      );
  }
  if (
    input.minimumIntervalCoverage != null &&
    (!Number.isFinite(input.minimumIntervalCoverage) ||
      input.minimumIntervalCoverage < 0 ||
      input.minimumIntervalCoverage > 1)
  )
    throw new Error(
      "Evaluation coverage threshold must be finite and between zero and one",
    );
  const reasons: string[] = [];
  const records = input.cases.filter((row) => {
    const start = Date.parse(row.forecastAt),
      train = Date.parse(row.trainingThrough),
      end = Date.parse(row.outcomeAt);
    return (
      row.eventId.trim() &&
      row.segment.trim() &&
      [
        start,
        train,
        end,
        row.actual,
        row.predicted,
        row.baseline,
        row.lower,
        row.upper,
      ].every(Number.isFinite) &&
      train <= start &&
      start < end &&
      end <= asOf &&
      Math.abs((end - start) / 86400000 - input.horizonDays) < 1 / 24 &&
      [row.actual, row.predicted, row.baseline, row.lower].every(
        (value) => value >= 0,
      ) &&
      row.upper >= row.lower
    );
  });
  if (records.length !== input.cases.length)
    reasons.push(
      "Invalid, future, leaked-training or wrong-horizon evaluation cases were rejected.",
    );
  if (new Set(records.map((row) => row.eventId)).size !== records.length)
    reasons.push("Each outcome may appear only once in this evaluation.");
  const minimum = Math.max(30, input.minimumCases ?? 30),
    minSegment = Math.max(5, input.minimumSegmentCases ?? 5);
  const minimumCoverage = Math.max(
    0.8,
    Math.min(1, input.minimumIntervalCoverage ?? 0.8),
  );
  if (records.length < minimum)
    reasons.push(
      `At least ${minimum} independent completed outcomes are required.`,
    );
  if (
    new Set(
      records.map((row) => new Date(row.forecastAt).toISOString().slice(0, 10)),
    ).size < 3
  )
    reasons.push(
      "Evaluation must cover at least three distinct forecast dates.",
    );
  const groups = new Map<string, ForecastCase[]>();
  for (const row of records)
    groups.set(row.segment, [...(groups.get(row.segment) ?? []), row]);
  const mean = (rows: readonly ForecastCase[], key: "predicted" | "baseline") =>
    rows.reduce((sum, row) => sum + Math.abs(row[key] - row.actual), 0) /
    rows.length;
  const segments = [...groups].map(([segment, rows]) => ({
    segment,
    cases: rows.length,
    mae: mean(rows, "predicted"),
    baselineMae: mean(rows, "baseline"),
  }));
  for (const segment of segments)
    if (segment.cases < minSegment)
      reasons.push(
        `Segment ${segment.segment} has insufficient evaluated outcomes.`,
      );
    else if (segment.mae > segment.baselineMae)
      reasons.push(
        `Model underperforms the baseline in segment ${segment.segment}.`,
      );
  const mae = records.length ? mean(records, "predicted") : null,
    baselineMae = records.length ? mean(records, "baseline") : null;
  const intervalCoverage = records.length
    ? records.filter(
        (row) => row.actual >= row.lower && row.actual <= row.upper,
      ).length / records.length
    : null;
  if (
    mae !== null &&
    baselineMae !== null &&
    (!Number.isFinite(mae) ||
      !Number.isFinite(baselineMae) ||
      mae > baselineMae)
  )
    reasons.push(
      "Model does not match or improve the declared baseline error.",
    );
  if (intervalCoverage !== null && intervalCoverage < minimumCoverage)
    reasons.push("Prediction intervals miss the required empirical coverage.");
  const insufficient =
    records.length < minimum ||
    segments.some((segment) => segment.cases < minSegment);
  return {
    modelVersion: input.modelVersion,
    target: "net-paid-tickets-at-event",
    horizonDays: input.horizonDays,
    evaluatedAt: new Date(asOf).toISOString(),
    status: reasons.length
      ? insufficient
        ? "insufficient_evaluation"
        : "failed"
      : "passed",
    cases: records.length,
    mae,
    baselineMae,
    intervalCoverage,
    segments,
    reasons,
  };
}
export function assessForecastReadiness(input: {
  evaluation: ForecastEvaluation | null;
  modelVersion: string;
  horizonDays: number;
  metricDefinition: string;
  daysOfHistory: number;
  latestHistoryAt: string;
  asOf: Date | string;
}): { status: "eligible_for_review" | "abstained"; reasons: string[] } {
  const reasons: string[] = [];
  const now = new Date(input.asOf).getTime(),
    latest = Date.parse(input.latestHistoryAt);
  if (
    !input.modelVersion.trim() ||
    !Number.isInteger(input.horizonDays) ||
    input.horizonDays < 1 ||
    input.horizonDays > 365
  )
    reasons.push(
      "A valid model version and supported forecast horizon are required.",
    );
  if (input.metricDefinition !== "paid-tickets-completed-v1")
    reasons.push(
      "Payment-completion history is required; order-created cohorts cannot establish payment velocity.",
    );
  if (!Number.isInteger(input.daysOfHistory) || input.daysOfHistory < 14)
    reasons.push(
      "At least fourteen complete daily payment observations are required.",
    );
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(latest) ||
    latest > now ||
    now - latest > 2 * 86400000
  )
    reasons.push("Recent complete payment history is unavailable.");
  if (
    !input.evaluation ||
    input.evaluation.status !== "passed" ||
    input.evaluation.target !== "net-paid-tickets-at-event" ||
    input.evaluation.modelVersion !== input.modelVersion ||
    input.evaluation.horizonDays !== input.horizonDays
  )
    reasons.push(
      "A passing evaluation for this model version and horizon is required.",
    );
  if (input.evaluation) {
    const evaluation = input.evaluation,
      evaluatedAt = Date.parse(evaluation.evaluatedAt);
    if (
      !Number.isFinite(evaluatedAt) ||
      !Number.isFinite(now) ||
      evaluatedAt > now
    )
      reasons.push("Evaluation time is invalid or in the future.");
    else if (now - evaluatedAt > MAX_FORECAST_EVALUATION_AGE_MS)
      reasons.push(
        "Evaluation evidence is stale; a new time-separated evaluation is required.",
      );
    if (
      !Number.isInteger(evaluation.cases) ||
      evaluation.cases < 30 ||
      ![
        evaluation.mae,
        evaluation.baselineMae,
        evaluation.intervalCoverage,
      ].every((value) => value != null && Number.isFinite(value)) ||
      evaluation.mae! < 0 ||
      evaluation.baselineMae! < 0 ||
      evaluation.mae! > evaluation.baselineMae! ||
      evaluation.intervalCoverage! < 0.8 ||
      evaluation.intervalCoverage! > 1 ||
      evaluation.reasons.length > 0 ||
      evaluation.segments.length === 0 ||
      evaluation.segments.some(
        (segment) =>
          !Number.isInteger(segment.cases) ||
          segment.cases < 5 ||
          !Number.isFinite(segment.mae) ||
          !Number.isFinite(segment.baselineMae) ||
          segment.mae < 0 ||
          segment.baselineMae < 0 ||
          segment.mae > segment.baselineMae,
      )
    )
      reasons.push(
        "Evaluation metrics do not satisfy the minimum independent-outcome, baseline and coverage gates.",
      );
  }
  return {
    status: reasons.length ? "abstained" : "eligible_for_review",
    reasons,
  };
}
