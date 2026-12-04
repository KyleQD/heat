import { useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { HeatClientError } from "@heat/widget";
import type { HeatDataset } from "@heat/intelligence";
import { absoluteTime, connectionLabels, hostSignInURL, sourceSettingsURL, type SourceConnection, type Workspace, type WorkspaceSubject } from "./data";
import { TASKS, type ViewState } from "./model";

export function ContextChooser({ view, workspaces, loading, error, onRefresh, onApply, onDemo }: {
  view: ViewState; workspaces: Workspace[]; loading: boolean; error: HeatClientError | null; onRefresh: () => void;
  onApply: (workspace: Workspace, subject: WorkspaceSubject | { subjectType: WorkspaceSubject["subjectType"]; subjectId?: undefined } | null) => void; onDemo: () => void;
}) {
  const [workspaceId, setWorkspaceId] = useState(view.workspaceId ?? workspaces[0]?.id ?? "");
  const [subjectValue, setSubjectValue] = useState(view.subjectType ? `${view.subjectType}|${view.subjectId ?? ""}` : "");
  const workspace = workspaces.find(w => w.id === workspaceId) ?? workspaces[0];
  const allowedTypes = view.task === "audience" ? ["artist", "market"] : view.task === "performance" ? ["event", "venue"] : ["artist", "market", "event", "venue"];
  const subjects = workspace?.subjects.filter(subject => allowedTypes.includes(subject.subjectType)) ?? [];
  const subjectValid = subjectValue === "workspace|" || subjects.some(subject => `${subject.subjectType}|${subject.subjectId}` === subjectValue) || (view.task !== "audience" && ["event|", "venue|"].includes(subjectValue));
  const signIn = hostSignInURL(), settings = sourceSettingsURL();
  function submit() {
    if (!workspace) return;
    if (subjectValue === "workspace|") { onApply(workspace, null); return; }
    const [type, id] = subjectValue.split("|");
    const subject = subjects.find(s => s.subjectType === type && s.subjectId === id);
    if (subject) onApply(workspace, subject);
    else if (["event", "venue"].includes(type ?? "") && !id) onApply(workspace, { subjectType: type as "event" | "venue" });
  }
  return <div className="context-chooser"><p className="modal-intro">Choose whose evidence you want to view. Workspace membership is verified by HEAT before any private analytics are returned.</p>
    {loading ? <p role="status">Loading authorized workspaces…</p> : workspaces.length ? <form onSubmit={event => { event.preventDefault(); submit(); }}>
      <label className="form-field"><span>Workspace</span><select value={workspace?.id ?? ""} onChange={event => { setWorkspaceId(event.target.value); setSubjectValue(""); }}>{workspaces.map(w => <option key={w.id} value={w.id}>{w.name} · {w.role}</option>)}</select></label>
      <label className="form-field"><span>{view.task === "audience" ? "Artist or market" : view.task === "performance" ? "Event or venue" : "Subject or workspace setup"}</span><select required value={subjectValid ? subjectValue : ""} onChange={event => setSubjectValue(event.target.value)}><option value="">Choose a subject</option>{subjects.map(subject => <option key={`${subject.subjectType}|${subject.subjectId}`} value={`${subject.subjectType}|${subject.subjectId}`}>{subject.label} · {subject.subjectType}</option>)}{view.task !== "audience" && <><option value="event|">All events in this workspace</option><option value="venue|">All venues in this workspace</option></>}<option value="workspace|">Workspace setup · connect sources first</option></select></label>
      {subjects.length === 0 && <p className="inline-note">No imported {view.task === "audience" ? "artist or market" : "event or venue"} reports are available yet. {settings ? "Open source settings to finish the first import." : "Ask the workspace owner to connect and synchronize an authorized source."}</p>}
      <button className="button primary wide" type="submit" disabled={!subjectValid}>{subjectValue === "workspace|" ? "Review source setup" : "Use this scope"}</button>
    </form> : <div className="connection-empty"><h3>{error?.status === 401 ? "Sign in through your workspace" : "No linked workspaces available"}</h3><p>{error?.message ?? "Your host needs to link your account to a HEAT workspace and grant membership before private reports can appear."}</p>{signIn ? <a className="button primary" href={signIn} target={view.embed ? "_top" : undefined}>Open workspace sign in <ArrowUpRight size={16} /></a> : <p className="inline-note">Workspace sign in is not configured for this deployment. Open HEAT from your signed-in Flow or Tourify workspace, or ask its owner to finish account linkage.</p>}</div>}
    <div className="button-row"><button className="button secondary" onClick={onRefresh} disabled={loading}><RefreshCw size={15} />Refresh access</button>{settings && <a className="button secondary" href={settings} target={view.embed ? "_top" : undefined}>Source settings <ArrowUpRight size={15} /></a>}{signIn && workspaces.length > 0 && <a className="button secondary" href={signIn} target={view.embed ? "_top" : undefined}>Account connection <ArrowUpRight size={15} /></a>}</div>
    <button className="text-button" onClick={onDemo}>Explore {TASKS[view.task].shortLabel.toLowerCase()} with sample data</button>
  </div>;
}

export function SourceHealth({ dataset, view, workspace, connections, loading, error, onRefresh, onScope, onRevoke, onSync }: {
  dataset: HeatDataset | null; view: ViewState; workspace: Workspace | undefined; connections: SourceConnection[]; loading: boolean; error: HeatClientError | null;
  onRefresh: () => void; onScope: () => void; onRevoke?: ((connection: SourceConnection) => void) | undefined;
  onSync?: ((connection: SourceConnection) => void) | undefined;
}) {
  const settings = sourceSettingsURL(), account = hostSignInURL();
  return <div className="source-health"><div className="source-intro"><span className="status-chip">{view.mode === "demo" ? "Sample evidence" : workspace?.name ?? (view.layer === "events" ? "Public discovery" : "Workspace not selected")}</span><h2>Connections & evidence</h2><p>A configured connector, a successful import and fresh evidence describe different things. Each is shown separately.</p></div>
    {view.mode === "demo" && <p className="inline-note">Sample data is generated from illustrative fixtures. These cards do not claim that a provider account is connected.</p>}
    <div className="button-row">{view.mode === "live" && <button className="button secondary" onClick={onScope}>Choose workspace</button>}<button className="button secondary" disabled={loading} onClick={onRefresh}><RefreshCw size={15} />Refresh status</button>{settings && <a className="button primary" href={settings} target={view.embed ? "_top" : undefined}>Manage sources <ArrowUpRight size={15} /></a>}</div>
    {error && <p role="status" className="inline-note">{error.message}</p>}
    {loading && <p role="status">Checking source health…</p>}
    {view.mode === "live" && connections.length > 0 && <section className="connection-grid" aria-label="Workspace source connections">{connections.map(connection => <article key={connection.sourceId} className="connection-card"><header><h3>{connection.label}</h3><span className={`status-chip ${["partial", "authorization_expired", "error", "revoked"].includes(connection.status) ? "warning" : ""}`}>{connectionLabels[connection.status] ?? connection.status.replaceAll("_", " ")}</span></header><dl><div><dt>Last attempt</dt><dd>{absoluteTime(connection.lastAttemptAt)}</dd></div><div><dt>Successful sync</dt><dd>{absoluteTime(connection.lastSuccessfulSyncAt)}</dd></div><div><dt>Source watermark</dt><dd>{absoluteTime(connection.watermarkAt)}</dd></div><div><dt>Accepted / received</dt><dd>{connection.counts.accepted.toLocaleString()} / {connection.counts.received.toLocaleString()}</dd></div><div><dt>Unresolved records</dt><dd>{connection.counts.unresolved.toLocaleString()}</dd></div><div><dt>Coverage</dt><dd>{connection.coverageStatus.replaceAll("_", " ")}</dd></div></dl>
      {connection.recoveryAction && <p className="inline-note">Next action: {connection.recoveryAction.replaceAll("_", " ")}. {settings ? "Use Manage sources to complete this step." : "Your workspace owner can resolve this in the source connection settings."}</p>}
      <div className="button-row">{onSync && ["owner", "editor"].includes(workspace?.role ?? "") && !["revoked", "not_connected"].includes(connection.status) && <button className="button secondary" onClick={() => onSync(connection)}>Request sync</button>}{onRevoke && workspace?.role === "owner" && !["revoked", "not_connected"].includes(connection.status) && <button className="text-button danger" onClick={() => onRevoke(connection)}>Disconnect source</button>}</div>
    </article>)}</section>}
    {dataset?.sources.length ? <section><h3 className="section-title">Sources contributing to this response</h3><div className="connection-grid">{dataset.sources.map(source => <article className="connection-card" key={source.id}><header><h3>{source.label}</h3><span className="status-chip">{source.kind === "demo" ? "Sample" : source.connectionStatus?.replaceAll("_", " ") ?? source.status}</span></header><p>{source.attribution ?? "Source attribution not supplied."}</p><dl><div><dt>Selected evidence</dt><dd>{source.evidenceFreshness ?? (source.status === "stale" ? "stale" : "See location evidence")}</dd></div><div><dt>Selected measurement time</dt><dd>{absoluteTime(source.selectedEvidenceAt)}</dd></div><div><dt>Successful sync</dt><dd>{absoluteTime(source.lastSuccessfulSyncAt)}</dd></div></dl></article>)}</div></section> : <p className="inline-note">No source has contributed to the current response. This does not establish zero demand. Choose a connected scope or inspect import status.</p>}
    {account && <section className="source-availability"><h3>Account connection</h3><p>Manage the account link in your signed-in host. Disconnecting a source is separate from unlinking your account or signing out of Flow or Tourify.</p><a className="button secondary" href={account} target={view.embed ? "_top" : undefined}>Manage account connection <ArrowUpRight size={15} /></a></section>}
    <section className="source-availability"><h3>Supported source contracts</h3><p>Flow activity, Tourify tickets, authorized listener reports and public event listings use distinct definitions. Availability in the catalog does not mean authorization or collection is active. External provider accounts require an implemented authorized importer.</p></section>
    <section className="privacy-panel"><h3>Useful places. Protected people.</h3><p>Private map responses contain approved city or metro aggregates. Audience and presence samples below their release thresholds are withheld. Centering the map on your device does not contribute your location to a presence layer.</p></section>
  </div>;
}
