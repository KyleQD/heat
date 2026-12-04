import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Activity, AudioLines, Bookmark, Check, ChevronDown, CircleHelp, Clock3, Compass, Copy, Database, Download, Flame, Globe2, Layers3, Link2, LockKeyhole, MapPin, Navigation, Plus, Radio, RefreshCw, Route, Search, SlidersHorizontal, Ticket, Trash2, TrendingUp, Users, X } from "lucide-react";
import { LAYERS, getLayer, type HeatDataset, type HeatPoint, type LayerId, type Period } from "@heat/intelligence";
import { MapCanvas } from "./MapCanvas";
import { compactNumber, fullNumber, initialBounds, initialView, initialZoom, loadDataset, measuredPeriod, periodLabel, readSavedViews, relativeTime, saveViews, updateViewUrl, type SavedView, type ViewState } from "./data";

const layerIcons: Record<LayerId, typeof Flame> = { events: Flame, tickets: Ticket, listeners: AudioLines, momentum: TrendingUp, opportunity: Route, presence: Users };
const layerTitles: Record<LayerId, string> = { events: "Event activity", tickets: "Ticket demand", listeners: "Audience", momentum: "Momentum", opportunity: "Tour potential", presence: "Community" };
const layerDescriptions: Record<LayerId, string> = {
  events: "Discover the places drawing attention, from local rooms to the city’s biggest stages.",
  tickets: "See where ticket demand is building across your authorized events.",
  listeners: "Find the cities listening to your artists. Reported audiences remain source-specific.",
  momentum: "Compare activity with the preceding period to find markets gaining pace.",
  opportunity: "Compare audience, ticket demand, and interest to build your next tour shortlist.",
  presence: "Explore coarse community activity where enough people have opted in.",
};
type Section = "explore" | "planner" | "saved" | "sources";
type Modal = "method" | "save" | "embed" | null;

