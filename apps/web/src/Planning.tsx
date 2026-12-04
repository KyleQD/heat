import { ArrowDown, ArrowUp, Check, Download, Plus, Route, Trash2 } from "lucide-react";
import type { HeatDataset, HeatPoint } from "@heat/intelligence";
import { fullNumber, measuredPeriod } from "./data";
import { canRank, movePlanStop, PLAN_LIMIT, resolvePlanStops, straightLineMiles, type MarketPlan } from "./model";
import { QualityFlags } from "./components";

export function ComparisonTable({ points, dataset, plannedIds, onPlan, onRemove, onExport }: {
  points: HeatPoint[]; dataset: HeatDataset | null; plannedIds: string[]; onPlan: (point: HeatPoint) => void; onRemove: (id: string) => void; onExport: () => void;
}) {
  const comparable = canRank(points, dataset?.layer);
  const sourceLabel = (point: HeatPoint) => point.sourceIds.map(id => dataset?.sources.find(source => source.id === id)?.label ?? id).join("; ");
  return <div className="comparison-view">
    <p className="modal-intro">Compare up to five markets. Every column keeps its own measured interval, source coverage and population definition.</p>
    <div className={`comparison-status ${comparable ? "" : "caution"}`}><strong>{comparable ? "Shared comparison basis" : "Review side by side · ranking unavailable"}</strong><p>{comparable ? "The selected reports have compatible measurement definitions, intervals and source coverage." : "These reports do not all share a verified comparison basis. A larger number alone does not establish a stronger market."}</p></div>
    {points.length < 2 && <p className="inline-note">Choose at least two markets from the results to make a comparison.</p>}
    <div className="table-scroll" role="region" aria-label="Market comparison" tabIndex={0}><table className="comparison-table"><caption>Market comparison · {dataset?.mode === "demo" ? "sample evidence" : "authorized evidence"}</caption><thead><tr><th scope="col">Evidence</th>{points.map(point => <th scope="col" key={point.id}><strong>{point.label}</strong><button className="text-button" onClick={() => onRemove(point.id)} aria-label={`Remove ${point.label} from comparison`}>Remove</button></th>)}</tr></thead><tbody>
      <tr><th scope="row">Reported measurement</th>{points.map(p => <td key={p.id}><strong>{fullNumber(p.value)}</strong><span>{p.unit}</span></td>)}</tr>
      <tr><th scope="row">Index</th>{points.map(p => <td key={p.id}>{p.score === null ? "Insufficient evidence" : `${Math.round(p.score)} / 100`}</td>)}</tr>
      <tr><th scope="row">Comparable growth</th>{points.map(p => <td key={p.id}>{p.trendPct === null ? "Unavailable" : `${p.trendPct > 0 ? "+" : ""}${fullNumber(p.trendPct)}%`}</td>)}</tr>
      <tr><th scope="row">Measured interval</th>{points.map(p => <td key={p.id}>{measuredPeriod(p.periodStart, p.periodEnd)}</td>)}</tr>
      <tr><th scope="row">Audience definition</th>{points.map(p => <td key={p.id}>{p.metrics.listeners === undefined ? "No listener report in this layer" : `${fullNumber(p.metrics.listeners)} source-reported listeners; overlapping platforms are not a unique total.`}</td>)}</tr>
      <tr><th scope="row">Ticket history</th>{points.map(p => <td key={p.id}>{fullNumber(p.metrics.tickets_sold)}<span>{p.metricDefinition?.includes("orders-created") ? "Net paid order-created cohort" : "Use the source’s measured ticket definition"}</span></td>)}</tr>
      <tr><th scope="row">Sources</th>{points.map(p => <td key={p.id}>{sourceLabel(p) || "Attribution unavailable"}</td>)}</tr>
      <tr><th scope="row">Evidence quality</th>{points.map(p => <td key={p.id}><QualityFlags point={p} />{p.comparison?.reasons.map(reason => <p key={reason} className="table-note">{reason}</p>)}</td>)}</tr>
      <tr><th scope="row">Venue & logistics</th>{points.map(p => <td key={p.id}>Venue availability, driving route and cost estimates are unverified. Add your constraints to the market plan.</td>)}</tr>
      <tr><th scope="row">Decision</th>{points.map(p => <td key={p.id}><button className="button secondary" onClick={() => onPlan(p)} disabled={plannedIds.includes(p.id)}>{plannedIds.includes(p.id) ? <Check size={15} /> : <Plus size={15} />}{plannedIds.includes(p.id) ? "In plan" : "Add to plan"}</button></td>)}</tr>
    </tbody></table></div>
    <button className="button secondary" disabled={!points.length} onClick={onExport}><Download size={16} />Export comparison CSV</button>
  </div>;
}

