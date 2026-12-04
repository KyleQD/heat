import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowLeft, ArrowUpRight, Bookmark, Check, ChevronDown, CircleHelp, ExternalLink, MapPin, Plus, X } from "lucide-react";
import { METRIC_DEFINITIONS, type HeatDataset, type HeatPoint } from "@heat/intelligence";
import { absoluteTime, compactNumber, eventSchedule, fullNumber, loadEventDetail, measuredPeriod, safeDestination, type PublicEventDetail } from "./data";

export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current; element?.showModal();
    return () => { element?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={dialog} className={`modal-dialog ${wide ? "wide-dialog" : ""}`} aria-labelledby="dialog-title"
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="modal-header"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></header>
    <div className="modal-content">{children}</div>
  </dialog>;
}

export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-orbit" aria-hidden="true"><MapPin size={24} /></span><h2>{title}</h2><div>{children}</div>{action && <div className="empty-actions">{action}</div>}</div>;
}

export function QualityFlags({ point }: { point: HeatPoint }) {
  return <div className="quality-flags">
    <span className={`status-chip confidence-${point.confidence}`}>{point.confidence === "unavailable" ? "Insufficient evidence" : `${point.confidence} confidence`}</span>
    {point.freshness === "stale" && <span className="status-chip warning">Stale evidence</span>}
    {point.score === 0 && <span className="status-chip">Measured zero index</span>}
    {point.comparison && !point.comparison.eligible && <span className="status-chip warning">Comparison limited</span>}
  </div>;
}

export const METRIC_LABELS: Record<string, string> = {
  listeners: "Source-reported listeners", streams: "Streams", views: "Video views", tickets_sold: "Reported ticket quantity", ticket_capacity: "Reported capacity",
  event_interest: "Interest signals", verified_attendance: "Verified attendance", presence: "Regional presence snapshot",
  sellThroughPct: "Reported sell-through (%)", ticketPace: "Comparable ticket change", audience: "Audience component", tickets: "Ticket component", interest: "Interest component", momentum: "Momentum component",
  component_listeners: "Audience index component", component_tickets_sold: "Ticket index component", component_event_interest: "Interest index component",
  component_momentum: "Momentum index component", component_streams: "Stream index component", component_views: "View index component", events: "Published events",
};
function metricLabel(key: string): string { return METRIC_LABELS[key] ?? "Additional reported metric"; }
export function criticalNotices(notices: readonly string[]): string[] {
  return [...new Set(notices.filter(text => /stale|insufficient|missing|suppress|partial|not comparable|incompatible|unavailable|cannot|not a |not predict|not connected|no source|coverage|withheld|different|limited|incomplete|sample|synthetic/i.test(text)))];
}

