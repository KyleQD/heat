import { describe, expect, it, vi } from "vitest";
import { buildTicketAggregatePlan, buildAggregateRemap, createNativeAggregateSender, eventKey, validateNativeAggregateBatch,
  type AuthorizedTicketEvent, type CompleteTicketSnapshot, type NativeAggregateBatch, type NativeIngestCredential,
  type TicketBridgeAuthority, type TicketSaleRow } from "../../../integrations/flow/ticket-bridge.server.js";
import { ingestSchema, validateObservationTimes } from "../../../apps/api/src/modules/intelligence/validation.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const event: AuthorizedTicketEvent = {
  source: { table: "events_v2", id: "event-1" }, canonical: { table: "events_v2", id: "event-1" },
  geographyId: "us-nv-las-vegas", capacity: 100, reportingArtistId: "artist-1",
};
const scope: TicketBridgeAuthority = {
  workspaceId, allowedEventKeys: ["events_v2:event-1"], subjectType: "event", subjectIds: ["events_v2:event-1"],
};
const snapshot: CompleteTicketSnapshot = {
  complete: true, windowStart: "2026-12-01T00:00:00Z", windowEnd: "2026-12-03T00:00:00Z",
  observedAt: "2026-12-03T01:00:00Z", rows: [],
};
const now = "2026-12-04T00:00:00Z";
const sale = (id: string, quantity: number, changes: Partial<TicketSaleRow> = {}): TicketSaleRow => ({
  id, event_table: "events_v2", event_id: "event-1", quantity, payment_status: "completed",
  created_at: "2026-12-01T12:00:00Z", ...changes,
});
function plan(rows: TicketSaleRow[], changes: Partial<Parameters<typeof buildTicketAggregatePlan>[0]> = {}) {
  return buildTicketAggregatePlan({ authority: scope, events: [event], snapshot: { ...snapshot, rows }, now, ...changes });
}
function values(batch: NativeAggregateBatch, metric = "tickets_sold") { return batch.observations.filter(row => row.metric === metric).map(row => row.value); }
const credential: NativeIngestCredential = {
  token: "connector-secret-that-is-at-least-32-characters", sourceId: "tourify", workspaceId,
  subjectType: "event", subjectIds: ["events_v2:event-1"],
};

