import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, ArrowUpRight, Bookmark, Check, ChevronLeft, ChevronRight, CircleHelp, Copy, Download, ExternalLink, Flame, Layers3, MoreHorizontal, Plus, RefreshCw, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { VIEWPORT_LIMITS, getLayer, type Geography, type HeatDataset, type HeatPoint, type LayerId, type Period } from "@heat/intelligence";
import { buildExpandURL, buildShareURL, HeatClientError, heatTransportError } from "@heat/widget";
import { MapCanvas } from "./MapCanvas";
import { absoluteTime, changeConnection, compactNumber, downloadFile, eventSchedule, fullNumber, loadConnections, loadDataset, loadWorkspaces, periodLabel, setEventStar, type SourceConnection, type Workspace, type WorkspaceSubject } from "./data";
import { addPlanStop, boundsEqual, canRank, canonicalView, COMPARE_LIMIT, filterPoints, hasVerifiedPrivateScope, isMarketPlan, isSavedEvent, isSavedView, newPlan, observationExport, observationsCSV, planCSV, planExport, PLAN_LIMIT, readStored, readView, sanitizeSavedView, savedEventPoint, scopeKey, STORAGE_KEYS, summarize, TASKS, viewURL, writeStored, type Bounds, type MarketPlan, type SavedEvent, type SavedView, type Section, type StorageLike, type Task, type ViewState } from "./model";
import { ComparisonTable, PlanEditor, PlanSummary } from "./Planning";
import { ContextChooser, SourceHealth } from "./Connections";
import { CoverageDetails, DatasetNotices, Dialog, EmptyState, SelectedPoint } from "./components";
import { PlaceSearch } from "./PlaceSearch";

type Modal = "method" | "save" | "share" | "embed" | "actions" | "scope" | "sources" | "coverage" | "compare" | "plan" | "export" | "disconnect" | null;
type Patch = { [K in keyof ViewState]?: ViewState[K] | undefined };
type Toast = { message: string; tone: "success" | "info" | "error" };
function storage(): StorageLike | undefined { try { return window.localStorage; } catch { return undefined; } }
function initialState(): { view: ViewState; error: string | null } {
  try { return { view: readView(window.location.href, import.meta.env.VITE_HEAT_DEMO === "true"), error: null }; }
  catch { return { view: readView(window.location.origin + window.location.pathname, import.meta.env.VITE_HEAT_DEMO === "true"), error: "This link contains unsupported view settings. HEAT opened a clean public view; choose your area or workspace again." }; }
}
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 760px)").matches);
  useEffect(() => { const media = window.matchMedia("(max-width: 760px)"); const update = () => setNarrow(media.matches); media.addEventListener("change", update); return () => media.removeEventListener("change", update); }, []);
  return narrow;
}