export function PlanSummary({ plan, onOpen, onSketch }: { plan: MarketPlan; onOpen: () => void; onSketch: () => void }) {
  return <section className="plan-summary"><div><span className="eyebrow">YOUR MARKET PLAN</span><strong>{plan.stops.length} / {PLAN_LIMIT} cities</strong></div><p>{plan.stops.length ? plan.stops.map(stop => stop.label).join(" → ") : "Add cities from the map or comparison table. Your stops stay saved when the map changes."}</p><div className="button-row"><button className="button secondary" onClick={onOpen}>Open plan</button><button className="button secondary" disabled={!plan.stops.length} onClick={onSketch}><Route size={15} />Route sketch</button></div></section>;
}

export function PlanEditor({ plan, dataset, scopeLabel, onChange, onExport, onSketch }: {
  plan: MarketPlan; dataset: HeatDataset | null; scopeLabel: string; onChange: (plan: MarketPlan) => void;
  onExport: (format: "json" | "csv") => void; onSketch: () => void;
}) {
  const stops = resolvePlanStops(plan, dataset);
  function setConstraint(key: keyof MarketPlan["constraints"], value: string | number | null) { onChange({ ...plan, updatedAt: new Date().toISOString(), constraints: { ...plan.constraints, [key]: value } }); }
  function setStop(id: string, update: Partial<MarketPlan["stops"][number]>) { onChange({ ...plan, updatedAt: new Date().toISOString(), stops: plan.stops.map(stop => stop.id === id ? { ...stop, ...update } : stop) }); }
  const capacity = plan.constraints.targetCapacity;
  const invalidRange = plan.constraints.startDate && plan.constraints.endDate && plan.constraints.startDate > plan.constraints.endDate;
  return <div className="plan-editor">
    <p className="scope-label"><span className="status-chip">{plan.scope.mode === "demo" ? "Sample plan" : "Private workspace plan"}</span>{scopeLabel}</p>
    <label className="form-field"><span>Plan name</span><input value={plan.name} maxLength={80} onChange={e => onChange({ ...plan, name: e.target.value, updatedAt: new Date().toISOString() })} /></label>
    <div className="plan-stats"><div><strong>{stops.length}<small> / {PLAN_LIMIT}</small></strong><span>Ordered city stops</span></div><div><strong>{Math.round(straightLineMiles(stops)).toLocaleString()}<small> mi</small></strong><span>Straight-line sketch</span></div></div>
    <p className="inline-note">City stops, notes and constraints are saved on this device for this scope. Private measurement values are refreshed from authorized queries, not stored with the plan. Driving routes, venue availability and costs remain unverified.</p>
    {stops.length ? <ol className="plan-stops">{stops.map((stop, index) => {
      const leg = index > 0 ? straightLineMiles([stops[index - 1]!, stop]) : 0;
      const dateOutside = stop.targetDate && ((plan.constraints.startDate && stop.targetDate < plan.constraints.startDate) || (plan.constraints.endDate && stop.targetDate > plan.constraints.endDate));
      return <li key={stop.id}><header><span className="stop-number">{index + 1}</span><div><h3>{stop.label}</h3><span className={`stop-status ${stop.status !== "available" ? "muted" : ""}`}>{stop.status === "available" ? `${stop.evidence?.confidence} confidence · current query evidence` : "Outside current query · stop retained"}</span></div><div className="stop-controls"><button className="icon-button" disabled={index === 0} aria-label={`Move ${stop.label} earlier`} onClick={() => onChange(movePlanStop(plan, stop.id, -1))}><ArrowUp size={17} /></button><button className="icon-button" disabled={index === stops.length - 1} aria-label={`Move ${stop.label} later`} onClick={() => onChange(movePlanStop(plan, stop.id, 1))}><ArrowDown size={17} /></button><button className="icon-button danger" aria-label={`Remove ${stop.label} from plan`} onClick={() => onChange({ ...plan, stops: plan.stops.filter(p => p.id !== stop.id), updatedAt: new Date().toISOString() })}><Trash2 size={16} /></button></div></header>
        <div className="form-grid"><label className="form-field"><span>Target date</span><input type="date" value={stop.targetDate} onChange={e => setStop(stop.id, { targetDate: e.target.value })} /></label><label className="form-field"><span>Candidate venue capacity</span><input type="number" min="1" max="1000000" placeholder="Not yet researched" value={stop.venueCapacity ?? ""} onChange={e => setStop(stop.id, { venueCapacity: positiveNumber(e.target.value) })} /></label></div>
        <label className="form-field"><span>Why this stop / next action</span><textarea rows={2} maxLength={1000} value={stop.note} onChange={e => setStop(stop.id, { note: e.target.value })} placeholder="Record the evidence, a venue to contact, or what still needs checking." /></label>
        {index > 0 && <p className={plan.constraints.maxLegMiles && leg > plan.constraints.maxLegMiles ? "validation-note" : "muted"}>{Math.round(leg).toLocaleString()} miles straight-line from the previous city{plan.constraints.maxLegMiles && leg > plan.constraints.maxLegMiles ? " · above your preferred leg distance" : ". Road distance is unavailable."}</p>}
        {dateOutside && <p className="validation-note">This target date is outside the plan’s date range.</p>}
        {capacity && stop.venueCapacity && <p className="muted">User-entered venue capacity is {stop.venueCapacity >= capacity ? "at or above" : "below"} the target of {fullNumber(capacity)}. Capacity does not establish ticket demand or availability.</p>}
      </li>;
    })}</ol> : <div className="inline-empty">No cities yet. Add a market from the map or comparison table.</div>}
    <section className="constraints-section"><h3>Planning constraints</h3><p className="muted">These are your assumptions. HEAT does not infer costs or room availability.</p><div className="form-grid">
      <label className="form-field"><span>Earliest date</span><input type="date" value={plan.constraints.startDate} onChange={e => setConstraint("startDate", e.target.value)} /></label>
      <label className="form-field"><span>Latest date</span><input type="date" value={plan.constraints.endDate} onChange={e => setConstraint("endDate", e.target.value)} /></label>
      <label className="form-field"><span>Target venue capacity</span><input type="number" min="1" value={capacity ?? ""} placeholder="Not set" onChange={e => setConstraint("targetCapacity", positiveNumber(e.target.value))} /></label>
      <label className="form-field"><span>Planning budget (USD)</span><input type="number" min="0" value={plan.constraints.budget ?? ""} placeholder="Not set" onChange={e => setConstraint("budget", positiveNumber(e.target.value, true))} /></label>
      <label className="form-field"><span>Preferred max leg (straight-line miles)</span><input type="number" min="1" value={plan.constraints.maxLegMiles ?? ""} placeholder="Not set" onChange={e => setConstraint("maxLegMiles", positiveNumber(e.target.value))} /></label>
    </div>{invalidRange && <p className="validation-note" role="status">Choose an end date on or after the start date.</p>}<label className="form-field"><span>Constraints & unresolved questions</span><textarea rows={3} maxLength={2000} value={plan.constraints.notes} onChange={e => setConstraint("notes", e.target.value)} placeholder="Availability, travel restrictions, holds, support acts, or budget questions." /></label></section>
    <footer className="plan-actions"><button className="button primary" disabled={!stops.length} onClick={onSketch}><Route size={16} />Show route sketch</button><button className="button secondary" disabled={!stops.length} onClick={() => onExport("csv")}><Download size={16} />Export stops CSV</button><button className="button secondary" disabled={!stops.length} onClick={() => onExport("json")}>Full plan JSON</button></footer>
    <p className="form-hint">Export all stops in their saved order, including unavailable evidence. A Tourify import destination must be configured by your host before a direct planning handoff is available.</p>
  </div>;
}
function positiveNumber(value: string, allowZero = false): number | null { const number = Number(value); return value !== "" && Number.isFinite(number) && (allowZero ? number >= 0 : number > 0) && number <= 1e12 ? number : null; }