describe("authorized native ticket aggregation", () => {
  it("counts only net paid quantities and emits known zero days from a complete snapshot", () => {
    const result = plan([
      sale("paid", 8), sale("pending", 9, { payment_status: "pending" }),
      sale("failed", 9, { payment_status: "failed" }), sale("refunded", 5, { payment_status: "refunded" }),
      sale("partial", 7, { payment_status: "partially_refunded", refunded_quantity: 3 }),
    ]);
    expect(values(result.batches[0]!)).toEqual([12, 0]);
    expect(values(result.batches[0]!, "ticket_capacity")).toEqual([100]);
    expect(result.diagnostics.excludedUnpaidRows).toBe(2);
  });
  it("matches the real ingestion schema and completed-window validation", () => {
    const result = plan([sale("paid", 3)]);
    const parsed = ingestSchema.parse(result.batches[0]);
    expect(() => validateObservationTimes(parsed, new Date(now))).not.toThrow();
    expect(() => validateNativeAggregateBatch(result.batches[0]!, credential, now)).not.toThrow();
  });
  it("does not guess ticket quantities from partial money refunds", () => {
    expect(() => plan([sale("partial", 7, { payment_status: "partially_refunded" })])).toThrow("verified refunded ticket quantity");
    expect(() => plan([sale("partial", 7, { refunded_quantity: 8 })])).toThrow();
  });
  it("deduplicates identical transaction IDs", () => {
    const row = sale("txn-1", 3);
    const result = plan([row, { ...row }]);
    expect(values(result.batches[0]!)).toEqual([3, 0]);
    expect(result.diagnostics.duplicateRows).toBe(1);
  });
  it("rejects conflicting versions of one transaction", () => {
    expect(() => plan([sale("txn-1", 3), sale("txn-1", 3, { payment_status: "refunded" })])).toThrow("consistent current snapshot");
  });
  it("rejects a transaction reused for a different canonical event", () => {
    const second = { ...event, source: { table: "events_v2" as const, id: "event-2" }, canonical: { table: "events_v2" as const, id: "event-2" } };
    expect(() => plan([sale("txn-1", 3), sale("txn-1", 3, { event_id: "event-2" })], {
      events: [event, second], authority: { ...scope, allowedEventKeys: [...scope.allowedEventKeys, "events_v2:event-2"], subjectIds: [...scope.subjectIds, "events_v2:event-2"] },
    })).toThrow("Duplicate transaction IDs disagree");
  });
  it("deduplicates verified legacy aliases without doubling event capacity", () => {
    const alias = { ...event, source: { table: "events" as const, id: "legacy-1" } };
    const result = plan([sale("txn-1", 3), sale("txn-1", 3, { event_table: "events", event_id: "legacy-1" })], {
      events: [event, alias], authority: { ...scope, allowedEventKeys: [...scope.allowedEventKeys, "events:legacy-1"] },
    });
    expect(values(result.batches[0]!)).toEqual([3, 0]);
    expect(values(result.batches[0]!, "ticket_capacity")).toEqual([100]);
  });
  it("rejects conflicting event aliases", () => {
    expect(() => plan([], { events: [event, { ...event, capacity: 101 }] })).toThrow("Aliases must agree");
  });
  it("keeps event namespaces distinct when raw IDs coincide", () => {
    expect(eventKey({ table: "events", id: "same" })).not.toBe(eventKey({ table: "events_v2", id: "same" }));
  });
  it("does not publish unknown geography or infer a city", () => {
    const result = plan([sale("paid", 5)], { events: [{ ...event, geographyId: null }] });
    expect(result.batches).toEqual([]);
    expect(result.diagnostics.missingGeographyEventKeys).toEqual(["events_v2:event-1"]);
    expect(() => plan([], { events: [{ ...event, geographyId: "some-ip-derived-place" }] })).toThrow("canonical city");
  });
  it("omits missing capacity while retaining measured sales", () => {
    const result = plan([sale("paid", 5)], { events: [{ ...event, capacity: null }] });
    expect(values(result.batches[0]!)).toEqual([5, 0]);
    expect(values(result.batches[0]!, "ticket_capacity")).toEqual([]);
    expect(result.diagnostics.missingCapacityEventKeys).toEqual(["events_v2:event-1"]);
  });
  it("keeps receipt IDs stable across ordering/retries, and revises refunds in the original day", () => {
    const first = sale("a", 4), second = sale("b", 2);
    const a = plan([first, second]).batches[0]!;
    const b = plan([second, first, first]).batches[0]!;
    expect(a).toEqual(b);
    const corrected = plan([], { snapshot: { ...snapshot, observedAt: "2026-12-03T02:00:00Z", rows: [{ ...first, payment_status: "refunded" }, second] } }).batches[0]!;
    expect(values(corrected)).toEqual([2, 0]);
    expect(corrected.observations[0]?.periodStart).toBe(a.observations[0]?.periodStart);
    expect(corrected.observations[0]?.sourceRecordId).not.toBe(a.observations[0]?.sourceRecordId);
    expect(corrected.observations[0]?.observedAt).toBe("2026-12-03T02:00:00.000Z");
  });
  it("requires a complete closed UTC snapshot", () => {
    expect(() => plan([], { snapshot: { ...snapshot, complete: false } as unknown as CompleteTicketSnapshot })).toThrow("partial pages");
    expect(() => plan([], { snapshot: { ...snapshot, complete: "partial" } as unknown as CompleteTicketSnapshot })).toThrow("partial pages");
    expect(() => plan([], { snapshot: { ...snapshot, windowStart: "2026-12-01T01:00:00Z" } })).toThrow("UTC day");
    expect(() => plan([], { snapshot: { ...snapshot, windowEnd: "2026-12-05T00:00:00Z" } })).toThrow();
    expect(() => plan([sale("outside", 3, { created_at: "2026-11-30T23:59:59Z" })])).toThrow("snapshot window");
  });
  it("rejects all out-of-scope event rows even if unpaid", () => {
    expect(() => plan([sale("unpaid", 1, { event_id: "private-other", payment_status: "pending" })])).toThrow("verified event scope");
    expect(() => plan([], { authority: { ...scope, subjectIds: [] } })).toThrow("verified subject scope");
  });
  it("supports only explicitly authorized sole reporting artists", () => {
    const artistScope: TicketBridgeAuthority = { ...scope, subjectType: "artist", subjectIds: ["artist-1"] };
    const result = plan([sale("a", 5)], { authority: artistScope });
    expect(result.batches[0]?.observations.every(row => row.subjectType === "artist" && row.subjectId === "artist-1")).toBe(true);
    expect(() => plan([], { authority: { ...artistScope, subjectIds: ["artist-other"] } })).toThrow("verified subject scope");
    const { reportingArtistId: _unused, ...withoutOwner } = event;
    expect(() => plan([], { authority: artistScope, events: [withoutOwner] })).toThrow("verified subject scope");
  });
  it("never serializes transaction IDs, buyer details, IPs or exact coordinates", () => {
    const row = { ...sale("private-transaction-id", 5), buyer_email: "person@private.test", ip_address: "192.0.2.10", latitude: 36.1234567 };
    const payload = JSON.stringify(plan([row]).batches);
    expect(payload).not.toContain("private-transaction-id");
    expect(payload).not.toContain("private.test");
    expect(payload).not.toContain("192.0.2.10");
    expect(payload).not.toContain("latitude");
  });
  it("chunks a bounded large export into API-sized batches", () => {
    const events = Array.from({ length: 20 }, (_, i): AuthorizedTicketEvent => ({ ...event,
      source: { table: "events_v2", id: `event-${i}` }, canonical: { table: "events_v2", id: `event-${i}` },
    }));
    const result = plan([], {
      events, authority: { ...scope, allowedEventKeys: events.map(e => eventKey(e.source)), subjectIds: events.map(e => eventKey(e.canonical)) },
      snapshot: { ...snapshot, windowStart: "2026-11-03T00:00:00Z", windowEnd: "2026-12-03T00:00:00Z" },
    });
    expect(result.batches.map(batch => batch.observations.length)).toEqual([500, 120]);
    expect(result.diagnostics.capacityObservations).toBe(20);
  });
});