export function App() {
  const [initial] = useState(initialState);
  const [view, setView] = useState<ViewState>(initial.view), viewRef = useRef(view); viewRef.current = view;
  const [result, setResult] = useState<{ key: string; data: HeatDataset } | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<HeatClientError | null>(null);
  const [refresh, setRefresh] = useState(0), [contextRefresh, setContextRefresh] = useState(0), [sourceRefresh, setSourceRefresh] = useState(0);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]), [contextLoading, setContextLoading] = useState(false), [contextError, setContextError] = useState<HeatClientError | null>(null), [sessionVerified, setSessionVerified] = useState(false);
  const [identity, setIdentity] = useState<string | undefined>();
  const identityRef = useRef<string | undefined>(undefined);
  const [connections, setConnections] = useState<SourceConnection[]>([]), [sourceLoading, setSourceLoading] = useState(false), [sourceError, setSourceError] = useState<HeatClientError | null>(null);
  const [modal, setModal] = useState<Modal>(null), [toast, setToast] = useState<Toast | null>(initial.error ? { message: initial.error, tone: "error" } : null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [mobileResults, setMobileResults] = useState(!!view.selection), [page, setPage] = useState(0), [filtersOpen, setFiltersOpen] = useState(false);
  const [savedViews, setSavedViews] = useState(() => readStored(storage(), STORAGE_KEYS.views, isSavedView));
  const [savedEvents, setSavedEvents] = useState(() => readStored(storage(), STORAGE_KEYS.events, isSavedEvent));
  const savedEventsRef = useRef(savedEvents); savedEventsRef.current = savedEvents;
  const pendingEventSaves = useRef(new Set<string>()), [pendingEventIds, setPendingEventIds] = useState<string[]>([]);
  const [plans, setPlans] = useState(() => readStored(storage(), STORAGE_KEYS.plans, isMarketPlan));
  const [viewName, setViewName] = useState(""), [compareIds, setCompareIds] = useState<string[]>([]), [fitToken, setFitToken] = useState(0), [showRoute, setShowRoute] = useState(false);
  const [viewportRequest, setViewportRequest] = useState<{ bounds: readonly [number, number, number, number]; zoom?: number | undefined; token: number } | null>(null);
  const [renderer, setRenderer] = useState<"webgl" | "compatible">("webgl"), [embedTheme, setEmbedTheme] = useState(view.theme), [shareVisibility, setShareVisibility] = useState<"public" | "workspace">("public");
  const [disconnect, setDisconnect] = useState<SourceConnection | null>(null), [connectionBusy, setConnectionBusy] = useState(false);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const narrow = useNarrow(), compact = view.embed && view.size === "compact";
  const panelHeading = useRef<HTMLHeadingElement>(null), detailHeading = useRef<HTMLHeadingElement>(null), resultToggle = useRef<HTMLButtonElement>(null), filterRef = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>()), returnToRow = useRef<string | null>(null);
  const fitAfterLoad = useRef(false);
  const planReturnSection = useRef<Section>(view.section === "planner" ? "explore" : view.section);
  const [initialViewport] = useState(() => ({ bounds: view.bbox, zoom: view.zoom }));
  const layer = getLayer(view.layer)!;

  const commit = useCallback((patch: Patch, replace = false) => {
    if (patch.section === "planner" && viewRef.current.section !== "planner") planReturnSection.current = viewRef.current.section;
    const next = { ...viewRef.current, ...patch } as ViewState;
    for (const key of Object.keys(patch)) if (patch[key as keyof Patch] === undefined) delete (next as unknown as Record<string, unknown>)[key];
    try {
      const url = viewURL(window.location.href, next);
      if (url.href !== window.location.href) window.history[replace ? "replaceState" : "pushState"]({}, "", url);
      viewRef.current = next; setView(next);
    } catch { setToast({ message: "This view could not be saved in the address. Choose a valid city or workspace scope.", tone: "error" }); }
  }, []);
  const queryKey = JSON.stringify([view.layer, view.period, view.mode, view.layer === "events" ? null : identity, view.layer === "events" ? null : view.workspaceId, view.layer === "events" ? null : view.subjectType, view.layer === "events" ? null : view.subjectId, view.resultBounds]);
  const currentWorkspace = workspaces.find(workspace => workspace.id === view.workspaceId);
  const privateAccess = hasVerifiedPrivateScope(view, sessionVerified ? identity : undefined, workspaces.map(workspace => workspace.id), contextLoading);
  const authorizationState = view.mode === "live" && view.layer !== "events" ? contextLoading ? "checking" : privateAccess ? "authorized" : "denied" : "public";
  const dataset = result?.key === queryKey && (authorizationState === "authorized" || authorizationState === "public") ? result.data : null;
  const currentScopeKey = scopeKey(view, identity);
  const currentPlan = plans.find(plan => plan.scopeKey === currentScopeKey) ?? newPlan(view, `plan-${currentScopeKey}`, undefined, identity);
  const visiblePlan = privateAccess ? currentPlan : newPlan(view, `plan-${currentScopeKey}`, undefined, identity);
  const visibleSavedViews = savedViews.filter(item => item.view.mode === "demo" || item.view.layer === "events" || (view.mode === "live" && !contextLoading && identity && item.ownerId === identity && workspaces.some(workspace => workspace.id === item.view.workspaceId)));
  const visiblePlans = plans.filter(plan => plan.scope.mode === "demo" || (view.mode === "live" && !contextLoading && identity && plan.scope.ownerId === identity && workspaces.some(workspace => workspace.id === plan.scope.workspaceId)));
  const points = useMemo(() => filterPoints(dataset, view.search, view.confidence), [dataset, view.search, view.confidence]);
  const savedSelection = view.layer === "events" ? savedEvents.find(item => item.id === view.selection && item.mode === view.mode) : undefined;
  const selected = dataset?.points.find(point => point.id === view.selection) ?? (savedSelection && dataset ? savedEventPoint(savedSelection) : null);
  const comparePoints = compareIds.flatMap(id => dataset?.points.find(point => point.id === id) ?? []);
  const summary = dataset ? summarize(dataset, points) : null;
  const pages = Math.max(1, Math.ceil(points.length / 50)), currentPage = Math.min(page, pages - 1), pagePoints = points.slice(currentPage * 50, currentPage * 50 + 50);
  const ranked = canRank(points, view.layer);
  const scopeLabel = view.mode === "demo" ? view.task === "discover" ? "Sample public events" : view.task === "audience" ? "Sample artist · 9 pilot markets" : "Sample organizer · city aggregates" : view.layer === "events" ? "Public event discovery" : currentWorkspace ? `${currentWorkspace.name} · ${currentWorkspace.subjects.find(s => s.subjectType === view.subjectType && s.subjectId === view.subjectId)?.label ?? (view.subjectId ? `Selected ${view.subjectType}` : view.subjectType ? `All ${view.subjectType}s` : "Choose a subject")}` : "Choose workspace & subject";
  const statusLabel = view.mode === "demo" ? "Sample data" : loading ? "Loading live data" : error ? dataset ? "Refresh failed · previous response" : "Live data unavailable" : dataset ? dataset.points.length ? "Live response" : "Live · no released results" : "Awaiting data";
  const areaChanged = !!view.bbox && !boundsEqual(view.bbox, view.resultBounds, .01);
  const areaLabel = view.resultBounds ? "Last searched area" : view.layer === "events" ? "Default discovery area" : "Supported source coverage";
  const cleanBase = window.location.origin + window.location.pathname;
  let shareURL = "", expandURL = "", embedCode = "";
  try {
    shareURL = buildShareURL(cleanBase, canonicalView(view), { visibility: shareVisibility });
    expandURL = buildExpandURL(cleanBase, canonicalView(view));
    const url = new URL(buildShareURL(cleanBase, { ...canonicalView(view), section: "explore", theme: embedTheme }, { visibility: view.mode === "live" && view.layer !== "events" ? "workspace" : "public" }));
    url.searchParams.set("embed", "1"); url.searchParams.set("size", "compact"); url.searchParams.set("allowLocation", "0"); url.searchParams.set("expand", "1");
    embedCode = `<iframe src="${url.toString().replaceAll("&", "&amp;")}" title="HEAT ${layer.label}" width="100%" height="360" loading="lazy" referrerpolicy="no-referrer" allow="geolocation 'none'" style="border:0;border-radius:12px"></iframe>`;
  } catch { /* An incomplete private scope is explained by the relevant dialog. */ }

  useEffect(() => {
    try { window.history.replaceState({}, "", viewURL(window.location.href, viewRef.current)); } catch { /* initial invalid links already show a recovery message */ }
    const back = () => {
      try { const next = readView(window.location.href); viewRef.current = next; setView(next); setModal(null); setHistoryRevision(value => value + 1); setFiltersOpen(false); setMobileResults(!!next.selection); if (next.bbox) setViewportRequest({ bounds: next.bbox, zoom: next.zoom, token: Date.now() }); }
      catch { setToast({ message: "This history entry contains invalid settings. Choose a new view.", tone: "error" }); }
    };
    window.addEventListener("popstate", back); return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(null);
    if (authorizationState === "checking") return () => controller.abort();
    if (authorizationState === "denied") { setLoading(false); setResult(null); setError(contextError ?? new HeatClientError("WORKSPACE_REQUIRED", "Choose a verified workspace and a typed subject scope before opening private analytics.", 409)); return () => controller.abort(); }
    loadDataset(viewRef.current, controller.signal).then(data => { if (!controller.signal.aborted) { setResult({ key: queryKey, data }); setLoading(false); if (fitAfterLoad.current) { fitAfterLoad.current = false; setFitToken(value => value + 1); } } }).catch(reason => {
      if (!controller.signal.aborted) { const next = heatTransportError(reason); setError(next); setLoading(false); if (next.status === 401 || next.status === 403) { setResult(null); setWorkspaces([]); setSessionVerified(false); setIdentity(undefined); identityRef.current = undefined; setConnections([]); } }
    });
    return () => controller.abort();
  }, [queryKey, refresh, authorizationState]);
  useEffect(() => {
    const controller = new AbortController();
    if (view.mode === "demo") { setContextLoading(false); setContextError(null); setWorkspaces([]); setConnections([]); setSessionVerified(false); setIdentity(undefined); identityRef.current = undefined; return; }
    setContextLoading(true); setContextError(null);
    loadWorkspaces(controller.signal).then(directory => { if (!controller.signal.aborted) {
      const lostScope = viewRef.current.layer !== "events" && !!viewRef.current.workspaceId && !directory.workspaces.some(workspace => workspace.id === viewRef.current.workspaceId);
      if (identityRef.current !== directory.userId || lostScope) { if (viewRef.current.layer !== "events") { setResult(null); if (identityRef.current || lostScope) commit({ selection: undefined }, true); } setConnections([]); setCompareIds([]); setShowRoute(false); }
      if (lostScope) setContextError(new HeatClientError("WORKSPACE_ACCESS_DENIED", "This account no longer has access to the selected workspace. Choose another verified workspace.", 403));
      identityRef.current = directory.userId; setIdentity(directory.userId); setWorkspaces(directory.workspaces); setContextLoading(false); setSessionVerified(true);
    } }).catch(reason => { if (!controller.signal.aborted) { setWorkspaces([]); setContextLoading(false); setSessionVerified(false); setIdentity(undefined); identityRef.current = undefined; setConnections([]); setContextError(heatTransportError(reason)); } });
    return () => controller.abort();
  }, [view.mode, contextRefresh]);
  useEffect(() => {
    const controller = new AbortController(); setConnections([]); setSourceError(null);
    if (view.mode !== "live" || !view.workspaceId || contextLoading || !currentWorkspace) { setSourceLoading(false); return; }
    setSourceLoading(true); loadConnections(view.workspaceId, controller.signal).then(items => { if (!controller.signal.aborted) { setConnections(items); setSourceLoading(false); } }).catch(reason => { if (!controller.signal.aborted) { setSourceError(heatTransportError(reason)); setSourceLoading(false); } });
    return () => controller.abort();
  }, [view.mode, view.workspaceId, identity, contextLoading, sourceRefresh]);
  useEffect(() => { setPage(0); setCompareIds([]); }, [queryKey]);
  useEffect(() => {
    if (view.section !== "planner" || authorizationState === "checking") return;
    setModal(privateAccess ? "plan" : "scope");
  }, [view.section, authorizationState, privateAccess, historyRevision]);
  useEffect(() => { setPage(0); }, [view.search, view.confidence]);
  useEffect(() => { if (!toast || toast.tone === "error") return; const timeout = setTimeout(() => setToast(null), 7000); return () => clearTimeout(timeout); }, [toast]);
  useEffect(() => {
    if (selected) requestAnimationFrame(() => detailHeading.current?.focus());
    else if (returnToRow.current) { const id = returnToRow.current; returnToRow.current = null; requestAnimationFrame(() => rows.current.get(id)?.focus()); }
  }, [selected?.id]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key === "k") { event.preventDefault(); if (narrow) setMobileResults(true); requestAnimationFrame(() => filterRef.current?.focus()); } if (event.key === "Escape") setFiltersOpen(false); };
    window.addEventListener("keydown", listener); return () => window.removeEventListener("keydown", listener);
  }, [narrow]);
  useEffect(() => {
    const recheck = () => { if (viewRef.current.mode === "live") { setContextLoading(true); if (viewRef.current.layer !== "events") { setResult(null); setConnections([]); } setContextRefresh(value => value + 1); } };
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, []);

  function notify(message: string, tone: Toast["tone"] = "info") { setToast({ message, tone }); }
  function openScope() { if (viewRef.current.mode === "demo") commit({ mode: "live", selection: undefined }); setModal("scope"); }
  function chooseTask(task: Task) {
    const validType = task === "audience" ? ["artist", "market"].includes(view.subjectType ?? "") : task === "performance" ? ["event", "venue"].includes(view.subjectType ?? "") : true;
    const boundsTooBroad = task === "discover" && view.resultBounds && (view.resultBounds[2] - view.resultBounds[0] > VIEWPORT_LIMITS.eventsLongitudeSpan || view.resultBounds[3] - view.resultBounds[1] > VIEWPORT_LIMITS.eventsLatitudeSpan);
    fitAfterLoad.current = !view.resultBounds || !!boundsTooBroad;
    commit({ task, section: "explore", layer: TASKS[task].defaultLayer, selection: undefined, search: undefined, confidence: "all", displayPreset: undefined,
      ...(validType ? {} : { subjectType: undefined, subjectId: undefined }), ...(boundsTooBroad ? { resultBounds: undefined } : {}) }); setMobileResults(false); setShowRoute(false);
  }
  function chooseLayer(id: LayerId) { fitAfterLoad.current = !view.resultBounds; commit({ layer: id, selection: undefined, search: undefined, confidence: "all" }); setMobileResults(false); }
  function navigate(section: Section) {
    if (section === "planner" && view.task === "discover") {
      fitAfterLoad.current = !view.resultBounds;
      commit({ task: "audience", section: "planner", layer: "opportunity", selection: undefined, search: undefined, confidence: "all",
        ...(["artist", "market"].includes(view.subjectType ?? "") ? {} : { subjectType: undefined, subjectId: undefined }) });
    }
    else commit({ section });
    setMobileResults(false); setModal(section === "planner" ? privateAccess ? "plan" : "scope" : null);
  }
  function selectPoint(id: string) { if (view.selection !== id) commit({ selection: id }); if (narrow) setMobileResults(true); }
  function closePoint() { returnToRow.current = view.selection ?? null; commit({ selection: undefined }); }
  function toggleResults() {
    const next = !mobileResults; setMobileResults(next);
    requestAnimationFrame(() => { if (next) (selected ? detailHeading.current : panelHeading.current)?.focus(); else resultToggle.current?.focus(); });
  }
  const onBounds = useCallback((bounds: Bounds, zoom: number) => {
    if (bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return;
    const rounded = bounds.map(value => Number(value.toFixed(5))) as Bounds;
    if (!boundsEqual(rounded, viewRef.current.bbox, .0001) || Math.abs(zoom - (viewRef.current.zoom ?? 0)) > .01) commit({ bbox: rounded, zoom: Number(zoom.toFixed(3)) }, true);
  }, [commit]);
  function choosePlace(place: Geography) {
    const b = place.bounds, bounds: Bounds = b ? [b.west, b.south, b.east, b.north] : [place.lng - .42, place.lat - .24, place.lng + .42, place.lat + .24];
    commit({ bbox: bounds, resultBounds: bounds, zoom: undefined, selection: undefined, search: undefined }); setViewportRequest({ bounds, token: Date.now() }); setMobileResults(false);
    notify(`Searching ${place.label}. ${place.kind === "city" ? "Private reports describe the city aggregate." : "Private reports describe the metro aggregate."}`);
  }
  function updateArea() {
    if (!view.bbox) return;
    const maxWidth = view.layer === "events" ? VIEWPORT_LIMITS.eventsLongitudeSpan : VIEWPORT_LIMITS.privateLongitudeSpan, maxHeight = view.layer === "events" ? VIEWPORT_LIMITS.eventsLatitudeSpan : VIEWPORT_LIMITS.privateLatitudeSpan;
    if (view.bbox[2] - view.bbox[0] > maxWidth || view.bbox[3] - view.bbox[1] > maxHeight) { notify("Zoom in to a city or region before updating this area. Your previous results remain available.", "error"); return; }
    commit({ resultBounds: view.bbox, selection: undefined });
  }
  function resetArea() { fitAfterLoad.current = true; const hadQuery = !!view.resultBounds; commit({ resultBounds: undefined, bbox: undefined, zoom: undefined, search: undefined, confidence: "all", selection: undefined }); if (!hadQuery) { fitAfterLoad.current = false; setFitToken(value => value + 1); } notify("Search area and filters reset. Results use the default supported coverage."); }
  function savePlan(next: MarketPlan): boolean {
    if (!privateAccess) { openScope(); return false; }
    const items = [next, ...plans.filter(plan => plan.scopeKey !== next.scopeKey)].slice(0, 30);
    if (!writeStored(storage(), STORAGE_KEYS.plans, items)) { notify("This browser could not save the plan. Export a copy before leaving.", "error"); return false; }
    setPlans(items); return true;
  }
  function addToPlan(point: HeatPoint) {
    if (!privateAccess) { openScope(); return; }
    if (visiblePlan.stops.some(stop => stop.id === point.id)) { setModal("plan"); return; }
    const next = addPlanStop(visiblePlan, point);
    if (next.error) { notify(next.error, "error"); return; }
    if (savePlan(next.plan)) notify(`${point.label} added to your saved market plan.`, "success");
  }
  function toggleCompare(id: string) {
    if (compareIds.includes(id)) setCompareIds(compareIds.filter(item => item !== id));
    else if (compareIds.length >= COMPARE_LIMIT) notify(`Compare up to ${COMPARE_LIMIT} markets at once. Remove one before adding another.`, "error");
    else setCompareIds([...compareIds, id]);
  }
  function saveView() {
    if (view.mode === "live" && view.layer !== "events" && !identity) { openScope(); return; }
    const item: SavedView = { version: 2, id: crypto.randomUUID(), name: viewName.trim() || `${layer.label} · ${periodLabel[view.period]}`, savedAt: new Date().toISOString(), view: sanitizeSavedView(canonicalView(view)), ...(view.mode === "live" && view.layer !== "events" && identity ? { ownerId: identity } : {}) };
    const next = [item, ...savedViews].slice(0, 30);
    if (!writeStored(storage(), STORAGE_KEYS.views, next)) { notify("This browser could not save the view. Use Share to keep its display settings.", "error"); return; }
    setSavedViews(next); setViewName(""); setModal(null); notify("View saved on this device, including its area, filters and scope reference.", "success");
  }
  function openSaved(item: SavedView) {
    try { const saved = sanitizeSavedView(item.view); const next = { ...saved, section: saved.section === "saved" || saved.section === "sources" ? "explore" : saved.section, embed: view.embed, size: view.size, allowLocation: view.allowLocation, expand: view.expand } as ViewState;
      window.history.pushState({}, "", viewURL(window.location.href, next)); viewRef.current = next; setView(next); setMobileResults(!!next.selection); if (next.bbox) setViewportRequest({ bounds: next.bbox, zoom: next.zoom, token: Date.now() }); else setFitToken(value => value + 1);
    } catch { notify("This saved view has invalid settings. Delete it and save a new view.", "error"); }
  }
  function removeView(id: string) { const next = savedViews.filter(item => item.id !== id); if (writeStored(storage(), STORAGE_KEYS.views, next)) setSavedViews(next); else notify("The view could not be removed from this browser.", "error"); }
  function openSavedEvent(item: SavedEvent) {
    const bounds: Bounds | undefined = item.lat !== undefined && item.lng !== undefined ? [item.lng - .2, item.lat - .14, item.lng + .2, item.lat + .14] : undefined;
    commit({ task: "discover", section: "explore", layer: "events", period: "30d", mode: item.mode, selection: item.id, search: undefined, confidence: "all", bbox: bounds, resultBounds: bounds, zoom: undefined });
    if (bounds) setViewportRequest({ bounds, token: Date.now() }); setMobileResults(true);
  }
  function reopenPlan(plan: MarketPlan) {
    if (plan.scope.mode === "live" && (plan.scope.ownerId !== identity || !workspaces.some(workspace => workspace.id === plan.scope.workspaceId))) { openScope(); return; }
    const type = ["artist", "event", "venue", "market"].includes(plan.scope.subjectType ?? "") ? plan.scope.subjectType as ViewState["subjectType"] : undefined;
    fitAfterLoad.current = true;
    const task = type === "event" || type === "venue" ? "performance" : "audience";
    commit({ mode: plan.scope.mode, task, section: "planner", layer: task === "performance" ? "tickets" : "opportunity", workspaceId: plan.scope.workspaceId, subjectType: type, subjectId: plan.scope.subjectId,
      selection: undefined, search: undefined, resultBounds: undefined, bbox: undefined, zoom: undefined }); setModal("plan");
  }
  async function toggleEvent(point: HeatPoint) {
    const exists = savedEventsRef.current.some(item => item.id === point.id && item.mode === view.mode);
    await changeSavedEvent({ id: point.id, label: point.label, mode: view.mode, savedAt: new Date().toISOString(), event: point.event, lat: point.lat, lng: point.lng, observedAt: point.observedAt, sourceIds: point.sourceIds }, !exists);
  }
  async function changeSavedEvent(item: SavedEvent, save: boolean) {
    const key = `${item.mode}|${item.id}`;
    if (pendingEventSaves.current.has(key)) return;
    pendingEventSaves.current.add(key); setPendingEventIds([...pendingEventSaves.current]);
    const account = identityRef.current;
    const sync = item.mode === "live" && viewRef.current.mode === "live" && sessionVerified && !!account && !contextLoading;
    try {
      const remaining = savedEventsRef.current.filter(event => event.id !== item.id || event.mode !== item.mode);
      const next = save ? [item, ...remaining].slice(0, 200) : remaining;
      if (!writeStored(storage(), STORAGE_KEYS.events, next)) { notify("This browser could not update the saved event.", "error"); return; }
      savedEventsRef.current = next; setSavedEvents(next);
      if (sync) {
        try { await setEventStar(item.event?.id ?? item.id, save, new AbortController().signal); if (identityRef.current === account) notify(save ? "Event saved to your account and this device." : "Event removed from your account and this device.", "success"); }
        catch { if (identityRef.current === account) notify("Your device save was updated. Account synchronization is unavailable; retry from the signed-in host.", "error"); }
      } else notify(save ? "Event saved on this device. Sign in through your workspace to synchronize account saves." : "Event removed from this device only. Account saves require a verified live session.", "success");
    } finally { pendingEventSaves.current.delete(key); setPendingEventIds([...pendingEventSaves.current]); }
  }
  async function copy(text: string) { try { await navigator.clipboard.writeText(text); setCopyFallback(null); notify("Copied to clipboard.", "success"); } catch { setCopyFallback(text); notify("Clipboard access is unavailable. Select and copy the text shown in this dialog."); } }
  function exportData(format: "json" | "csv", exportedPoints = points) {
    if (!dataset) return;
    const content = format === "json" ? JSON.stringify(observationExport(dataset, exportedPoints, view), null, 2) : observationsCSV(dataset, exportedPoints, view, exportedPoints === points ? "filtered" : "comparison");
    downloadFile(content, `heat-${view.layer}-${view.period}-${view.mode}.${format}`, format === "json" ? "application/json" : "text/csv;charset=utf-8"); notify(`${exportedPoints.length} filtered ${view.layer === "events" ? "events" : "markets"} exported with measured dates and source evidence.`, "success");
  }
  function exportPlan(format: "json" | "csv") { downloadFile(format === "json" ? JSON.stringify(planExport(visiblePlan, dataset), null, 2) : planCSV(visiblePlan, dataset), `heat-market-plan-${view.mode}.${format}`, format === "json" ? "application/json" : "text/csv;charset=utf-8"); notify(`All ${visiblePlan.stops.length} saved stops exported in order, including unavailable evidence.`, "success"); }
  function sketch() { setShowRoute(true); setFitToken(value => value + 1); setModal(null); commit({ section: "explore" }); setMobileResults(false); }
  function applyScope(workspace: Workspace, subject: WorkspaceSubject | { subjectType: WorkspaceSubject["subjectType"]; subjectId?: undefined } | null) {
    commit({ mode: "live", workspaceId: workspace.id, subjectType: subject?.subjectType, subjectId: subject?.subjectId, selection: undefined, displayPreset: undefined }); setModal(subject ? null : "sources"); setMobileResults(false); setShowRoute(false);
  }
  async function sourceAction(connection: SourceConnection, action: "sync" | "revoke") {
    if (!view.workspaceId) return; setConnectionBusy(true);
    try { await changeConnection(view.workspaceId, connection.connectorId, action, new AbortController().signal); setSourceRefresh(value => value + 1);
      if (action === "revoke") { setResult(null); setRefresh(value => value + 1); setModal("sources"); notify(`${connection.label} disconnected. Its contributions are no longer displayed.`, "success"); }
      else notify("Sync requested. The host still needs to run the import; check the attempt and success times for completion.");
    } catch (reason) { notify(heatTransportError(reason).message, "error"); } finally { setConnectionBusy(false); }
  }
  const sourceContent = <SourceHealth dataset={dataset} view={view} workspace={contextLoading ? undefined : currentWorkspace} connections={contextLoading ? [] : connections} loading={sourceLoading || contextLoading} error={sourceError}
    onRefresh={() => { setSourceRefresh(v => v + 1); setContextRefresh(v => v + 1); }} onScope={() => openScope()}
    onRevoke={connection => { setDisconnect(connection); setModal("disconnect"); }} onSync={connection => void sourceAction(connection, "sync")} />;

  return <div className={`app-shell theme-${view.theme} ${view.embed ? "is-embed" : ""} ${compact ? "is-compact" : ""}`} style={{ "--layer": layer.color, "--layer-soft": layer.color + "18" } as CSSProperties}>
    <a href="#map-workspace" className="skip-link">Skip to map and results</a>
    {!view.embed && <aside className="app-rail"><a className="brand-glyph" href={window.location.pathname} aria-label="HEAT home"><Flame size={23} /></a><nav aria-label="Main navigation">{([{ section: "explore", label: "Map" }, { section: "planner", label: "Plan" }, { section: "saved", label: "Saved" }, { section: "sources", label: "Sources" }] as const).map(item => <button key={item.section} aria-current={view.section === item.section ? "page" : undefined} className={view.section === item.section ? "active" : ""} onClick={() => navigate(item.section)}>{item.label}{item.section === "planner" && visiblePlan.stops.length > 0 && <span>{visiblePlan.stops.length}</span>}</button>)}</nav><div className="rail-foot">Location<br />intelligence</div></aside>}
    <div className="app-body">
      <header className="top-header"><div className="wordmark"><Flame size={20} /><strong>HEAT</strong>{!compact && <span>Location intelligence</span>}</div><div className="header-actions">
        <label className="mode-control"><span className="sr-only">Data mode</span><select value={view.mode} onChange={event => { commit({ mode: event.target.value as ViewState["mode"], selection: undefined }); setShowRoute(false); }}>{["live", "demo"].map(mode => <option key={mode} value={mode}>{mode === "demo" ? "Sample data" : "Live data"}</option>)}</select></label>
        {!view.embed && <><button className="button header-save" onClick={() => setModal("save")}><Bookmark size={16} />Save</button><button className="icon-button" aria-label="View actions: share, export and embed" title="View actions" onClick={() => setModal("actions")}><MoreHorizontal size={20} /></button></>}
        {view.embed && view.expand && expandURL && <a className="button expand-link" href={expandURL} target="_blank" rel="noopener noreferrer" aria-label="Expand in HEAT with this view">Expand <ExternalLink size={14} /></a>}
      </div></header>
      {!compact && <div className="task-context-row"><div className="task-tabs" role="group" aria-label="Choose your task">{Object.entries(TASKS).map(([id, task]) => <button key={id} aria-pressed={view.task === id} className={view.task === id ? "active" : ""} onClick={() => chooseTask(id as Task)}>{task.label}</button>)}</div><label className="mobile-task-select"><span className="sr-only">Task</span><select value={view.task} onChange={event => chooseTask(event.target.value as Task)}>{Object.entries(TASKS).map(([id, task]) => <option key={id} value={id}>{task.label}</option>)}</select></label><button className="scope-context" onClick={() => view.task === "discover" ? document.querySelector<HTMLInputElement>('.place-search input')?.focus() : openScope()}><span className={`connection-dot ${view.mode === "demo" ? "sample" : error ? "error" : dataset ? "connected" : ""}`} /><span>{scopeLabel}</span><span aria-hidden="true">⌄</span></button></div>}

      <main className="map-page" hidden={view.section === "saved" || view.section === "sources"}>
        {view.displayPreset && <div className="preset-banner"><span>This shared display preset contains no private analytics. Choose your own authorized workspace to use it.</span><button className="text-button" onClick={() => openScope()}>Choose scope</button></div>}
        <div className="map-toolbar"><div className="layer-controls"><span className="toolbar-label">{compact ? TASKS[view.task].shortLabel : "Layer"}</span><select aria-label="Map layer" className="layer-select" value={view.layer} onChange={event => chooseLayer(event.target.value as LayerId)}>{TASKS[view.task].layers.map(id => <option key={id} value={id}>{getLayer(id)!.label}</option>)}</select><div className="layer-tabs" role="group" aria-label="Map layer">{TASKS[view.task].layers.map(id => <button key={id} className={view.layer === id ? "active" : ""} aria-pressed={view.layer === id} onClick={() => chooseLayer(id)}>{getLayer(id)!.label}</button>)}</div></div>
          <div className="period-control"><span>{view.layer === "events" ? "Next" : view.layer === "presence" ? "Snapshot" : "Report"}</span><select aria-label={view.layer === "events" ? "Upcoming event period" : "Source reporting period"} value={view.period} onChange={event => commit({ period: event.target.value as Period, selection: undefined })}>{(["24h", "7d", "30d"] as Period[]).map(period => <option key={period} value={period}>{periodLabel[period]}</option>)}</select></div>
          {!compact && <PlaceSearch mode={view.mode} onChoose={choosePlace} />}
        </div>
        {compact && <div className="compact-context"><span>{scopeLabel}</span><span className={error ? "error-text" : ""}>{statusLabel}</span></div>}
        <section id="map-workspace" className={`map-workspace ${mobileResults ? "show-results" : ""}`} aria-label={`${TASKS[view.task].label} map and results`}>
          <div className="mobile-view-switch"><span>{selected ? selected.label : `${points.length} ${view.layer === "events" ? "events" : "markets"}`}</span><button ref={resultToggle} className="button secondary" aria-expanded={mobileResults} aria-controls="results-panel" onClick={toggleResults}>{mobileResults ? "Show map" : "Show results"}</button></div>
          <section className="map-region" hidden={narrow && mobileResults} aria-label="Map area" inert={narrow && mobileResults ? true : undefined}>
            <div className="map-stage"><MapCanvas points={points} layer={view.layer} color={layer.color} selectedId={view.selection ?? null} onSelect={selectPoint} onBounds={onBounds} onMessage={message => notify(message)}
              routePoints={showRoute ? visiblePlan.stops : []} fitToken={fitToken} initialViewport={initialViewport} viewportRequest={viewportRequest} allowLocation={view.allowLocation} compact={compact} onRenderer={setRenderer} />
              <div className="map-context-label"><strong>{layer.label}</strong><span>{view.layer === "events" ? "Public event locations" : "City / metro aggregates"}{view.mode === "demo" ? " · sample" : ""}</span></div>
              {areaChanged && !loading && <button className="search-area button" onClick={updateArea}>Update this area</button>}
              {loading && <div className="map-status" role="status"><span className="loading-dot" />{dataset ? "Refreshing evidence…" : "Loading map evidence…"}</div>}
              {!loading && error && !dataset && <div className="map-empty-overlay"><h2>{error.recovery === "choose-workspace" || error.recovery === "sign-in" || error.recovery === "connect" ? "Choose a connected scope" : error.recovery === "narrow-query" ? "Narrow this query" : "This map could not refresh"}</h2><p>{error.message}</p><div className="button-row">{["choose-workspace", "sign-in", "connect"].includes(error.recovery) ? <button className="button primary" onClick={() => openScope()}>Choose workspace</button> : <button className="button primary" onClick={() => setRefresh(v => v + 1)}>Try again</button>}<button className="button secondary" onClick={() => commit({ mode: "demo", selection: undefined })}>Explore sample data</button></div>{error.retryAfterSeconds && <small>Retry after {error.retryAfterSeconds} seconds.</small>}</div>}
              {!loading && !error && dataset && points.length === 0 && <div className="map-empty-overlay"><h2>{view.search || view.confidence === "high" ? "No results match these filters" : "No released evidence in this area"}</h2><p>{view.search || view.confidence === "high" ? "Clear the result filter or change the confidence setting." : "This can mean missing coverage or withheld samples. It does not establish zero demand."}</p><button className="button secondary" onClick={resetArea}>Reset area & filters</button><button className="text-button" onClick={() => setModal("coverage")}>Review coverage</button></div>}
              {showRoute && visiblePlan.stops.length > 0 && <div className="route-caption">Route sketch · {visiblePlan.stops.length} saved cities<button aria-label="Hide route sketch" onClick={() => setShowRoute(false)}><X size={14} /></button></div>}
            </div>
            <div className="map-legend"><button onClick={() => setModal("method")}><span className="legend-swatch" style={{ background: `linear-gradient(90deg,transparent,${layer.color})` }} /><span>{view.layer === "events" ? renderer === "webgl" ? "Activity density" : "Activity halos" : "City index · 0–100"}</span><CircleHelp size={14} /></button><span className="neutral-key"><i />Zero / missing</span></div>
          </section>
          <aside id="results-panel" className="insight-panel" aria-label="Results and evidence" hidden={narrow && !mobileResults}>
            {selected && dataset ? <SelectedPoint point={selected} dataset={dataset} headingRef={detailHeading} planned={visiblePlan.stops.some(stop => stop.id === selected.id)} compared={compareIds.includes(selected.id)} saved={savedEvents.some(item => item.id === selected.id && item.mode === view.mode)} onPlan={() => addToPlan(selected)} onCompare={() => toggleCompare(selected.id)} saving={pendingEventIds.includes(`${view.mode}|${selected.id}`)} onSaveEvent={() => void toggleEvent(selected)} onClose={closePoint} onSources={() => setModal("sources")} /> : <>
              <header className="insight-heading"><div><span className="eyebrow">{view.section === "planner" ? "MARKET PLANNING" : TASKS[view.task].shortLabel.toUpperCase()}</span><h2 ref={panelHeading} tabIndex={-1}>{view.layer === "events" ? "Find your next event" : layer.label}</h2></div><button className="icon-button" aria-label="How to read this map" onClick={() => setModal("method")}><CircleHelp size={18} /></button></header>
              <p className="insight-description">{layer.description}</p>
              <div className={`status-line ${error ? "error-text" : ""}`}><span className={`connection-dot ${view.mode === "demo" ? "sample" : error ? "error" : dataset ? "connected" : ""}`} />{statusLabel}</div>
              {error && dataset && <div className="inline-note"><p>{error.message} The previous successful response remains visible.</p><button className="text-button" onClick={() => setRefresh(v => v + 1)}>Retry refresh</button></div>}
              {view.selection && !selected && !loading && <div className="inline-note">The saved selection is outside this response.<button className="text-button" onClick={() => commit({ selection: undefined })}>Clear selection</button></div>}
              <div className="result-summary"><div><strong>{loading && !dataset ? "—" : points.length}</strong><span>{view.layer === "events" ? "events" : "markets"} · {areaLabel.toLowerCase()}</span></div>{view.layer !== "events" && <div><strong>{view.layer === "listeners" || view.layer === "presence" ? compactNumber(points.some(p => p.value !== null) ? Math.max(...points.flatMap(p => p.value === null ? [] : [p.value])) : null) : view.layer === "opportunity" || view.layer === "momentum" ? ranked ? compactNumber(points[0]?.score) : "—" : compactNumber(summary?.totalValue)}</strong><span>{view.layer === "listeners" || view.layer === "presence" ? "largest source cohort" : view.layer === "opportunity" || view.layer === "momentum" ? ranked ? "leading compatible index" : "no shared ranking" : dataset?.summary.unit ?? layer.unit}</span></div>}</div>
              <div className="result-filter-row"><label className="result-filter"><Search size={15} /><input ref={filterRef} aria-label="Filter these loaded results" placeholder="Filter these results" maxLength={120} value={view.search ?? ""} onChange={event => commit({ search: event.target.value || undefined, selection: undefined }, true)} /></label><button className={`icon-button ${view.confidence === "high" ? "active" : ""}`} aria-label="Filter and area options" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal size={17} /></button></div>
              {filtersOpen && <div className="filter-options"><label><input type="checkbox" checked={view.confidence === "high"} onChange={event => commit({ confidence: event.target.checked ? "high" : "all", selection: undefined })} />High confidence only</label><button className="text-button" onClick={resetArea}>Reset area & filters</button></div>}
              <div className="ranked-heading"><h3>{view.layer === "events" ? "Upcoming listings" : ranked ? "Comparable markets" : "Markets · alphabetical"}</h3><span>{points.length}</span></div>
              {!ranked && view.layer !== "events" && points.length > 1 && <p className="comparison-hint">Different source reports may not be comparable. Review their intervals and definitions.</p>}
              <div className="ranked-list">{pagePoints.length ? pagePoints.map((point, index) => <div className="ranked-row" key={point.id}><button ref={element => { if (element) rows.current.set(point.id, element); else rows.current.delete(point.id); }} className="ranked-main" onClick={() => selectPoint(point.id)}><span className="rank-index">{ranked ? String(currentPage * 50 + index + 1).padStart(2, "0") : "•"}</span><span className="rank-detail"><strong>{point.label}</strong><span>{point.event ? <><span className="full-event-line">{eventSchedule(point.event).date} · {point.event.venueName ?? "Venue pending"}</span><span className="compact-event-line">{eventSchedule(point.event).date}</span></> : `${fullNumber(point.value)} ${point.unit}`}</span><small>{point.freshness === "stale" ? "Stale · " : ""}{point.confidence === "unavailable" ? "Insufficient evidence" : `${point.confidence} confidence`}</small></span><span className="rank-score">{point.score === null ? "—" : Math.round(point.score)}<small>/ 100</small></span></button>{view.layer !== "events" && <label className="compare-check" title={`Compare ${point.label}`}><input type="checkbox" checked={compareIds.includes(point.id)} aria-label={`Compare ${point.label}`} onChange={() => toggleCompare(point.id)} /><span className="sr-only">Compare</span></label>}</div>) : <div className="list-empty">{loading ? "Loading evidence…" : error ? "Choose a scope or retry to load results." : "No matching results. Try another area or filter."}</div>}</div>
              {pages > 1 && <nav className="pagination" aria-label="Result pages"><button className="icon-button" disabled={currentPage === 0} aria-label="Previous result page" onClick={() => { setPage(p => p - 1); panelHeading.current?.focus(); }}><ChevronLeft size={17} /></button><span>Page {currentPage + 1} of {pages}</span><button className="icon-button" disabled={currentPage >= pages - 1} aria-label="Next result page" onClick={() => { setPage(p => p + 1); panelHeading.current?.focus(); }}><ChevronRight size={17} /></button></nav>}
            </>}
            {view.layer !== "events" && compareIds.length > 0 && <div className="compare-tray"><span>{compareIds.length} / {COMPARE_LIMIT} selected</span><button className="button secondary" onClick={() => setModal("compare")}>Compare markets</button></div>}
            {view.section === "planner" && <PlanSummary plan={visiblePlan} onOpen={() => privateAccess ? setModal("plan") : openScope()} onSketch={sketch} />}
            <footer className="evidence-footer"><button className="text-button" onClick={() => setModal("sources")}>{dataset?.sources.length ?? 0} {view.mode === "demo" ? "sample sources" : "contributing sources"}<ArrowUpRight size={14} /></button><button className="text-button" onClick={() => setModal("coverage")}>Coverage & caveats</button></footer>
          </aside>
        </section>
        <footer className="workspace-footer"><DatasetNotices dataset={dataset} onOpen={() => setModal("coverage")} />{!dataset && <span className="muted">{statusLabel}</span>}<div>{!compact && <><button className="text-button" onClick={() => setModal("save")}>Save view</button><button className="text-button" disabled={!dataset} onClick={() => setModal("export")}>Export results</button></>}<button className="icon-button" disabled={loading} aria-label="Refresh current map" title="Refresh current map" onClick={() => setRefresh(v => v + 1)}><RefreshCw size={14} /></button></div></footer>
      </main>

      {view.section === "saved" && <main className="content-page"><header className="content-title"><div><span className="eyebrow">ON THIS DEVICE</span><h1>Saved views & events</h1></div><button className="button primary" onClick={() => setModal("save")}><Plus size={16} />Save current view</button></header><p className="page-subtitle">Views restore task, area, filters, selected location and a scope reference. Private analytics are requested again and require current access.</p>
        {visibleSavedViews.length ? <div className="saved-grid">{visibleSavedViews.map(item => <article className="saved-card" key={item.id}><header><span className="status-chip">{item.view.mode === "demo" ? "Sample" : item.view.layer === "events" ? "Public live view" : "Authorized workspace view"}</span><button className="icon-button danger" aria-label={`Delete saved view ${item.name}`} onClick={() => removeView(item.id)}><Trash2 size={16} /></button></header><h2>{item.name}</h2><p>{getLayer(item.view.layer)?.label ?? "Map view"} · {periodLabel[item.view.period]}</p><small>Saved {absoluteTime(item.savedAt)}</small><button className="button secondary" onClick={() => openSaved(item)}>Open view <ArrowUpRight size={15} /></button></article>)}</div> : <EmptyState title="Keep a useful perspective" action={<button className="button primary" onClick={() => setModal("save")}>Save current view</button>}><p>Your named views will appear here. Private views are visible only to their verified account.</p></EmptyState>}
        <h2 className="section-title">Saved market plans</h2>{visiblePlans.length ? <div className="saved-grid">{visiblePlans.map(plan => <article className="saved-card" key={plan.id}><header><span className="status-chip">{plan.scope.mode === "demo" ? "Sample plan" : "Authorized workspace plan"}</span><button className="icon-button danger" aria-label={`Delete plan ${plan.name}`} onClick={() => { const next = plans.filter(item => item.id !== plan.id); if (writeStored(storage(), STORAGE_KEYS.plans, next)) setPlans(next); else notify("The plan could not be removed.", "error"); }}><Trash2 size={16} /></button></header><h3>{plan.name}</h3><p>{plan.stops.length} ordered cities · {plan.stops.map(stop => stop.label).join(" → ")}</p><small>Updated {absoluteTime(plan.updatedAt)}</small><button className="button secondary" onClick={() => reopenPlan(plan)}>Reopen plan <ArrowUpRight size={15} /></button></article>)}</div> : <p className="muted">Add a city from Audience &amp; markets to start a plan. Private plans appear for their verified account and workspace membership.</p>}
        <h2 className="section-title">Saved events</h2>{savedEvents.length ? <div className="saved-grid">{savedEvents.map(item => <article className="saved-card" key={`${item.mode}-${item.id}`}><header><span className="status-chip">{item.mode === "demo" ? "Sample event" : "Public event"}</span><button className="icon-button danger" aria-label={`Remove saved event ${item.label}`} disabled={pendingEventIds.includes(`${item.mode}|${item.id}`)} onClick={() => void changeSavedEvent(item, false)}><Trash2 size={16} /></button></header><h3>{item.label}</h3><p>{eventSchedule(item.event).date}</p><span>{item.event?.venueName ?? "Venue details pending"}</span><button className="button secondary" onClick={() => openSavedEvent(item)}>Open on map</button></article>)}</div> : <p className="muted">Open an event detail to save it here. Device saves remain available without a linked analytics workspace.</p>}
      </main>}
      {view.section === "sources" && <main className="content-page"><div className="content-title"><button className="back-link" onClick={() => window.history.length > 1 ? window.history.back() : navigate("explore")}><ArrowLeft size={16} />Back to previous view</button></div>{sourceContent}</main>}
      {!view.embed && <nav className="mobile-nav" aria-label="Mobile navigation">{([{ id: "explore", label: "Map" }, { id: "planner", label: "Plan" }, { id: "saved", label: "Saved" }, { id: "sources", label: "Sources" }] as const).map(item => <button key={item.id} aria-current={view.section === item.id ? "page" : undefined} onClick={() => navigate(item.id)} className={view.section === item.id ? "active" : ""}>{item.label}{item.id === "planner" && visiblePlan.stops.length > 0 ? <span>{visiblePlan.stops.length}</span> : null}</button>)}</nav>}
    </div>

    {modal && <Dialog key={modal} title={{ method: "Reading the map", save: "Save this view", share: "Share a view", embed: "Embed HEAT", actions: "View actions", scope: "Workspace & subject", sources: "Source health", coverage: "Evidence & coverage", compare: "Compare markets", plan: "Your market plan", export: "Export current results", disconnect: "Disconnect this source?" }[modal]} wide={["compare", "plan", "sources"].includes(modal)} onClose={() => { if (view.section === "planner" && (modal === "plan" || modal === "scope")) commit({ section: planReturnSection.current }); setModal(null); setCopyFallback(null); }}>
      {modal === "actions" && <div className="action-menu"><button onClick={() => setModal("save")}>Save current view <Bookmark size={17} /></button><button onClick={() => { setShareVisibility("public"); setModal("share"); }}>Share view <ArrowUpRight size={17} /></button><button disabled={!dataset} onClick={() => setModal("export")}>Export filtered results <Download size={17} /></button><button onClick={() => setModal("embed")}>Embed a widget <Layers3 size={17} /></button>{view.layer !== "events" && <button onClick={() => privateAccess ? setModal("plan") : openScope()}>Open market plan <span>{visiblePlan.stops.length} stops</span></button>}<button onClick={() => setModal("method")}>How to read HEAT <CircleHelp size={17} /></button></div>}
      {modal === "save" && <form onSubmit={event => { event.preventDefault(); saveView(); }}><label className="form-field"><span>View name</span><input autoFocus maxLength={80} value={viewName} onChange={event => setViewName(event.target.value)} placeholder={`${layer.label} · ${periodLabel[view.period]}`} /></label><p className="form-hint">Saves task, layer, period, map camera, searched area, filters, selected location and safe workspace references on this device. It stores no analytics values or credentials. Private views are checked for access when reopened.</p><button className="button primary wide" type="submit">Save view</button></form>}
      {modal === "scope" && <ContextChooser view={view} workspaces={workspaces} loading={contextLoading} error={contextError} onRefresh={() => setContextRefresh(v => v + 1)} onApply={applyScope} onDemo={() => { commit({ mode: "demo", selection: undefined, displayPreset: undefined }); setModal(null); }} />}
      {modal === "sources" && sourceContent}
      {modal === "coverage" && <CoverageDetails dataset={dataset} />}
      {modal === "compare" && <ComparisonTable points={comparePoints} dataset={dataset} plannedIds={visiblePlan.stops.map(stop => stop.id)} onPlan={addToPlan} onRemove={toggleCompare} onExport={() => exportData("csv", comparePoints)} />}
      {modal === "plan" && <PlanEditor plan={visiblePlan} dataset={dataset} scopeLabel={scopeLabel} onChange={savePlan} onExport={exportPlan} onSketch={sketch} />}
      {modal === "export" && <><p className="modal-intro">Export the {points.length} {view.layer === "events" ? "events" : "markets"} matching the current result filter. The summary is recomputed for exactly these records.</p><dl className="point-facts"><div><dt>Scope</dt><dd>{scopeLabel}</dd></div><div><dt>Area</dt><dd>{areaLabel}</dd></div><div><dt>Result filter</dt><dd>{view.search || "None"} · {view.confidence === "high" ? "high confidence" : "all confidence levels"}</dd></div></dl><p className="form-hint">Includes measured intervals, units, metric definitions, source references, quality, full reasons and model metadata. Private exports remain your responsibility to share with authorized recipients.</p><div className="button-row"><button className="button primary" onClick={() => exportData("csv")}><Download size={16} />Download CSV</button><button className="button secondary" onClick={() => exportData("json")}>Full evidence JSON</button></div></>}
      {modal === "share" && <><p className="modal-intro">Share the map’s display settings. A link never contains credentials or the underlying analytics.</p>{view.mode === "live" && view.layer !== "events" && <label className="form-field"><span>Link access</span><select value={shareVisibility} onChange={event => setShareVisibility(event.target.value as "public" | "workspace")}><option value="public">Public display preset · recipient chooses scope</option><option value="workspace" disabled={!view.workspaceId || !view.subjectType}>Same workspace · recipient must have access</option></select></label>}<p className="inline-note">{view.mode === "live" && view.layer !== "events" ? shareVisibility === "workspace" ? "This link retains the workspace and subject reference. Recipients must authenticate and have current membership." : "Private scope and selected record are removed. The recipient sees a clearly labeled preset and chooses their own authorized workspace." : "This link restores the public or sample area, time period, filters and selection."}</p><label className="form-field"><span>View link</span><textarea readOnly rows={4} value={shareURL} onFocus={event => event.target.select()} /></label><button className="button primary" disabled={!shareURL} onClick={() => void copy(shareURL)}><Copy size={16} />Copy link</button></>}
      {modal === "embed" && <><p className="modal-intro">A focused, 360-pixel compact map with an explicit expansion action. Location permission is disabled unless your host intentionally supports it.</p><div className="theme-options" role="group" aria-label="Widget brand">{(["heat", "flow", "tourify"] as const).map(theme => <button key={theme} aria-pressed={embedTheme === theme} className={embedTheme === theme ? "active" : ""} onClick={() => setEmbedTheme(theme)}>{theme === "heat" ? "HEAT" : theme === "flow" ? "Flow" : "Tourify"}</button>)}</div>{view.mode === "live" && view.layer !== "events" ? <p className="inline-note">Private widgets must use the signed-in same-origin host integration. Configure its workspace linkage and proxy before embedding. Display references do not grant access.</p> : null}<label className="form-field"><span>Embed code</span><textarea readOnly rows={6} value={embedCode || "Choose an authorized workspace and typed scope first."} onFocus={event => event.target.select()} /></label><button className="button primary" disabled={!embedCode} onClick={() => void copy(embedCode)}><Copy size={16} />Copy embed</button><p className="form-hint">Brand themes change surrounding surfaces. Layer colors and measurement meanings stay consistent. Use the SDK for authenticated host presets.</p></>}
      {modal === "method" && <div className="method-content"><section><h3>{view.layer === "events" ? renderer === "webgl" ? "Relative activity density" : "Approximate activity halos" : "Fixed city index"}</h3><p>{view.layer === "events" ? renderer === "webgl" ? "The event heat field combines positive activity weights. Its color changes with overlapping points and zoom. It is not an individual event’s fixed index, a headcount or a sellout probability." : "The compatible map shows overlapping activity halos. Their overlap is an approximate visual aid, not the WebGL density calculation. Open an event for its individual index and evidence." : "Each ring represents one city or metro aggregate. Ring size follows its fixed 0–100 index, not a measured neighborhood footprint. Source-compatible reports can be compared using the evidence table."}</p></section><section><h3>Zero, missing & quality</h3><p>Zero and unavailable scores use neutral selectable markers and never create active heat. Faded markers or a visible warning mark identify stale or low-confidence evidence; every location also has explicit quality labels in the list.</p></section><section><h3>Measured time, sync & processing</h3><p>Upcoming event windows look forward. Private reports use the latest complete qualifying source window and show actual bounds. Presence is a completed hourly snapshot. Source observation, sync and score calculation times are separate.</p></section><section><h3>Comparison & planning</h3><p>Different cohort lengths, metric definitions, providers or component sets do not become a shared ranking. Missing evidence stays missing. Opportunity abstains when its required components are incomplete and does not forecast conversion, ticket sales or revenue.</p></section><section><h3>Geography & privacy</h3><p>Private records use approved city and metro aggregates. Small samples are withheld. Listener cohorts from different platforms are not a combined unique audience. Device location only centers this map and is not contributed to a presence layer.</p></section><button className="button primary" onClick={() => setModal(null)}>Return to map</button></div>}
      {modal === "disconnect" && disconnect && <><p className="modal-intro">Disconnect {disconnect.label} from {currentWorkspace?.name ?? "this workspace"}?</p><p>The connector will no longer accept imports and its existing source contributions will stop appearing in live intelligence. Reconnection requires a new authorized setup. Your local market plan stays saved.</p><div className="button-row"><button className="button danger-button" disabled={connectionBusy} onClick={() => void sourceAction(disconnect, "revoke")}>{connectionBusy ? "Disconnecting…" : "Disconnect source"}</button><button className="button secondary" disabled={connectionBusy} onClick={() => setModal("sources")}>Keep connection</button></div></>}
      {copyFallback && <label className="form-field"><span>Select and copy</span><textarea readOnly value={copyFallback} rows={5} onFocus={event => event.target.select()} /></label>}
    </Dialog>}
    {toast && <div className={`toast toast-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>{toast.tone === "success" ? <Check size={17} /> : <CircleHelp size={17} />}<span>{toast.message}</span><button className="icon-button" aria-label="Dismiss message" onClick={() => setToast(null)}><X size={16} /></button></div>}
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{loading ? "Loading map evidence." : error ? error.message : `${points.length} ${view.layer === "events" ? "events" : "markets"} in ${areaLabel.toLowerCase()}. ${view.mode === "demo" ? "Sample data." : ""}`}</div>
  </div>;
}
