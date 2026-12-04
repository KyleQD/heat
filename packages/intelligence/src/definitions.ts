import type { Metric, MeasurementKind } from "./types.js";

export const METRIC_DEFINITION_IDS = [
  "source-reported-tickets-v1",
  "net-paid-orders-created-v1",
  "paid-tickets-completed-v1",
  "ticket-capacity-snapshot-v1",
  "source-listener-cohort-v1",
  "stream-count-v1",
  "video-view-count-v1",
  "event-interest-count-v1",
  "verified-attendance-cohort-v1",
  "regional-presence-hour-v1",
  "published-event-listing-v1",
] as const;
export type MetricDefinitionId = (typeof METRIC_DEFINITION_IDS)[number];
export interface MetricDefinition {
  id: MetricDefinitionId;
  metric: Metric | "events";
  kind: MeasurementKind;
  unit: string;
  timeBasis: string;
}
export const METRIC_DEFINITIONS: readonly MetricDefinition[] = [
  {
    id: "source-reported-tickets-v1",
    metric: "tickets_sold",
    kind: "flow",
    unit: "source-reported ticket quantity",
    timeBasis: "Provider reporting window; payment timing is not established",
  },
  {
    id: "net-paid-orders-created-v1",
    metric: "tickets_sold",
    kind: "cohort",
    unit: "net paid tickets by order-created date",
    timeBasis:
      "Current net paid quantity for orders created in the measured window; refunds revise that cohort",
  },
  {
    id: "paid-tickets-completed-v1",
    metric: "tickets_sold",
    kind: "flow",
    unit: "tickets with completed payment",
    timeBasis:
      "Verified payment-completion timestamp; distinct from order creation and refunds",
  },
  {
    id: "ticket-capacity-snapshot-v1",
    metric: "ticket_capacity",
    kind: "stock",
    unit: "reported capacity",
    timeBasis: "Latest subject capacity snapshot",
  },
  {
    id: "source-listener-cohort-v1",
    metric: "listeners",
    kind: "cohort",
    unit: "source-reported listeners",
    timeBasis:
      "One source-reported unique cohort over the complete measured interval",
  },
  {
    id: "stream-count-v1",
    metric: "streams",
    kind: "flow",
    unit: "streams",
    timeBasis: "Completed source reporting interval",
  },
  {
    id: "video-view-count-v1",
    metric: "views",
    kind: "flow",
    unit: "video views",
    timeBasis: "Completed source reporting interval; not unique listeners",
  },
  {
    id: "event-interest-count-v1",
    metric: "event_interest",
    kind: "flow",
    unit: "interest signals",
    timeBasis: "Completed source activity interval; not verified attendance",
  },
  {
    id: "verified-attendance-cohort-v1",
    metric: "verified_attendance",
    kind: "cohort",
    unit: "verified attendance count",
    timeBasis: "One reported attendance cohort, not a current crowd estimate",
  },
  {
    id: "regional-presence-hour-v1",
    metric: "presence",
    kind: "stock",
    unit: "reported aggregate presence",
    timeBasis: "One closed UTC hour; latest qualifying regional snapshot",
  },
  {
    id: "published-event-listing-v1",
    metric: "events",
    kind: "listing",
    unit: "events",
    timeBasis: "Upcoming scheduled event date in its local timezone",
  },
];
export function metricDefinitionFor(
  metric: Metric,
  id?: string,
): MetricDefinition {
  const match = METRIC_DEFINITIONS.find(
    (definition) => definition.id === id && definition.metric === metric,
  );
  return (
    match ??
    METRIC_DEFINITIONS.find((definition) => definition.metric === metric)!
  );
}
export const VIEWPORT_LIMITS = {
  latitude: 85,
  longitude: 180,
  privateLongitudeSpan: 100,
  privateLatitudeSpan: 65,
  eventsLongitudeSpan: 45,
  eventsLatitudeSpan: 15,
  minZoom: 0,
  maxZoom: 22,
} as const;
export const RECOVERY_ACTIONS = {
  AUTH_REQUIRED: "sign_in",
  WORKSPACE_ACCESS_DENIED: "choose_workspace",
  CONNECTION_REQUIRED: "connect_source",
  INTELLIGENCE_DISABLED: "connect_source",
  INTELLIGENCE_NOT_READY: "contact_workspace_owner",
  QUERY_TOO_BROAD: "narrow_scope",
  VIEWPORT_TOO_BROAD: "zoom_in",
  INVALID_VIEWPORT: "choose_supported_area",
  RATE_LIMITED: "wait",
  CONNECTOR_REVOKED: "reconnect_source",
} as const;
