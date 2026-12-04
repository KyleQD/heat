import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as LibreMap, ExpressionSpecification } from "maplibre-gl";
import type { FeatureCollection, Point } from "geojson";
import { Crosshair, Expand, Minus, Plus, Layers3 } from "lucide-react";
import type { HeatPoint, LayerId } from "@heat/intelligence";
import type { Bounds } from "./model";
import { heatWeight, priorityLabelIds } from "./map-model";
import "maplibre-gl/dist/maplibre-gl.css";

export interface MapCanvasProps {
  points: HeatPoint[]; layer: LayerId; color: string; selectedId: string | null;
  onSelect: (id: string) => void; onBounds: (bounds: Bounds, zoom: number) => void; onMessage: (message: string) => void;
  routePoints?: Pick<HeatPoint, "id" | "label" | "lat" | "lng">[];
  fitToken: number;
  initialViewport?: { bounds?: readonly [number, number, number, number] | undefined; zoom?: number | undefined } | undefined;
  viewportRequest?: { bounds: readonly [number, number, number, number]; zoom?: number | undefined; token: number } | null;
  allowLocation?: boolean; compact?: boolean; onRenderer?: (renderer: "webgl" | "compatible") => void;
}
const FlatMapCanvas = lazy(() => import("./FlatMapCanvas"));
const animation = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450;
function geojson(points: HeatPoint[]): FeatureCollection<Point> {
  const labels = priorityLabelIds(points, null, 60);
  return { type: "FeatureCollection", features: points.map(point => ({ type: "Feature", id: point.id, geometry: { type: "Point", coordinates: [point.lng, point.lat] },
    properties: { id: point.id, label: point.label, score: point.score ?? 0, unknown: point.score === null, zero: point.score === 0,
      quality: point.freshness === "stale" ? "stale" : point.confidence === "low" ? "low confidence" : point.confidence === "unavailable" ? "unavailable" : "",
      weight: heatWeight(point), priorityLabel: labels.has(point.id) } })) };
}
export function MapCanvas(props: MapCanvasProps) {
  const { points, layer, color, selectedId, onSelect, onBounds, onMessage, routePoints = [], fitToken, initialViewport, viewportRequest, allowLocation = false, compact = false } = props;
  const container = useRef<HTMLDivElement>(null), map = useRef<LibreMap | null>(null);
  const latest = useRef(props); latest.current = props;
  const [ready, setReady] = useState(false), [unavailable, setUnavailable] = useState(false), [showHeat, setShowHeat] = useState(true), [tileError, setTileError] = useState(false);
  const selectedMarker = useRef<maplibregl.Marker | null>(null);
  const initialFitDone = useRef(!!initialViewport?.bounds || initialViewport?.zoom !== undefined);
  useEffect(() => {
    if (!container.current) return;
    let cancelled = false, instance: LibreMap;
    const bounds = initialViewport?.bounds;
    try {
      instance = new maplibregl.Map({ container: container.current, style: import.meta.env.VITE_HEAT_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/dark",
        center: bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : [-115.15, 36.14], zoom: initialViewport?.zoom ?? 11.2,
        minZoom: 0, maxZoom: 22, attributionControl: false, dragRotate: false, pitchWithRotate: false });
      if (bounds && initialViewport?.zoom === undefined) instance.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 30, duration: 0 });
      map.current = instance;
    } catch { setUnavailable(true); return; }
    instance.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    instance.on("error", () => { if (!cancelled) setTileError(true); });
    instance.on("load", () => {
      if (cancelled) return;
      const data = geojson(latest.current.points);
      instance.addSource("heat-data", { type: "geojson", data });
      instance.addSource("heat-points", { type: "geojson", data, cluster: true, clusterMaxZoom: 14, clusterRadius: 38 });
      instance.addLayer({ id: "heat-field", type: "heatmap", source: "heat-data", filter: [">", ["get", "weight"], 0], paint: {
        "heatmap-weight": ["get", "weight"], "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 3, 0.8, 12, 1.5, 17, 2],
        "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 2, 22, 7, 36, 12, 54, 17, 70], "heatmap-opacity": 0.7, "heatmap-color": heatRamp(color) } });
      instance.addLayer({ id: "city-field", type: "circle", source: "heat-data", filter: [">", ["get", "weight"], 0], paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "score"], 0, 10, 25, 16, 50, 23, 100, 34], "circle-color": color,
        "circle-opacity": 0.12, "circle-stroke-color": color, "circle-stroke-opacity": 0.55, "circle-stroke-width": 1.4 } });
      instance.addLayer({ id: "clusters", type: "circle", source: "heat-points", filter: ["has", "point_count"], paint: {
        "circle-radius": ["step", ["get", "point_count"], 19, 20, 23, 100, 28], "circle-color": "#172027", "circle-stroke-width": 2, "circle-stroke-color": color } });
      instance.addLayer({ id: "cluster-count", type: "symbol", source: "heat-points", filter: ["has", "point_count"], layout: {
        "text-field": ["get", "point_count_abbreviated"], "text-font": ["Noto Sans Regular"], "text-size": 13 }, paint: { "text-color": "#ffffff" } });
      instance.addLayer({ id: "point-target", type: "circle", source: "heat-points", filter: ["!", ["has", "point_count"]], paint: { "circle-radius": 20, "circle-color": color, "circle-opacity": 0 } });
      instance.addLayer({ id: "point-center", type: "circle", source: "heat-points", filter: ["!", ["has", "point_count"]], paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "score"], 0, 5, 100, 8], "circle-color": pointColor(color),
        "circle-opacity": ["case", ["==", ["get", "quality"], "stale"], 0.55, 1], "circle-stroke-width": 2, "circle-stroke-color": "#e8edf0" } });
      instance.addLayer({ id: "point-label", type: "symbol", source: "heat-points", filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "priorityLabel"], true]], layout: {
        "text-field": ["concat", ["get", "label"], ["case", ["==", ["get", "quality"], ""], "", ["concat", " · ", ["get", "quality"]]]],
        "text-font": ["Noto Sans Regular"], "text-size": 12, "text-anchor": "top", "text-offset": [0, 1.4], "text-max-width": 15, "text-padding": 14, "text-optional": true,
        "symbol-sort-key": ["-", 100, ["get", "score"]] }, paint: { "text-color": "#f0f1f4", "text-halo-color": "#101318", "text-halo-width": 2 } });
      instance.addSource("tour-route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      instance.addLayer({ id: "tour-route-line", type: "line", source: "tour-route", paint: { "line-color": "#b6a2ff", "line-width": 2.5, "line-opacity": 0.9, "line-dasharray": [2, 2] } });
      for (const id of ["point-target", "point-center", "point-label"]) instance.on("click", id, event => { const idValue = event.features?.[0]?.properties?.id; if (typeof idValue === "string") latest.current.onSelect(idValue); });
      instance.on("click", "clusters", async event => {
        const feature = event.features?.[0]; if (!feature || feature.geometry.type !== "Point") return;
        const zoom = await (instance.getSource("heat-points") as GeoJSONSource).getClusterExpansionZoom(Number(feature.properties.cluster_id));
        if (!cancelled) instance.easeTo({ center: feature.geometry.coordinates as [number, number], zoom, duration: animation() });
      });
      for (const id of ["point-target", "point-label", "clusters"]) { instance.on("mouseenter", id, () => { instance.getCanvas().style.cursor = "pointer"; }); instance.on("mouseleave", id, () => { instance.getCanvas().style.cursor = ""; }); }
      latest.current.onRenderer?.("webgl"); setReady(true);
    });
    instance.on("moveend", () => { const b = instance.getBounds(); latest.current.onBounds([Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], instance.getZoom()); });
    const observer = new ResizeObserver(() => instance.resize()); observer.observe(container.current);
    return () => { cancelled = true; observer.disconnect(); selectedMarker.current?.remove(); instance.remove(); map.current = null; };
  }, []);
  useEffect(() => {
    const instance = map.current; if (!instance || !ready) return;
    const data = geojson(points);
    (instance.getSource("heat-data") as GeoJSONSource).setData(data); (instance.getSource("heat-points") as GeoJSONSource).setData(data);
    instance.setPaintProperty("heat-field", "heatmap-color", heatRamp(color));
    instance.setPaintProperty("city-field", "circle-color", color); instance.setPaintProperty("city-field", "circle-stroke-color", color);
    instance.setPaintProperty("clusters", "circle-stroke-color", color); instance.setPaintProperty("point-center", "circle-color", pointColor(color));
    instance.setLayoutProperty("heat-field", "visibility", showHeat && layer === "events" ? "visible" : "none");
    instance.setLayoutProperty("city-field", "visibility", showHeat && layer !== "events" ? "visible" : "none");
    if (!initialFitDone.current && points.length) { fit(instance, points); initialFitDone.current = true; }
  }, [points, layer, color, ready, showHeat]);
  useEffect(() => {
    const instance = map.current; if (!instance || !ready) return;
    selectedMarker.current?.remove(); selectedMarker.current = null;
    const point = points.find(p => p.id === selectedId); if (!point) return;
    const label = document.createElement("div"); label.className = "selected-map-label";
    const name = document.createElement("strong"); name.textContent = point.label;
    const value = document.createElement("span"); value.textContent = point.score === null ? "Insufficient evidence" : `${Math.round(point.score)} / 100 · ${point.freshness === "stale" ? "stale evidence" : `${point.confidence} confidence`}`;
    label.append(name, value); selectedMarker.current = new maplibregl.Marker({ element: label, anchor: "bottom", offset: [0, -20] }).setLngLat([point.lng, point.lat]).addTo(instance);
    if (!instance.getBounds().contains([point.lng, point.lat])) instance.easeTo({ center: [point.lng, point.lat], duration: animation() });
  }, [selectedId, points, ready]);
  useEffect(() => { if (fitToken > 0 && map.current && ready) fit(map.current, routePoints.length ? routePoints : points); }, [fitToken, ready]);
  useEffect(() => {
    if (!viewportRequest || !map.current || !ready) return;
    const { bounds, zoom } = viewportRequest;
    if (zoom !== undefined) map.current.easeTo({ center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2], zoom, duration: animation() });
    else map.current.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 28, duration: animation() });
  }, [viewportRequest?.token, ready]);
  useEffect(() => {
    if (!map.current || !ready) return;
    (map.current.getSource("tour-route") as GeoJSONSource)?.setData({ type: "FeatureCollection", features: routePoints.length < 2 ? [] : [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: routePoints.map(p => [p.lng, p.lat]) } }] });
  }, [routePoints, ready]);
  function locate() {
    if (!navigator.geolocation) { onMessage("Location is unavailable. Choose a supported city instead."); return; }
    navigator.geolocation.getCurrentPosition(position => { map.current?.easeTo({ center: [position.coords.longitude, position.coords.latitude], zoom: 11, duration: animation() }); onMessage("Map centered. Choose Update this area to load results here. Your precise position is not contributed to HEAT."); }, () => onMessage("Location permission is unavailable. Use the city search to choose an area."), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }
  if (unavailable) return <Suspense fallback={<div className="map-loading" role="status">Preparing compatible map…</div>}><FlatMapCanvas {...props} /></Suspense>;
  return <div className="map-canvas-wrap"><div className="map-canvas" ref={container} role="region" aria-label="Interactive HEAT map. The results list provides all locations and actions." />
    {tileError && <div className="map-network-note">Some basemap tiles are unavailable. Use the results list for all evidence.</div>}
    <div className={`map-tools ${compact ? "compact-tools" : ""}`} aria-label="Map controls">{!compact && <><button title="Zoom in" aria-label="Zoom in" onClick={() => map.current?.zoomIn({ duration: animation() })}><Plus size={18} /></button><button title="Zoom out" aria-label="Zoom out" onClick={() => map.current?.zoomOut({ duration: animation() })}><Minus size={18} /></button></>}
      <button title="Fit results" aria-label="Fit loaded results" onClick={() => map.current && fit(map.current, points)}><Expand size={18} /></button>{allowLocation && <button title="Center on my location" aria-label="Center on my location" onClick={locate}><Crosshair size={18} /></button>}
      <button title={layer === "events" ? "Activity density overlay" : "City index rings"} aria-pressed={showHeat} aria-label={layer === "events" ? "Toggle relative activity density" : "Toggle city index rings"} disabled={!ready} onClick={() => setShowHeat(value => !value)}><Layers3 size={18} /></button>
    </div></div>;
}
function fit(map: LibreMap, points: readonly Pick<HeatPoint, "lat" | "lng">[]): void {
  if (!points.length) return;
  const bounds = new maplibregl.LngLatBounds(); points.forEach(p => bounds.extend([p.lng, p.lat]));
  const height = map.getContainer().clientHeight;
  map.fitBounds(bounds, { padding: { top: Math.min(65, height * .2), bottom: Math.min(50, height * .16), left: 38, right: 58 }, maxZoom: 12, duration: animation() });
}
function pointColor(color: string): ExpressionSpecification { return ["case", ["any", ["get", "unknown"], ["get", "zero"]], "#8e99a7", color]; }
function heatRamp(color: string): ExpressionSpecification { return ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(0,0,0,0)", .2, color + "33", .45, color + "88", .75, color, 1, "#ffe9b2"]; }
