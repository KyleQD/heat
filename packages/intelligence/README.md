# HEAT shared intelligence domain

`@heat/intelligence` is the pure TypeScript contract and aggregation engine shared by the API, web map, widgets, and native clients. It contains no credentials, database calls, user coordinates, or automatic provider connections.

## Scope and provenance

`buildHeatDataset` requires a trusted `workspaceId`. An artist scope must include its namespace: use `artistId`, or `subjectType: "artist"` with `subjectId`. A typed workspace report may omit `subjectId` to include all events, artists, venues, or markets of that type. The production API requires `subjectType` for private queries. The engine independently refuses an untyped mixture of parent artist summaries and event/venue breakdowns; summing those reports could double-count the same activity.

Observations reference reviewed public geography IDs. Each carries a source, immutable source-record identity, subject namespace/ID, metric, exact measured window, observation timestamp, count, sample size, and evidence type. Source identity and authorization are enforced by the API before calling this package. The engine still filters workspace and subject explicitly.

## Period semantics

`24h`, `7d`, and `30d` request periods of those durations. They do not authorize prorating a larger aggregate into a smaller one.

- Completed disjoint source windows that fall within the requested lookback may be added for additive metrics such as ticket sales and streams. Partial measured coverage is disclosed.
- A completed source report exactly matching the requested duration remains eligible when its end falls inside the selected lookback, even if its start is earlier than the rolling cutoff. This preserves a complete daily report published after midnight when the user opens a 24-hour view later that day.
- The latest eligible full-duration report replaces overlapping shorter reports for the same source and subject. A partial tail is not added to it, which would silently extend the requested duration.
- A weekly or monthly listener cohort is never substituted for a daily cohort. Unique listeners are never prorated or added across days/providers.
- A trend requires the same source mix, subject scope, and measured coverage shifted by exactly the requested duration. Different providers or missing baselines produce `null`; growth from a measured zero baseline is not fabricated as a percentage.
- Presence uses only completed, non-overlapping UTC hour buckets, with the latest qualifying snapshot shown. Presence freshness is bounded to two hours regardless of the selected longer analytics period.

`HeatDataset.generatedAt` is the time of response calculation. `HeatPoint.observedAt` is the latest supporting report/observation timestamp. The optional `HeatPoint.periodStart` and `periodEnd` expose the actual measured bounds behind the primary value, and should be displayed when available. For an opportunity score using multiple components, these dates are the outer bounds of the contributing source windows; they do not assert continuous coverage or a deduplicated audience. Reasons disclose completed-report and partial-coverage semantics. Public event adapters may omit these optional fields because their period is a forward-looking event schedule.

Freshness uses measurement end times as well as observation timestamps. Re-importing an old report does not make the underlying activity fresh. `getFreshnessThresholdMs(period, metric?)` is shared with API source metadata so the source panel and map agree.

## Metric semantics

- **Listeners:** one widest, most recent reported cohort per market, choosing a single same-window source report rather than inventing a union. Dataset totals remain `null`. Streams and video views stay separate context metrics.
- **Tickets:** additive disjoint sales windows. Corrections replace earlier reports; retries and overlapping snapshots do not inflate totals. Source adapters must use canonical subject identity and avoid re-emitting cumulative lifetime totals as daily activity.
- **Capacity:** latest snapshot per canonical subject across repeated sources, then summed across distinct selected subjects in a typed report. Capacity is never added across time. Different sales/capacity subject coverage is disclosed and does not support a sell-through percentage.
- **Presence:** latest qualifying hourly aggregate, never summed across timestamps or providers. A verified attendance count is not a claim that those people are currently present.
- **Opportunity:** fixed, bounded benchmarks combining at least two distinct signal families. Streams plus views are one audience family, not two independent demand signals. Scores do not change merely because unrelated markets enter a viewport. They are planning indices, not turnout or sellout probabilities.

## Privacy and missing observations

Audience observations require a cohort of at least 20; presence/attendance observations require at least 50. Suppression happens before aggregation and before contextual metrics or score components are returned. Corrections are resolved before suppression so an old larger report cannot survive a later small-cohort correction. These are conservative product thresholds, not a mathematical anonymity guarantee.

Missing or suppressed measurements remain absent or `null`. A measured zero ticket count remains zero. Raw observations and source-subject identifiers do not appear in map points.

## Explicit demonstration mode

`createDemoDataset` produces labeled synthetic data for nine markets and five fictional Las Vegas events. It uses a separate demo workspace and source provenance. Its default timestamp is fixed for reproducibility; callers may supply `asOf` to move the synthetic windows. Live API calls must never silently use demo data as a fallback.

## Validation

Run `npm run test --workspace @heat/intelligence` and `npm run typecheck --workspace @heat/intelligence`. The tests cover scope isolation, duplicate/revision semantics, privacy thresholds, source-specific listener cohorts, actual reporting windows, comparable trends, capacity snapshots, presence buckets, stable scoring, deterministic demos, and bounded pace scenarios.
