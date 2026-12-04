import { useEffect, useRef, useState } from "react";
import * as L from "leaflet";
import { Crosshair, Expand, Layers3, Minus, Plus } from "lucide-react";
import type { MapCanvasProps } from "./MapCanvas";
import type { HeatPoint } from "@heat/intelligence";
import { clusterPoints, collisionSafeLabelIds, heatWeight } from "./map-model";
import "leaflet/dist/leaflet.css";

/** Compatible renderer uses fixed city rings and approximate overlapping event halos. */
export default function FlatMapCanvas(props: MapCanvasProps) {
  const { points, layer, color, selectedId, onMessage, routePoints = [], fitToken, initialViewport, viewportRequest, allowLocation = false, compact = false } = props;
  const element = useRef<HTMLDivElement>(null), map = useRef<L.Map | null>(null), heatGroup = useRef<L.LayerGroup | null>(null), pointGroup = useRef<L.LayerGroup | null>(null), route = useRef<L.Polyline | null>(null);
  const latest = useRef(props); latest.current = props;
  const [ready, setReady] = useState(false), [showHeat, setShowHeat] = useState(true), [tilesFailed, setTilesFailed] = useState(false), [zoom, setZoom] = useState(initialViewport?.zoom ?? 11);
  const initialFitDone = useRef(!!initialViewport?.bounds || initialViewport?.zoom !== undefined);
  useEffect(() => {
    if (!element.current) return;
    const bounds = initialViewport?.bounds;
    const instance = L.map(element.current, { zoomControl: false, attributionControl: false, minZoom: 0, maxZoom: 22, zoomSnap: .25, scrollWheelZoom: !compact }).setView(bounds ? [(bounds[1] + bounds[3]) / 2, (bounds[0] + bounds[2]) / 2] : [36.14, -115.15], initialViewport?.zoom ?? 11);
    if (bounds && initialViewport?.zoom === undefined) instance.fitBounds([[bounds[1], bounds[0]], [bounds[3], bounds[2]]], { padding: [28, 28], animate: false });
    map.current = instance;
    const tiles = L.tileLayer(import.meta.env.VITE_HEAT_RASTER_TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: import.meta.env.VITE_HEAT_RASTER_ATTRIBUTION ?? '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>', maxNativeZoom: 19, maxZoom: 22, updateWhenIdle: true, keepBuffer: 1 }).addTo(instance);
    tiles.on("tileerror", () => setTilesFailed(true));
    L.control.attribution({ position: "bottomright", prefix: false }).addTo(instance);
    const heatPane = instance.createPane("heat-field"); heatPane.style.zIndex = "420"; heatPane.style.pointerEvents = "none";
    instance.createPane("heat-markers").style.zIndex = "450";
    heatGroup.current = L.layerGroup().addTo(instance); pointGroup.current = L.layerGroup().addTo(instance);
    route.current = L.polyline([], { color: "#b6a2ff", weight: 2.5, opacity: .9, dashArray: "7 8", interactive: false }).addTo(instance);
    instance.on("moveend", () => { const b = instance.getBounds(); latest.current.onBounds([Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], instance.getZoom()); setZoom(instance.getZoom()); });
    const observer = new ResizeObserver(() => instance.invalidateSize({ pan: false })); observer.observe(element.current);
    latest.current.onRenderer?.("compatible"); setReady(true);
    return () => { observer.disconnect(); instance.remove(); map.current = null; };
  }, []);
  useEffect(() => {
    const instance = map.current, heat = heatGroup.current, markers = pointGroup.current; if (!instance || !heat || !markers || !ready) return;
    heat.clearLayers(); markers.clearLayers();
    const groups = layer === "events" ? clusterPoints(points, zoom, selectedId) : points.map(p => ({ id: p.id, lat: p.lat, lng: p.lng, points: [p] }));
    const labels = collisionSafeLabelIds(groups.flatMap(group => group.points.length === 1 && instance.getBounds().contains([group.lat, group.lng]) ? group.points : []), zoom, selectedId, 12);
    groups.forEach(group => {
      if (group.points.length > 1) {
        const pin = document.createElement("div"); pin.className = "flat-cluster"; pin.textContent = String(group.points.length); pin.style.setProperty("--point-color", color);
        L.marker([group.lat, group.lng], { pane: "heat-markers", title: `${group.points.length} events. Activate to zoom in.`, alt: `${group.points.length} events`, keyboard: true, icon: L.divIcon({ html: pin, className: "flat-cluster-icon", iconSize: [44, 44], iconAnchor: [22, 22] }) }).addTo(markers).on("click", () => { const b = L.latLngBounds(group.points.map(p => [p.lat, p.lng])); instance.fitBounds(b, { padding: [45, 45], maxZoom: Math.max(15, instance.getZoom() + 2), animate: false }); });
        return;
      }
      const point = group.points[0]!;
      if (heatWeight(point) > 0 && showHeat) {
        const diameter = layer === "events" ? 60 + point.score! * .8 : 20 + point.score! * .48;
        const disc = document.createElement("div"); disc.className = layer === "events" ? "flat-heat-disc" : "flat-city-ring";
        disc.style.width = `${diameter}px`; disc.style.height = `${diameter}px`; disc.style.setProperty("--point-color", color);
        if (layer === "events") { disc.style.opacity = String(.2 + point.score! / 180); disc.style.background = `radial-gradient(circle, ${color}b0 0%, ${color}70 24%, ${color}25 48%, transparent 72%)`; }
        L.marker([point.lat, point.lng], { pane: "heat-field", interactive: false, keyboard: false, icon: L.divIcon({ html: disc, className: "flat-heat-icon", iconSize: [diameter, diameter], iconAnchor: [diameter / 2, diameter / 2] }) }).addTo(heat);
      }
      const pin = document.createElement("div"); pin.className = `flat-marker-dot ${point.freshness === "stale" || point.confidence === "low" ? "low-quality" : ""}`;
      pin.style.setProperty("--point-color", heatWeight(point) === 0 ? "#8e99a7" : color);
      if (point.freshness === "stale" || point.confidence === "low") pin.textContent = "!";
      const marker = L.marker([point.lat, point.lng], { pane: "heat-markers", title: `${point.label} · ${point.freshness === "stale" ? "stale evidence" : point.confidence + " confidence"}`, alt: point.label, keyboard: true, zIndexOffset: point.id === selectedId ? 1000 : 0,
        icon: L.divIcon({ html: pin, className: `flat-point-icon ${point.id === selectedId ? "selected" : ""}`, iconSize: [40, 40], iconAnchor: [20, 20] }) }).addTo(markers);
      const label = document.createElement("span"); label.textContent = point.label + (point.freshness === "stale" ? " · stale" : "");
      marker.bindTooltip(label, { permanent: labels.has(point.id), direction: "bottom", offset: [0, 12], className: "flat-point-label" });
      marker.on("click", () => latest.current.onSelect(point.id));
    });
    if (!initialFitDone.current && points.length) { fit(instance, points); initialFitDone.current = true; }
  }, [points, layer, color, showHeat, ready, zoom, selectedId]);
  useEffect(() => { const point = points.find(p => p.id === selectedId); if (map.current && ready && point && !map.current.getBounds().contains([point.lat, point.lng])) map.current.panTo([point.lat, point.lng], { animate: false }); }, [selectedId, points, ready]);
  useEffect(() => { if (fitToken > 0 && map.current && ready) fit(map.current, routePoints.length ? routePoints : points); }, [fitToken, ready]);
  useEffect(() => { route.current?.setLatLngs(routePoints.map(p => [p.lat, p.lng])); }, [routePoints, ready]);
  useEffect(() => { if (!viewportRequest || !map.current || !ready) return; const { bounds, zoom: requestedZoom } = viewportRequest;
    if (requestedZoom !== undefined) map.current.setView([(bounds[1] + bounds[3]) / 2, (bounds[0] + bounds[2]) / 2], requestedZoom, { animate: false });
    else map.current.fitBounds([[bounds[1], bounds[0]], [bounds[3], bounds[2]]], { padding: [28, 28], animate: false });
  }, [viewportRequest?.token, ready]);
  function locate() {
    if (!navigator.geolocation) { onMessage("Location is unavailable. Choose a supported city instead."); return; }
    navigator.geolocation.getCurrentPosition(position => { map.current?.setView([position.coords.latitude, position.coords.longitude], 11, { animate: false }); onMessage("Map centered. Choose Update this area to load results here. Your precise position is not contributed to HEAT."); }, () => onMessage("Location permission is unavailable. Choose a city instead."), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }
  return <div className="map-canvas-wrap flat-map"><div ref={element} className="map-canvas" role="region" aria-label="Compatible HEAT map. The results list provides all locations and actions." />
    {tilesFailed && <div className="map-network-note">Some basemap tiles are unavailable. Markers and results remain usable.</div>}
    <div className={`map-tools ${compact ? "compact-tools" : ""}`} aria-label="Map controls">{!compact && <><button aria-label="Zoom in" title="Zoom in" onClick={() => map.current?.zoomIn()}><Plus size={18} /></button><button aria-label="Zoom out" title="Zoom out" onClick={() => map.current?.zoomOut()}><Minus size={18} /></button></>}
      <button aria-label="Fit loaded results" title="Fit results" onClick={() => map.current && fit(map.current, points)}><Expand size={18} /></button>{allowLocation && <button aria-label="Center on my location" title="Center on my location" onClick={locate}><Crosshair size={18} /></button>}
      <button aria-pressed={showHeat} aria-label={layer === "events" ? "Toggle approximate activity halos" : "Toggle city index rings"} title={layer === "events" ? "Approximate activity halos" : "City index rings"} onClick={() => setShowHeat(value => !value)}><Layers3 size={18} /></button>
    </div></div>;
}
function fit(map: L.Map, points: readonly Pick<HeatPoint, "lat" | "lng">[]) { if (!points.length) return; const h = map.getSize().y; map.fitBounds(L.latLngBounds(points.map(p => [p.lat, p.lng])), { paddingTopLeft: [38, Math.min(65, h * .2)], paddingBottomRight: [58, Math.min(50, h * .16)], maxZoom: 12, animate: false }); }