export function App() {
  const [view, setView] = useState<ViewState>(initialView);
  const [section, setSection] = useState<Section>("explore");
  const [dataset, setDataset] = useState<HeatDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [modal, setModal] = useState<Modal>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [fitToken, setFitToken] = useState(0);
  const [bounds, setBounds] = useState<[number, number, number, number] | undefined>();
  const [initialViewport] = useState(() => ({ bounds: initialBounds(), zoom: initialZoom() }));
  const [mapZoom, setMapZoom] = useState<number | undefined>(initialZoom);
  const [queryZoom, setQueryZoom] = useState<number | undefined>(initialZoom);
  const [queryBounds, setQueryBounds] = useState<[number, number, number, number] | undefined>(initialBounds);
  const [saved, setSaved] = useState<SavedView[]>(readSavedViews);
  const [viewName, setViewName] = useState("");
  const [shortlist, setShortlist] = useState<string[]>([]);
  const [embedTheme, setEmbedTheme] = useState<"flow" | "tourify" | "heat">("flow");
  const [mobileList, setMobileList] = useState(false);
  const [minConfidence, setMinConfidence] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const layer = getLayer(view.layer)!;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setDataset(null); setSelectedId(null);
    updateViewUrl(view);
    loadDataset(view, controller.signal, queryBounds, queryZoom).then(result => {
      if (!controller.signal.aborted) { setDataset(result); setLoading(false); }
    }).catch(reason => {
      if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : "This layer could not be loaded."); setLoading(false); }
    });
    return () => controller.abort();
  }, [view.layer, view.period, view.mode, view.workspaceId, view.subjectId, view.subjectType, refresh, queryBounds, queryZoom]);

  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setModal(null); setFiltersOpen(false); }
      if ((event.metaKey || event.ctrlKey) && event.key === "k") { event.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const points = useMemo(() => (dataset?.points ?? []).filter(p =>
    p.label.toLowerCase().includes(query.toLowerCase().trim()) && (!minConfidence || p.confidence === "high")
  ).sort((a, b) => (b.score ?? -1) - (a.score ?? -1)), [dataset, query, minConfidence]);
  const selected = points.find(p => p.id === selectedId) ?? null;
  const routePoints = shortlist.flatMap(id => dataset?.points.find(p => p.id === id) ?? []);
  const totalInView = view.layer === "listeners" || view.layer === "presence" ? points.some(p => p.value !== null) ? Math.max(...points.flatMap(p => p.value === null ? [] : [p.value])) : null : points.some(p => p.value !== null) ? points.reduce((sum, p) => sum + (p.value ?? 0), 0) : null;
  const accentStyle = { "--layer": layer.color, "--layer-soft": layer.color + "1a" } as CSSProperties;

  function changeLayer(id: LayerId) {
    setView(v => ({ ...v, layer: id })); setQuery(""); setQueryBounds(undefined); setMinConfidence(false); setSelectedId(null);
  }
  function navigate(next: Section) {
    setSection(next); setMobileList(false);
    if (next === "planner") changeLayer("opportunity");
  }
  function toggleShortlist(id: string) {
    setShortlist(current => current.includes(id) ? current.filter(v => v !== id) : current.length < 8 ? [...current, id] : current);
  }
  function handleSave() {
    const name = viewName.trim() || `${layerTitles[view.layer]} · ${periodLabel[view.period]}`;
    const next: SavedView[] = [{ id: crypto.randomUUID(), name, layer: view.layer, period: view.period, mode: view.mode, savedAt: new Date().toISOString() }, ...saved].slice(0, 30);
    if (!saveViews(next)) { setToast("Your browser could not save this view. Check storage permissions."); return; }
    setSaved(next); setModal(null); setViewName(""); setToast("View saved on this device.");
  }
  function removeSaved(id: string) {
    const next = saved.filter(item => item.id !== id);
    if (saveViews(next)) setSaved(next); else setToast("The saved view could not be removed.");
  }
  async function copy(text: string, label: string) {
    try { await navigator.clipboard.writeText(text); setToast(label); } catch { setToast("Clipboard access is unavailable. Select and copy the text instead."); }
  }
  function exportData() {
    if (!dataset) return;
    const payload = { ...dataset, points, exportedAt: new Date().toISOString(), ...(section === "planner" ? { tourShortlist: routePoints.map(p => ({ id: p.id, label: p.label })) } : {}) };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `heat-${view.layer}-${view.period}-${view.mode}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setToast(`${view.mode === "demo" ? "Sample" : "Authorized"} data exported with source information.`);
  }

  const embedUrl = new URL(window.location.origin + window.location.pathname);
  embedUrl.searchParams.set("embed", "1"); embedUrl.searchParams.set("theme", embedTheme);
  embedUrl.searchParams.set("layer", view.layer); embedUrl.searchParams.set("period", view.period); embedUrl.searchParams.set("mode", view.mode);
  // Private live widgets inherit their verified workspace through their host, never a secret URL.
  const embedCode = `<iframe src="${embedUrl.toString()}" title="HEAT ${layerTitles[view.layer]} map" width="100%" height="460" style="border:0;border-radius:18px" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;

  return <div className={`app-shell theme-${view.theme} ${view.embed ? "is-embed" : ""}`} style={accentStyle}>
    {!view.embed && <aside className="app-rail" aria-label="Main navigation">
      <button className="brand-glyph" aria-label="HEAT home" onClick={() => navigate("explore")}><Flame size={28} strokeWidth={1.7} fill="currentColor" /></button>
      <div className="rail-navigation">
        <RailButton active={section === "explore"} label="Explore" icon={Compass} onClick={() => navigate("explore")} />
        <RailButton active={section === "planner"} label="Tour planner" icon={Route} onClick={() => navigate("planner")} />
        <RailButton active={section === "saved"} label="Saved views" icon={Bookmark} onClick={() => navigate("saved")} />
        <RailButton active={section === "sources"} label="Data sources" icon={Database} onClick={() => navigate("sources")} />
      </div>
      <div className="rail-bottom"><RailButton label="How HEAT works" icon={CircleHelp} onClick={() => setModal("method")} /><div className="avatar" aria-label="HEAT workspace">H</div></div>
    </aside>}

    <div className="app-body">
      <header className="app-header">
        <button className="wordmark" onClick={() => navigate("explore")} aria-label="HEAT explore">HEAT<span>location intelligence</span></button>
        {!view.embed && <div className="ecosystem-label">Flow <span> / </span> Tourify <span> / </span> HEAT</div>}
        <div className="header-actions">
          <label className={`mode-select ${view.mode === "demo" ? "demo" : "live"}`}><span className="mode-dot" /><select aria-label="Data mode" value={view.mode} onChange={e => { setView(v => ({ ...v, mode: e.target.value as "demo" | "live" })); setShortlist([]); }}><option value="demo">Sample data</option><option value="live">Live workspace</option></select><ChevronDown size={13} /></label>
          {!view.embed && <button className="icon-button" title="Share this view" aria-label="Copy link to this view" onClick={() => { const url = new URL(window.location.href); url.searchParams.delete("workspaceId"); url.searchParams.delete("subjectId"); url.searchParams.delete("subjectType"); void copy(url.toString(), "View link copied. Private workspace details are excluded."); }}><Link2 size={18} /></button>}
        </div>
      </header>

      {(section === "explore" || section === "planner") && <main className="explore-page">
        {!view.embed && <div className="page-heading"><div><div className="eyebrow">{section === "planner" ? "MARKET INTELLIGENCE" : "THE WORLD, IN CONTEXT"}</div><h1>{section === "planner" ? "Plan your next markets" : "Explore"}<span className="heading-period">{view.layer === "events" ? view.mode === "demo" ? "Las Vegas + beyond" : "Published events" : "Across your markets"}</span></h1></div><div className="heading-actions"><button className="button secondary" onClick={() => { setViewName(`${layerTitles[view.layer]} · ${periodLabel[view.period]}`); setModal("save"); }}><Bookmark size={16} />Save view</button><button className="button primary" onClick={() => section === "planner" ? exportData() : navigate("planner")} disabled={section === "planner" && !dataset}><Route size={17} />{section === "planner" ? "Export shortlist" : "Plan a tour"}</button></div></div>}

        <div className="map-workspace">
          <div className="workspace-toolbar">
            <div className="layer-tabs" role="group" aria-label="Map layers">
              {LAYERS.map(item => { const Icon = layerIcons[item.id]; return <button key={item.id} className={view.layer === item.id ? "selected" : ""} aria-pressed={view.layer === item.id} aria-label={layerTitles[item.id]} style={{ "--tab-color": item.color } as CSSProperties} onClick={() => changeLayer(item.id)}><Icon size={17} strokeWidth={1.7} /><span>{layerTitles[item.id]}</span></button>; })}
            </div>
            <div className="period-switch" role="group" aria-label="Time period">{(["24h", "7d", "30d"] as Period[]).map(period => <button key={period} className={view.period === period ? "active" : ""} aria-pressed={view.period === period} onClick={() => setView(v => ({ ...v, period }))}>{period === "24h" ? "24h" : period === "7d" ? "7 days" : "30 days"}</button>)}</div>
          </div>

          <div className="workspace-content">
            <section className="map-panel" aria-label={`${layerTitles[view.layer]} map`}>
              <MapCanvas points={points} layer={view.layer} color={layer.color} selectedId={selectedId} onSelect={id => { setSelectedId(id); setMobileList(true); }} onBounds={(nextBounds, nextZoom) => { setBounds(nextBounds); setMapZoom(nextZoom); }} onMessage={setToast} initialViewport={initialViewport} routePoints={section === "planner" ? routePoints : []} fitToken={fitToken} />
              <div className="map-topline">
                <div className="map-search"><Search size={18} /><input ref={searchRef} aria-label="Search locations" placeholder={view.layer === "events" ? "Find a place or event" : "Find a market"} value={query} onChange={e => setQuery(e.target.value)} /><kbd>⌘ K</kbd>{query && <button aria-label="Clear search" onClick={() => setQuery("")}><X size={15} /></button>}</div>
                <button className={`map-filter ${filtersOpen ? "active" : ""}`} aria-label="Map filters" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(v => !v)}><SlidersHorizontal size={18} /></button>
              </div>
              {filtersOpen && <div className="filter-popover"><strong>Evidence quality</strong><label><input type="checkbox" checked={minConfidence} onChange={e => setMinConfidence(e.target.checked)} />High confidence only</label><p>Color shows intensity. Confidence reflects supporting evidence.</p><button className="button small secondary" onClick={() => { setQueryBounds(undefined); setQuery(""); setMinConfidence(false); setFiltersOpen(false); }}>Reset filters</button></div>}
              <div className="map-context"><span className="context-glyph">{view.layer === "events" ? <Flame size={16} /> : <Globe2 size={16} />}</span><div><strong>{layerTitles[view.layer]}</strong><span>{view.mode === "demo" ? "Illustrative dataset" : layer.access === "public" ? "Public events" : "Private workspace"} · {periodLabel[view.period]}</span></div></div>
              {view.mode === "live" && <button className="search-area" disabled={!bounds || loading} onClick={() => { setQueryBounds(bounds); setQueryZoom(mapZoom); }}><RefreshCw size={14} />Search this area</button>}
              {loading && <div className="map-loading" role="status"><span className="loading-ring" />Loading your map</div>}
              {error && <div className="map-empty" role="status"><LockKeyhole size={26} /><h2>{view.layer === "events" ? "Live connection needed" : "Your workspace, on the map"}</h2><p>{error}</p><div><button className="button secondary" onClick={() => setRefresh(r => r + 1)}><RefreshCw size={15} />Try again</button><button className="button primary" onClick={() => setView(v => ({ ...v, mode: "demo" }))}>Explore sample data</button></div></div>}
              {!loading && !error && points.length === 0 && <div className="map-empty"><MapPin size={28} /><h2>{query || minConfidence ? "No matching locations" : "No signals in this view yet"}</h2><p>{query || minConfidence ? "Try another name or adjust the confidence filter." : "Connected data will appear when it has enough evidence for this layer."}</p>{(query || minConfidence) && <button className="button secondary" onClick={() => { setQuery(""); setMinConfidence(false); }}>Clear filters</button>}</div>}
              <div className="map-bottomline"><div className="heat-legend"><div><span>Lower</span><span>Higher intensity</span></div><div className="legend-ramp" style={{ background: `linear-gradient(90deg,#303f3d,${layer.color}77,${layer.color},#ffe8ae)` }} /><button onClick={() => setModal("method")}>Fixed 0–100 scale <CircleHelp size={12} /></button></div><div className="map-observation"><Clock3 size={13} />{view.mode === "demo" ? "Sample signals" : relativeTime(dataset?.summary.lastObservedAt ?? null)}</div></div>
              <button className="mobile-results-button" onClick={() => setMobileList(v => !v)}><Layers3 size={16} />{mobileList ? "Show map" : `Explore ${points.length} locations`}</button>
            </section>

            <aside className={`insight-panel ${mobileList ? "mobile-open" : ""}`} aria-label="Map insights and accessible location list">
              <div className="insight-heading"><div className="eyebrow">{section === "planner" ? "TOUR INTELLIGENCE" : "IN THIS VIEW"}</div><button className="icon-button" aria-label="How this layer works" onClick={() => setModal("method")}><CircleHelp size={17} /></button></div>
              <h2>{selected ? selected.label : layerTitles[view.layer]}</h2>
              <p className="insight-description">{selected ? selected.reasons[0] ?? "Review this location’s evidence and recent activity." : layerDescriptions[view.layer]}</p>
              {view.mode === "demo" && <div className="sample-note"><span />Sample data · not a live reading</div>}

              {selected ? <SelectedPoint point={selected} layer={view.layer} shortlisted={shortlist.includes(selected.id)} onShortlist={() => toggleShortlist(selected.id)} onClose={() => setSelectedId(null)} /> : <>
                <div className="summary-metrics"><div><span>{view.layer === "events" ? "Locations" : "Markets"}</span><strong>{loading ? "—" : points.length}<small>in view</small></strong></div><div><span>{view.layer === "opportunity" || view.layer === "momentum" ? "Leading score" : view.layer === "listeners" || view.layer === "presence" ? "Largest reported cohort" : "Reported volume"}</span><strong>{loading ? "—" : view.layer === "opportunity" || view.layer === "momentum" ? compactNumber(points[0]?.score ?? null) : compactNumber(points.length ? totalInView : null)}<small>{view.layer === "opportunity" || view.layer === "momentum" ? "/ 100" : view.layer === "listeners" ? "listeners" : dataset?.summary.unit ?? layer.unit}</small></strong></div></div>
                <div className="ranked-heading"><h3>{view.layer === "events" ? "Where it’s happening" : section === "planner" ? "Markets to consider" : "Leading locations"}</h3><span>{points.length}</span></div>
                <div className="ranked-list">{points.length === 0 ? <div className="list-empty">{loading ? "Finding signals…" : error ? "Connect a source to see your data here." : "No matching locations."}</div> : points.map((point, index) => <div key={point.id} className="ranked-row"><button className="ranked-main" onClick={() => setSelectedId(point.id)}><span className="rank-index">{String(index + 1).padStart(2, "0")}</span><span className="rank-detail"><strong>{point.label}</strong><span>{point.confidence === "unavailable" ? "Insufficient data" : `${fullNumber(point.value)} ${point.unit}`}</span><i><b style={{ width: `${point.score ?? 0}%` }} /></i></span><span className="rank-score">{point.score === null ? "—" : Math.round(point.score)}<small>{point.trendPct === null ? point.confidence : `${point.trendPct > 0 ? "+" : ""}${Math.round(point.trendPct)}%`}</small></span></button>{section === "planner" && <button className={`shortlist-add ${shortlist.includes(point.id) ? "added" : ""}`} aria-label={`${shortlist.includes(point.id) ? "Remove" : "Add"} ${point.label} ${shortlist.includes(point.id) ? "from" : "to"} shortlist`} aria-pressed={shortlist.includes(point.id)} onClick={() => toggleShortlist(point.id)}>{shortlist.includes(point.id) ? <Check size={15} /> : <Plus size={15} />}</button>}</div>)}</div>
              </>}

              {section === "planner" && <div className="tour-shortlist"><div className="ranked-heading"><h3>Your shortlist</h3><span>{routePoints.length} / 8</span></div>{routePoints.length ? <><ol>{routePoints.map((p, i) => <li key={p.id}><span>{i + 1}</span>{p.label}<button aria-label={`Remove ${p.label} from shortlist`} onClick={() => toggleShortlist(p.id)}><X size={14} /></button></li>)}</ol><button className="button secondary wide" onClick={() => setFitToken(t => t + 1)}><Route size={15} />View itinerary</button><p>{routePoints.length > 1 ? `${Math.round(routeDistance(routePoints)).toLocaleString()} miles in a straight line. ` : "Add another market to compare travel. "}The map connects selected stops; it is not a driving route.</p></> : <p>Add promising cities to compare the shape of a tour.</p>}</div>}
              <div className="evidence-footer"><div><Database size={15} /><span>{dataset?.sources.length ?? 0} {view.mode === "demo" ? "sample sources" : "data sources"}</span><button onClick={() => navigate("sources")}>Details</button></div><p>{view.layer === "presence" ? "Only coarse aggregates with at least 50 participants are released." : "Activity and confidence are separate. No location is a verified crowd count."}</p></div>
            </aside>
          </div>
        </div>

        {!view.embed && <div className="workspace-footer"><div><span className="footer-spark"><Activity size={14} /></span><span>{view.mode === "demo" ? "Exploring sample signals" : "Connected workspace mode"}</span><span className="footer-separator">·</span><span>{dataset?.modelVersion ?? "HEAT intelligence"}</span></div><div><button onClick={() => setModal("embed")}><Layers3 size={14} />Embed a widget</button><button disabled={!dataset} onClick={exportData}><Download size={14} />Export data</button></div></div>}
        {dataset?.notices.length ? <div className="data-notices">{dataset.notices.slice(0, 2).map(notice => <p key={notice}><CircleHelp size={14} />{notice}</p>)}</div> : null}
      </main>}

      {section === "saved" && <main className="content-page"><div className="eyebrow">YOUR WORKSPACE</div><h1>Saved views</h1><p className="page-subtitle">Return to the layers and periods you care about. Views are saved on this device.</p>{saved.length ? <div className="saved-grid">{saved.map(item => { const savedLayer = getLayer(item.layer)!; const Icon = layerIcons[item.layer]; return <article className="saved-card" key={item.id} style={{ "--layer": savedLayer.color } as CSSProperties}><div className="saved-card-top"><Icon size={22} /><button className="icon-button" aria-label={`Delete ${item.name}`} onClick={() => removeSaved(item.id)}><Trash2 size={16} /></button></div><h2>{item.name}</h2><p>{layerTitles[item.layer]} · {periodLabel[item.period]}</p><span className="tag">{item.mode === "demo" ? "Sample data" : "Live workspace"}</span><button className="button secondary wide" onClick={() => { setView(v => ({ ...v, layer: item.layer, period: item.period, mode: item.mode })); setQuery(""); setQueryBounds(undefined); setMinConfidence(false); setSelectedId(null); setMobileList(false); setSection("explore"); }}>Open view</button></article>; })}</div> : <div className="empty-state"><Bookmark size={34} /><h2>Keep a useful perspective</h2><p>Save a map view to return to its layer and time period.</p><button className="button primary" onClick={() => navigate("explore")}>Explore the map</button></div>}</main>}

      {section === "sources" && <SourcesPage dataset={dataset} mode={view.mode} onBack={() => navigate("explore")} />}
      {!view.embed && <nav className="mobile-nav" aria-label="Mobile navigation">{([{ id: "explore", label: "Explore", Icon: Compass }, { id: "planner", label: "Plan", Icon: Route }, { id: "saved", label: "Saved", Icon: Bookmark }, { id: "sources", label: "Sources", Icon: Database }] as const).map(item => <button key={item.id} className={section === item.id ? "active" : ""} onClick={() => navigate(item.id)}><item.Icon size={19} /><span>{item.label}</span></button>)}</nav>}
    </div>

    {modal && <ModalDialog title={modal === "method" ? "How to read HEAT" : modal === "save" ? "Save this view" : "HEAT, wherever you work"} onClose={() => setModal(null)}>
      {modal === "method" && <><p className="modal-intro">{layerDescriptions[view.layer]}</p><div className="method-cards"><div><Flame size={19} /><h3>Intensity</h3><p>A fixed 0–100 scale makes the same signal comparable as you move the map. It is not a headcount or a sellout probability.</p></div><div><Check size={19} /><h3>Confidence</h3><p>Evidence quality, freshness, sample size, and available signals determine confidence separately from color.</p></div><div><Clock3 size={19} /><h3>Freshness</h3><p>Locations show observation times and measured dates. Daily reports use the latest complete source window; presence uses the latest complete hour. Stale evidence lowers confidence.</p></div><div><LockKeyhole size={19} /><h3>Audience privacy</h3><p>Audience and presence layers use approved aggregate geographies. Small samples are withheld, and private data requires workspace access.</p></div></div><div className="method-note"><strong>{view.layer === "opportunity" ? "Tour potential is an explainable comparison" : "Missing data stays missing"}</strong><p>{view.layer === "opportunity" ? "Audience concentration, ticket demand, interest, and pace contribute where available. At least two independent metric types are needed. It does not predict ticket conversion or revenue." : "Unavailable metrics do not become zeros. Listener reports from different platforms are not added together as unique people."}</p></div><button className="button primary wide" onClick={() => setModal(null)}>Got it</button></>}
      {modal === "save" && <form onSubmit={event => { event.preventDefault(); handleSave(); }}><label className="form-label" htmlFor="view-name">View name</label><input className="text-input" id="view-name" autoFocus maxLength={80} value={viewName} onChange={e => setViewName(e.target.value)} placeholder={`${layerTitles[view.layer]} · ${periodLabel[view.period]}`} /><p className="form-hint">Saves the layer, period, and data mode on this device. No private analytics are stored.</p><button className="button primary wide" type="submit"><Bookmark size={16} />Save view</button></form>}
      {modal === "embed" && <><p className="modal-intro">Use the same map inside Flow, Tourify, or a standalone HEAT surface.</p><div className="theme-options">{(["flow", "tourify", "heat"] as const).map(theme => <button key={theme} className={embedTheme === theme ? "selected" : ""} onClick={() => setEmbedTheme(theme)}>{theme === "flow" ? "Flow" : theme === "tourify" ? "Tourify" : "HEAT"}</button>)}</div><div className={`embed-mini theme-${embedTheme}`}><Flame size={23} /><strong>HEAT</strong><span>{layerTitles[view.layer]}</span><span className="tag">{view.mode === "demo" ? "Sample" : "Live"}</span></div>{view.mode === "live" && view.layer !== "events" ? <div className="method-note"><LockKeyhole size={19} /><p>Private widgets must run within an authorized Flow or Tourify host. Use the workspace integration so access is checked on the server.</p></div> : <><label className="form-label" htmlFor="embed-code">Widget embed</label><textarea id="embed-code" className="embed-code" readOnly value={embedCode} rows={5} /><button className="button primary wide" onClick={() => void copy(embedCode, "Widget embed copied.")}><Copy size={16} />Copy embed code</button></>}<p className="form-hint">{view.mode === "demo" ? "This widget is explicitly labeled sample data. A live widget requires a deployed HEAT service." : "Public event widgets carry no private workspace data."}</p></>}
    </ModalDialog>}
    {toast && <div className="toast" role="status"><Check size={17} /><span>{toast}</span><button aria-label="Dismiss message" onClick={() => setToast(null)}><X size={14} /></button></div>}
  </div>;
}