describe("server-only native ingestion sender", () => {
  const prepared = () => plan([sale("a", 3)]).batches[0]!;
  it("sends only approved aggregates to a fixed HTTPS endpoint with header-only auth", async () => {
    const batch = prepared();
    const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      accepted: batch.observations.length, duplicates: 0, corrected: 0, withdrawn: 0, receivedAt: now, sourceId: "tourify", workspaceId,
    }), { status: 202 }));
    const send = createNativeAggregateSender({ apiOrigin: "https://api.heat.test", credential, fetch: fetcher, now: () => now });
    expect((await send(batch)).accepted).toBe(batch.observations.length);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe("https://api.heat.test/v1/intelligence/ingest");
    const options = fetcher.mock.calls[0]?.[1];
    expect(options).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(options?.headers).toMatchObject({ Authorization: `Bearer ${credential.token}` });
    expect(options?.body).toBe(JSON.stringify(batch));
    expect(options?.body).not.toContain(credential.token);
  });
  it("rejects credential scope and payload extras before any network call", async () => {
    const fetcher = vi.fn();
    const send = createNativeAggregateSender({ apiOrigin: "https://api.heat.test", credential, fetch: fetcher, now: () => now });
    await expect(send({ ...prepared(), workspaceId: "22222222-2222-4222-8222-222222222222" })).rejects.toMatchObject({ code: "CONNECTOR_SCOPE_DENIED" });
    const batch = prepared();
    (batch.observations[0] as unknown as Record<string, unknown>).user_id = "secret-user";
    await expect(send(batch)).rejects.toMatchObject({ code: "UNAPPROVED_FIELD" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not classify ticket records as Flow listening data", () => {
    const batch = { ...prepared(), sourceId: "flow" as const };
    expect(() => validateNativeAggregateBatch(batch, { ...credential, sourceId: "flow" }, now)).toThrow("metric scope");
  });
  it("requires exactly one completed UTC hour for presence, matching ingestion validation", () => {
    const presenceCredential: NativeIngestCredential = { ...credential, sourceId: "flow" };
    const presenceBatch: NativeAggregateBatch = {
      workspaceId, sourceId: "flow", observations: [{
        sourceRecordId: "presence-hour-1", metric: "presence", subjectType: "event", subjectId: "events_v2:event-1",
        geographyId: "us-nv-las-vegas", periodStart: "2026-12-01T00:00:00Z", periodEnd: "2026-12-01T01:00:00Z",
        observedAt: "2026-12-01T02:00:00Z", value: 60, sampleSize: 60, evidence: "observed",
      }],
    };
    expect(() => validateNativeAggregateBatch(presenceBatch, presenceCredential, now)).not.toThrow();
    expect(() => validateObservationTimes(ingestSchema.parse(presenceBatch), new Date(now))).not.toThrow();
    presenceBatch.observations[0]!.periodEnd = "2026-12-01T02:00:00Z";
    expect(() => validateNativeAggregateBatch(presenceBatch, presenceCredential, now)).toThrow("exactly one completed UTC hour");
    expect(() => validateObservationTimes(ingestSchema.parse(presenceBatch), new Date(now))).toThrow("exactly one completed UTC hour");
  });
  it("keeps the exact payload for explicit retries and never automatically retries", async () => {
    const fetcher = vi.fn(async () => { throw new Error(`Network error ${credential.token}`); });
    const send = createNativeAggregateSender({ apiOrigin: "https://api.heat.test", credential, fetch: fetcher, now: () => now });
    await expect(send(prepared())).rejects.toMatchObject({ code: "INGEST_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    try { await send(prepared()); } catch (error) { expect(String(error)).not.toContain(credential.token); }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("bounds request time without retrying", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("abort")), { once: true });
      }));
      const send = createNativeAggregateSender({ apiOrigin: "https://api.heat.test", credential, fetch: fetcher, now: () => now, timeoutMs: 100 });
      const result = expect(send(prepared())).rejects.toMatchObject({ code: "INGEST_TIMEOUT" });
      await vi.advanceTimersByTimeAsync(101);
      await result;
      expect(fetcher).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it.each(["http://api.heat.test", "https://secret@api.heat.test", "https://api.heat.test/?token=secret", "https://api.heat.test/somewhere"])("rejects unfixed or insecure origin %s", apiOrigin => {
    expect(() => createNativeAggregateSender({ apiOrigin, credential })).toThrow();
  });
});

describe("definitions, coverage and atomic remapping", () => {
  const revisionAt = "2026-12-03T02:00:00Z";
  const previous = () => plan([sale("a", 3)]).batches;
  const replacement = (geographyId = "us-ca-los-angeles") => plan([], {
    events: [{ ...event, geographyId }], snapshot: { ...snapshot, observedAt: revisionAt, rows: [sale("a", 3)] },
  }).batches;
  const remap = () => buildAggregateRemap({ previous: previous(), replacement: replacement(), authority: credential,
    observedAt: revisionAt, reason: "Canonical event geography corrected", now });

  it("labels order-created net sales and capacity with distinct registered definitions", () => {
    const rows = previous()[0]!.observations;
    expect(rows.filter(row => row.metric === "tickets_sold").every(row => row.metricDefinition === "net-paid-orders-created-v1")).toBe(true);
    expect(rows.find(row => row.metric === "ticket_capacity")?.metricDefinition).toBe("ticket-capacity-snapshot-v1");
    expect(rows.every(row => row.coverage?.kind === "total" && row.coverage.id === "canonical")).toBe(true);
  });
  it("retires the old city and replaces all evidence in one schema-valid transaction", () => {
    const batch = remap();
    expect(batch.withdrawals).toHaveLength(3); expect(batch.observations).toHaveLength(3);
    expect(batch.withdrawals?.every(row => row.geographyId === "us-nv-las-vegas")).toBe(true);
    expect(batch.observations.every(row => row.geographyId === "us-ca-los-angeles")).toBe(true);
    expect(() => validateObservationTimes(ingestSchema.parse(batch), new Date(now))).not.toThrow();
    expect(() => validateNativeAggregateBatch(batch, credential, now)).not.toThrow();
    expect(batch.withdrawals?.some(row => "value" in row)).toBe(false);
  });
  it("keeps retries immutable and independent of ledger ordering", () => {
    const normal = remap();
    const reversed = buildAggregateRemap({ previous: previous().map(b => ({ ...b, observations: [...b.observations].reverse() })), replacement: replacement().map(b => ({ ...b, observations: [...b.observations].reverse() })),
      authority: credential, observedAt: revisionAt, reason: "Canonical event geography corrected", now });
    expect(reversed).toEqual(normal); expect(remap()).toEqual(normal);
  });
  it("uses ordinary corrections for unchanged natural keys, without tombstoning them", () => {
    const batch = buildAggregateRemap({ previous: previous(), replacement: replacement("us-nv-las-vegas"), authority: credential, observedAt: revisionAt, reason: "Refund correction", now });
    expect(batch.withdrawals).toEqual([]); expect(batch.observations).toHaveLength(3);
  });
  it("supports explicit complete withdrawal without inventing measured zeroes", () => {
    const batch = buildAggregateRemap({ previous: previous(), replacement: [], authority: credential, observedAt: revisionAt, reason: "Source permission withdrawn", now });
    expect(batch.observations).toEqual([]); expect(batch.withdrawals).toHaveLength(3);
  });
  it("rejects omitted ledgers, stale revisions and scopes which no longer authorize the old rows", () => {
    expect(() => buildAggregateRemap({ previous: [], replacement: replacement(), authority: credential, observedAt: revisionAt, reason: "Remap", now })).toThrow("previously acknowledged");
    expect(() => buildAggregateRemap({ previous: previous(), replacement: [], authority: credential, observedAt: snapshot.observedAt, reason: "Withdraw", now })).toThrow("strictly later");
    expect(() => validateNativeAggregateBatch(remap(), { ...credential, subjectIds: ["other-event"] }, now)).toThrow("subject or metric scope");
  });
  it("rejects a remap larger than one atomic batch rather than silently splitting it", () => {
    const old = previous()[0]!;
    const oldRows = Array.from({ length: 251 }, (_, i) => ({ ...old.observations[0]!, sourceRecordId: `old-${i}`, subjectId: `event-${i}` }));
    const newRows = oldRows.map((row, i) => ({ ...row, sourceRecordId: `new-${i}`, geographyId: "us-ca-los-angeles", observedAt: revisionAt }));
    expect(() => buildAggregateRemap({ previous: [{ ...old, observations: oldRows }], replacement: [{ ...old, observations: newRows }], authority: { ...credential, subjectIds: oldRows.map(row => row.subjectId) }, observedAt: revisionAt, reason: "Remap", now })).toThrow("500 total");
  });
  it("allows only explicitly provisioned allocations and rejects body-supplied authority", () => {
    const batch = previous()[0]!;
    batch.observations[0]!.coverage = { kind: "allocation", id: "box-office" };
    expect(() => validateNativeAggregateBatch(batch, credential, now)).toThrow("provisioned");
    expect(() => validateNativeAggregateBatch(batch, { ...credential, allocationIds: ["box-office"] }, now)).not.toThrow();
    batch.observations[0]!.coverage = { kind: "total", id: "not-canonical" };
    expect(() => validateNativeAggregateBatch(batch, credential, now)).toThrow("canonical");
    (batch.observations[0] as unknown as Record<string, unknown>).authorityPriority = 99;
    expect(() => validateNativeAggregateBatch(batch, credential, now)).toThrow("approved aggregate");
  });
  it("rejects definitions from another metric and invalid calendar dates", () => {
    const batch = previous()[0]!;
    batch.observations[0]!.metricDefinition = "stream-count-v1";
    expect(() => validateNativeAggregateBatch(batch, credential, now)).toThrow("definition must match");
    expect(() => plan([sale("a", 3, { created_at: "2026-02-30T12:00:00Z" })])).toThrow("valid calendar date");
  });
  it("verifies withdrawal receipts against the combined operation count", async () => {
    const batch = remap();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ accepted: 3, withdrawn: 3, duplicates: 0, corrected: 0, receivedAt: now, sourceId: "tourify", workspaceId }), { status: 202 }));
    const send = createNativeAggregateSender({ apiOrigin: "https://api.heat.test", credential, fetch: fetcher, now: () => now });
    expect(await send(batch)).toMatchObject({ accepted: 3, withdrawn: 3 });
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ accepted: 0, withdrawn: 0, duplicates: 6, corrected: 0, receivedAt: now, sourceId: "tourify", workspaceId }), { status: 202 }));
    expect((await send(batch)).duplicates).toBe(6);
  });
});