export function PointEvidence({ point, dataset, onSources }: { point: HeatPoint; dataset: HeatDataset; onSources: () => void }) {
  const sources = dataset.sources.filter(source => point.sourceIds.includes(source.id));
  const definitions = METRIC_DEFINITIONS.filter(definition => point.provenance?.metricDefinitions.includes(definition.id) || definition.id === point.metricDefinition);
  const warnings = criticalNotices([...point.reasons, ...(point.comparison?.reasons ?? [])]);
  return <div className="point-evidence">
    <QualityFlags point={point} />
    {warnings.length > 0 && <section className="evidence-cautions" aria-label="Important evidence limitations"><h3>Before you compare</h3><ul>{warnings.map(reason => <li key={reason}>{reason}</li>)}</ul></section>}
    <dl className="point-facts">
      <div><dt>{point.event ? "Published listing" : "Reported measurement"}</dt><dd>{fullNumber(point.value)} <span>{point.unit}</span></dd></div>
      <div><dt>Location index</dt><dd>{point.score === null ? "Not scored" : `${Math.round(point.score)} / 100`}</dd></div>
      {!point.event && <div><dt>Comparable prior period</dt><dd>{point.trendPct === null ? "Unavailable" : `${point.trendPct > 0 ? "+" : ""}${fullNumber(point.trendPct)}%`}</dd></div>}
      {point.periodStart && point.periodEnd && <div className="full-fact"><dt>{point.event ? "Listing query window" : "Actual measured interval"}</dt><dd>{measuredPeriod(point.periodStart, point.periodEnd)}</dd></div>}
      <div className="full-fact"><dt>Source last observed</dt><dd>{absoluteTime(point.provenance?.sourceObservedAt ?? point.observedAt)}</dd></div>
    </dl>
    <details className="evidence-disclosure"><summary>All signals & definitions <span>{Object.keys(point.metrics).length}</span><ChevronDown size={16} /></summary>
      <div className="disclosure-body"><dl className="metric-breakdown">{Object.entries(point.metrics).map(([key, value]) => <div key={key}><dt>{metricLabel(key)}{!METRIC_LABELS[key] && <small>Source field: {key.replaceAll("_", " ")}</small>}</dt><dd>{fullNumber(value)}{key.startsWith("component_") && value !== null ? " / 100" : ""}</dd></div>)}</dl>
        {definitions.length > 0 ? definitions.map(definition => <article className="definition" key={definition.id}><h4>{definition.unit}</h4><p>{definition.timeBasis}</p><span>{definition.kind} · definition {definition.id}</span></article>) : <p className="muted">This response does not provide a versioned metric definition. Interpret each unit as reported; distinct source cohorts are not a unique combined audience.</p>}
      </div>
    </details>
    <details className="evidence-disclosure"><summary>Why this location <span>{point.reasons.length}</span><ChevronDown size={16} /></summary><div className="disclosure-body"><ul className="reason-list">{point.reasons.map((reason, i) => <li key={`${i}-${reason}`}>{reason}</li>)}</ul></div></details>
    <details className="evidence-disclosure"><summary>Sources, timing & model <span>{sources.length}</span><ChevronDown size={16} /></summary><div className="disclosure-body">
      {sources.length ? sources.map(source => <article className="source-evidence" key={source.id}><h4>{source.label}</h4><p>{source.attribution ?? "Source attribution is not supplied."}</p><dl><div><dt>Connection</dt><dd>{source.connectionStatus?.replaceAll("_", " ") ?? source.status}</dd></div><div><dt>Selected evidence</dt><dd>{source.evidenceFreshness ?? point.freshness}</dd></div><div><dt>Successful sync</dt><dd>{absoluteTime(source.lastSuccessfulSyncAt)}</dd></div></dl></article>) : <p>Attribution is unavailable for the selected record.</p>}
      <dl className="point-facts"><div className="full-fact"><dt>Selected evidence synchronized</dt><dd>{absoluteTime(point.provenance?.sourceSyncedAt)}</dd></div><div className="full-fact"><dt>Score calculated</dt><dd>{absoluteTime(point.provenance?.scoreCalculatedAt)}</dd></div><div className="full-fact"><dt>Score model</dt><dd>{point.provenance?.scoreModelVersion ?? dataset.modelVersion}</dd></div></dl>
      {point.provenance?.observationIds.length ? <details><summary>Observation references ({point.provenance.observationIds.length})</summary><p className="reference-list">{point.provenance.observationIds.join(", ")}</p></details> : null}
      <button className="text-button" onClick={onSources}>Review source health <ArrowUpRight size={15} /></button>
    </div></details>
  </div>;
}