function RailButton({ label, icon: Icon, active, onClick }: { label: string; icon: typeof Flame; active?: boolean; onClick: () => void }) {
  return <button className={`rail-button ${active ? "active" : ""}`} aria-label={label} title={label} aria-current={active ? "page" : undefined} onClick={onClick}><Icon size={22} strokeWidth={1.6} /></button>;
}

function SelectedPoint({ point, layer, shortlisted, onShortlist, onClose }: { point: HeatPoint; layer: LayerId; shortlisted: boolean; onShortlist: () => void; onClose: () => void }) {
  const names: Record<string, string> = { listeners: "Reported listeners", streams: "Streams", views: "Views", tickets_sold: "Net tickets sold", ticket_capacity: "Ticket capacity", event_interest: "Interest actions", verified_attendance: "Verified scans", presence: "Aggregate activity", sellThroughPct: "Sell-through %", ticketPace: "Ticket pace", audience: "Audience signal", tickets: "Ticket signal", interest: "Interest signal", momentum: "Momentum" };
  return <div className="selected-details"><div className="point-score"><strong>{point.score === null ? "—" : Math.round(point.score)}<small>/ 100</small></strong><span>{point.confidence} confidence</span></div><div className="confidence-track"><span style={{ width: `${point.score ?? 0}%` }} /></div><dl className="point-facts"><div><dt>Measured volume</dt><dd>{fullNumber(point.value)} <small>{point.unit}</small></dd></div><div><dt>Compared with prior period</dt><dd>{point.trendPct === null ? "Not available" : `${point.trendPct > 0 ? "+" : ""}${Math.round(point.trendPct)}%`}</dd></div>{point.periodStart && point.periodEnd && <div><dt>{layer === "opportunity" ? "Evidence window" : "Measured period"}</dt><dd className="measurement-period">{measuredPeriod(point.periodStart, point.periodEnd)}</dd></div>}<div><dt>Last observed</dt><dd>{relativeTime(point.observedAt)}{point.freshness === "stale" ? " · stale" : ""}</dd></div></dl>{Object.entries(point.metrics).length > 0 && <div className="metric-breakdown"><h3>Supporting signals</h3>{Object.entries(point.metrics).filter(([, value]) => value !== null).slice(0, 6).map(([key, value]) => <div key={key}><span>{names[key] ?? key.replaceAll("_", " ")}</span><strong>{fullNumber(value)}</strong></div>)}</div>}<div className="point-reasons"><h3>Why this location</h3>{point.reasons.slice(0, 4).map(reason => <p key={reason}><span />{reason}</p>)}</div>{layer === "opportunity" && <button className="button primary wide" onClick={onShortlist}>{shortlisted ? <Check size={16} /> : <Plus size={16} />}{shortlisted ? "Added to shortlist" : "Add to shortlist"}</button>}<button className="button secondary wide" onClick={onClose}>All locations</button></div>;
}

