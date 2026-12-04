# HEAT participant and device validation

**Status:** protocol prepared; no participant sessions or physical-device timings
are claimed in the implementation report. Keep observed results separate from
automated regressions and expert interface review.

## Formative sessions

Recruit two visitors, two artists/tour planners and two organizers who did not
build the feature. Use an authorized staging workspace and clearly identified
sample data for tasks that do not need a live source. Record consent to the
research session without recording private audience or ticket data unnecessarily.

| Participant | Task | Evidence of success |
| --- | --- | --- |
| Visitor | Find an event in a named city in the next week; explain when and where it occurs, then save it. | Correct date/time precision and venue; understands whether the save is local or account-linked; does not infer ticket availability from heat. |
| Visitor | On a phone, open results, inspect evidence, return to the map, and reopen a saved view. | Completes the journey without losing area/selection; can find Save and Back; no hidden map control steals focus. |
| Artist | Connect the intended workspace/artist and compare three candidate markets. | Correct authorized identity and subject; distinguishes source cohort, interval, growth and missing evidence; does not compare incompatible reports as a shared rank. |
| Artist | Create a three-stop plan, add reasons/constraints, change the map layer, reopen and export it. | Ordered stops and notes survive; unavailable evidence is explicit; export contains the complete plan and appropriate data provenance. |
| Organizer | Diagnose a partial or stale import and request a permitted synchronization. | Distinguishes observation freshness from sync state; understands pending versus successful sync; viewer role does not appear able to manage sources. |
| Organizer | Inspect an event reschedule or ticket correction and explain the changed value. | Sees the current logistics and metric definition; understands refund/withdrawal correction and avoids adding overlapping provider inventory. |

For every task record: participant type, build SHA, device/browser, start/end,
completion, assistance, navigation detours, interpretation errors, confidence in
the decision, and the participant's own words. Observe first; ask neutral follow-up
questions after the task. A fast but incorrect interpretation is a failed task.
Do not treat six formative sessions as a population-wide success-rate estimate.

## Device and accessibility matrix

| Surface | Required checks |
| --- | --- |
| iPhone app, supported iOS | Real Flow sign-in callback; session expiry/revocation; foreground/background transitions; event/date-only details; selection and plans; VoiceOver and large text. |
| Mobile web at 320/390px | Map/results switch; saved views; sources; keyboard focus order; 200% zoom; portrait/landscape; denied geolocation; date and confidence readability. |
| Compact widgets, 900×360 and 390×360 | Every essential control stays inside the host; no document overflow; host capability settings respected; expand preserves safe view context; Flow/Tourify surfaces keep layer meanings. |
| Desktop browser | Map and keyboard/list parity; history restoration; five-market comparison; evidence disclosures; download contents; WebGL and compatible renderer. |

## Density and performance record

Run the deterministic 100/500/2,000-point fixtures from
`apps/web/src/dense-fixtures.ts`. The automated map-model tests enforce point ID
preservation, selected-item isolation, cluster/label budgets and a 75ms p95
JavaScript preparation budget. Record this separately from rendering.

For each physical device, record OS/browser, viewport, renderer, network profile,
build SHA, cold/warm state and fixture size. Capture first useful interface, first
usable map, p95 pan/zoom/select response, dropped frames, peak memory and memory
after repeated navigation. Run both normal and constrained network conditions.
Set shipping load/frame/memory budgets from this observed baseline and the
supported device tier; do not label CPU preparation time as map load time or FPS.

## Result entry

Use one entry per observation:

```text
Build SHA:
Session or device ID (non-identifying):
Participant role / device & network:
Task or fixture:
Expected result:
Observed result:
Completion and assistance:
Timing or measurement method:
Interpretation/accessibility issue:
Severity and recommendation ID:
Fix owner and follow-up verification:
```

Reopen the relevant audit item when a task yields the wrong interpretation,
unauthorized data, lost durable state, unreachable controls or an agreed budget
failure. Record a real follow-up session for significant interaction changes;
do not close it solely because a unit test passes.