export function SelectedPoint({ point, dataset, headingRef, planned, compared, saved, saving = false, onPlan, onCompare, onSaveEvent, onClose, onSources }: {
  point: HeatPoint; dataset: HeatDataset; headingRef: RefObject<HTMLHeadingElement | null>; planned: boolean; compared: boolean; saved: boolean;
  saving?: boolean;
  onPlan: () => void; onCompare: () => void; onSaveEvent: () => void; onClose: () => void; onSources: () => void;
}) {
  const [detail, setDetail] = useState<PublicEventDetail | null>(null), [detailError, setDetailError] = useState(false), [detailLoading, setDetailLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); setDetail(null); setDetailError(false);
    if (dataset.mode !== "live" || !point.event) { setDetailLoading(false); return; }
    setDetailLoading(true); loadEventDetail(point.event.id, controller.signal).then(result => { if (!controller.signal.aborted) { setDetail(result); setDetailLoading(false); } }).catch(() => { if (!controller.signal.aborted) { setDetailError(true); setDetailLoading(false); } });
    return () => controller.abort();
  }, [point.id, dataset.mode]);
  const currentDetail = detail?.id === point.event?.id ? detail : null;
  const event = currentDetail && point.event ? { ...point.event, startsAt: currentDetail.startsAt, endsAt: currentDetail.endsAt, localDate: currentDetail.localDate ?? point.event.localDate, timePrecision: currentDetail.startsAtPrecision, timezone: currentDetail.timezone, status: currentDetail.status, venueName: currentDetail.venue?.name ?? point.event.venueName, venueAddress: currentDetail.venue?.address ?? point.event.venueAddress } : point.event;
  const schedule = eventSchedule(event);
  const ticketURL = safeDestination(currentDetail?.ticketUrl ?? event?.ticketUrl);
  const candidateDetailURL = safeDestination(event?.detailUrl);
  const detailURL = candidateDetailURL && !new URL(candidateDetailURL).pathname.startsWith("/v1/") && !new URL(candidateDetailURL).pathname.startsWith("/api/") ? candidateDetailURL : null;
  const publicEvent = !!point.event || dataset.layer === "events";
  const pendingLogistics = point.event?.logisticsStatus === "review_pending";
  const directionsURL = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${currentDetail?.routeDestination?.lat ?? point.lat},${currentDetail?.routeDestination?.lng ?? point.lng}`)}`;
  return <article className="selected-details">
    <button className="back-link" onClick={onClose}><ArrowLeft size={16} />Back to results</button>
    <div className="detail-kicker">{publicEvent ? "EVENT DETAIL" : "CITY-LEVEL EVIDENCE"}</div>
    <h2 ref={headingRef} tabIndex={-1} className="detail-title">{point.label}</h2>
    {publicEvent ? <>
      <div className="event-logistics"><div><strong>{schedule.date}</strong><span>{schedule.time}</span></div><div><strong>{event?.venueName ?? "Venue details pending"}</strong><span>{event?.venueAddress ?? "Use the organizer’s listing to confirm the venue."}</span></div></div>
      {event?.status && <span className={`status-chip ${/cancel|postpon/i.test(event.status) ? "warning" : ""}`}>{event.status.replaceAll("_", " ")}</span>}
      {pendingLogistics && <p className="inline-note">A provider logistics update is awaiting review. Confirm the date and venue with the organizer before making travel or ticket plans.</p>}
      {dataset.mode === "demo" ? <p className="inline-note">Illustrative event. No ticket inventory or real event destination is connected.</p> : null}
      <div className="event-actions">
        {ticketURL && dataset.mode === "live" && !pendingLogistics && !/cancel|postpon/i.test(event?.status ?? "") ? <a className="button primary" href={ticketURL} target="_blank" rel="noopener noreferrer">Tickets <ExternalLink size={15} /></a> : <span className="unavailable-action">{dataset.mode === "demo" ? "Sample event" : pendingLogistics ? "Confirm event logistics" : "Ticket link unavailable"}</span>}
        <button className="button secondary" aria-pressed={saved} disabled={saving} onClick={onSaveEvent}>{saved ? <Check size={16} /> : <Bookmark size={16} />}{saving ? "Updating save…" : saved ? "Saved" : "Save event"}</button>
        {dataset.mode === "live" && !pendingLogistics && <a className="button secondary" href={directionsURL} target="_blank" rel="noopener noreferrer">Directions <ArrowUpRight size={15} /></a>}
        {detailURL && dataset.mode === "live" && <a className="text-button" href={detailURL} target="_blank" rel="noopener noreferrer">Organizer’s listing <ExternalLink size={14} /></a>}
      </div>
      {detailLoading && <p className="muted" role="status">Checking current event details…</p>}
      {detailError && <p className="inline-note">Full event details could not refresh. The map’s last published logistics remain visible.</p>}
      {currentDetail && <div className="event-additional">{currentDetail.description && <details className="evidence-disclosure"><summary>About this event <ChevronDown size={16} /></summary><p className="disclosure-body">{currentDetail.description}</p></details>}<dl className="point-facts"><div><dt>Listed price</dt><dd>{currentDetail.priceMin !== null ? `${currentDetail.currency ?? "Currency not supplied"} ${fullNumber(currentDetail.priceMin)}${currentDetail.priceMax !== null && currentDetail.priceMax !== currentDetail.priceMin ? ` – ${fullNumber(currentDetail.priceMax)}` : ""}` : "Not supplied"}</dd></div><div><dt>Age restriction</dt><dd>{currentDetail.ageRestriction ?? "Not supplied"}</dd></div></dl></div>}
    </> : <>
      <div className="market-measure"><strong>{compactNumber(point.value)}</strong><span>{point.unit}</span></div>
      <div className="detail-actions"><button className="button primary" onClick={onPlan} aria-pressed={planned}>{planned ? <Check size={16} /> : <Plus size={16} />}{planned ? "In market plan" : "Add to plan"}</button><button className="button secondary" onClick={onCompare} aria-pressed={compared}>{compared ? "Remove comparison" : "Compare market"}</button></div>
    </>}
    <PointEvidence point={point} dataset={dataset} onSources={onSources} />
  </article>;
}