function SourcesPage({ dataset, mode, onBack }: { dataset: HeatDataset | null; mode: "demo" | "live"; onBack: () => void }) {
  const connectors = [
    { name: "Flow", label: "First-party activity", icon: AudioLines, text: "Public discovery signals and authorized aggregate listening activity. Geographic listening collection must be enabled upstream.", state: "Ingestion adapter", color: "#88ceea" },
    { name: "Tourify", label: "Tickets & operations", icon: Ticket, text: "Organizer-authorized ticket aggregates, capacity, refunds, and scans. Sales never become public by default.", state: "Ingestion adapter", color: "#b6a0f5" },
    { name: "Ticketmaster", label: "Event discovery", icon: Globe2, text: "Published events, performers, venues, and dates through the existing provider adapter. Listings do not include private sales counts.", state: "Provider key required", color: "#76baff" },
    { name: "YouTube", label: "Audience geography", icon: Radio, text: "City and region reports with channel-owner authorization. Video views remain distinct from music listeners.", state: "Planned connector", color: "#ed8586" },
    { name: "Apple Music", label: "Listening analytics", icon: AudioLines, text: "Authorized artist reports; eligible provider accounts can use the Music Analytics API. Availability depends on account access.", state: "Planned import", color: "#f3b9cc" },
    { name: "Spotify", label: "Artist-owned insights", icon: AudioLines, text: "Authorized reports from artist analytics. Public catalog access alone does not provide listener-city data.", state: "Planned import", color: "#88caab" },
  ];
  return <main className="content-page"><div className="content-title"><div><div className="eyebrow">EVIDENCE BEHIND THE MAP</div><h1>Data sources</h1></div><button className="button secondary" onClick={onBack}><Compass size={16} />Back to map</button></div><p className="page-subtitle">Every signal keeps its origin, observation time, and access rules. A connector’s availability is separate from a live connection.</p><div className="source-banner"><Database size={24} /><div><strong>{mode === "demo" ? "You are viewing sample data" : "Your live workspace"}</strong><p>{mode === "demo" ? "The map uses illustrative fixtures to demonstrate the product. No external analytics account is connected to this review." : "Only authorized, connected sources contribute to live analytics. Missing connections remain empty."}</p></div></div>{dataset?.sources.length ? <section className="current-sources"><h2>Sources in the current view</h2>{dataset.sources.map(source => <div key={source.id}><span><strong>{source.label}</strong><small>{source.attribution ?? source.id}</small></span><span className="tag">{source.status}</span><span>{relativeTime(source.lastUpdatedAt)}</span></div>)}</section> : null}<h2 className="section-title">Connector roadmap</h2><div className="connector-grid">{connectors.map(source => <article className="connector-card" key={source.name}><div className="connector-heading"><span style={{ color: source.color, background: source.color + "15" }}><source.icon size={22} /></span><div><h3>{source.name}</h3><p>{source.label}</p></div></div><p>{source.text}</p><div className="connector-status"><LockKeyhole size={13} />{source.state}</div></article>)}</div><div className="privacy-panel"><LockKeyhole size={25} /><div><h2>Useful geography. Protected people.</h2><p>HEAT’s private layers use canonical place aggregates. Exact user positions, identities, purchase addresses, and continuous movements are excluded from these map responses. “Near me” centers the map on your device; it does not opt you into presence sharing.</p></div></div></main>;
}

function ModalDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close(); }, []);
  return <dialog ref={dialog} className="modal-dialog" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialog.current) onClose(); }} aria-labelledby="modal-title"><div className="modal-header"><h2 id="modal-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div><div className="modal-content">{children}</div></dialog>;
}

function routeDistance(points: HeatPoint[]): number {
  const rad = (n: number) => n * Math.PI / 180;
  return points.slice(1).reduce((total, p, index) => {
    const previous = points[index]!;
    const a = Math.sin(rad(p.lat - previous.lat) / 2) ** 2 + Math.cos(rad(previous.lat)) * Math.cos(rad(p.lat)) * Math.sin(rad(p.lng - previous.lng) / 2) ** 2;
    return total + 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }, 0);
}