export function DatasetNotices({ dataset, onOpen }: { dataset: HeatDataset | null; onOpen: () => void }) {
  if (!dataset) return null;
  const critical = criticalNotices(dataset.notices);
  const stale = dataset.points.filter(point => point.freshness === "stale").length;
  const unavailable = dataset.points.filter(point => point.score === null).length;
  const summary = dataset.mode === "demo" ? "Sample data" : stale ? `${stale} stale ${stale === 1 ? "location" : "locations"}` : dataset.coverage?.truncated ? "Partial result coverage" : unavailable ? `${unavailable} unscored locations` : "Evidence & coverage";
  return <button className={`dataset-notice ${stale || unavailable || dataset.coverage?.truncated ? "has-caution" : ""}`} onClick={onOpen} aria-label={`${summary}. Open all ${dataset.notices.length} data notices and coverage details.`}><CircleHelp size={14} /><span>{summary}{critical.length ? ` · ${critical.length} evidence ${critical.length === 1 ? "note" : "notes"}` : ""}</span><ArrowUpRight size={13} /></button>;
}

export function CoverageDetails({ dataset }: { dataset: HeatDataset | null }) {
  return <div className="coverage-details">{dataset ? <>
    <p className="modal-intro">Every caveat from the current response is included below. Missing or suppressed evidence is different from measured zero.</p>
    <ul className="reason-list">{dataset.notices.map((notice, index) => <li key={`${index}-${notice}`}>{notice}</li>)}</ul>
    {dataset.measurement && <dl className="point-facts"><div><dt>Measurement</dt><dd>{dataset.measurement.kind} · {dataset.measurement.timeDirection === "future" ? "upcoming" : dataset.measurement.timeDirection === "past" ? "completed reports" : "latest snapshot"}</dd></div><div className="full-fact"><dt>Query period</dt><dd>{measuredPeriod(dataset.measurement.periodStart, dataset.measurement.periodEnd)}</dd></div></dl>}
    {dataset.comparison?.reasons.length ? <section><h3>Comparison basis</h3><ul className="reason-list">{dataset.comparison.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></section> : null}
    {dataset.coverage && <section><h3>Geographic coverage</h3><p className="muted">Registry {dataset.coverage.registryVersion}. {dataset.coverage.sourceConnected ? "At least one source contributed to this query." : "No source contribution is established for this query."}</p>
      <div className="coverage-list">{dataset.coverage.geographies.map(item => <article key={item.geographyId}><strong>{item.geographyId.replaceAll("_", " ")}</strong><span className="status-chip">{item.status.replaceAll("_", " ")}</span><p>{item.reason}</p></article>)}</div>
    </section>}
  </> : <p>No response is loaded yet. Choose a connected workspace or explore clearly labeled sample data.</p>}</div>;
}
