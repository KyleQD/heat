import { lazy, Suspense, useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as LibreMap, ExpressionSpecification } from "maplibre-gl";
import type { FeatureCollection, Point } from "geojson";
import { Crosshair, Expand, Minus, Plus, Layers3, MapPin } from "lucide-react";
import type { HeatPoint, LayerId } from "@heat/intelligence";
import "maplibre-gl/dist/maplibre-gl.css";

export interface MapCanvasProps {
  points: HeatPoint[];
  layer: LayerId;
  color: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onBounds: (bounds: [number, number, number, number], zoom: number) => void;
  onMessage: (message: string) => void;
  routePoints?: HeatPoint[];
  fitToken: number;
  initialViewport?: { bounds?: [number, number, number, number] | undefined; zoom?: number | undefined } | undefined;
}
const FlatMapCanvas = lazy(() => import("./FlatMapCanvas"));

function geojson(points: HeatPoint[]): FeatureCollection<Point> {
  return { type: "FeatureCollection", features: points.map(p => ({
    type: "Feature", id: p.id, geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    properties: { id: p.id, label: p.label, score: p.score ?? 0, unknown: p.score === null, confidence: p.confidence, weight: p.score === null ? 0 : Math.max(0.04, p.score / 100) },
  })) };
}

export function MapCanvas({ points, layer, color, selectedId, onSelect, onBounds, onMessage, routePoints = [], fitToken, initialViewport }: MapCanvasProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<LibreMap | null>(null);
  const latest = useRef({ points, onSelect, onBounds, onMessage });
  latest.current = { points, onSelect, onBounds, onMessage };
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [showHeat, setShowHeat] = useState(true);
  const [tileError, setTileError] = useState(false);
  const selectedMarker = useRef<maplibregl.Marker | null>(null);
  const lastLayer = useRef<LayerId | null>(initialViewport?.bounds || initialViewport?.zoom !== undefined ? layer : null);

  useEffect(() => {
    if (!container.current) return;
    let cancelled = false;
    let instance: LibreMap;
    const requestedBounds = initialViewport?.bounds;
    const center: [number, number] = requestedBounds ? [(requestedBounds[0] + requestedBounds[2]) / 2, (requestedBounds[1] + requestedBounds[3]) / 2] : [-115.15, 36.14];
    try {
      instance = new maplibregl.Map({
        container: container.current,
        style: import.meta.env.VITE_HEAT_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/dark",
        center, zoom: initialViewport?.zoom ?? 11.2,
        minZoom: 0, maxZoom: 22,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
      });
      if (requestedBounds && initialViewport?.zoom === undefined) instance.fitBounds([[requestedBounds[0], requestedBounds[1]], [requestedBounds[2], requestedBounds[3]]], { padding: 30, duration: 0 });
      map.current = instance;
    } catch (reason) {
      console.info("HEAT is using its compatible 2D map renderer.");
      setUnavailable(true);
      return;
    }
    instance.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    instance.addControl(new maplibregl.ScaleControl({ maxWidth: 90, unit: "imperial" }), "bottom-left");
    instance.on("error", () => { if (!cancelled) setTileError(true); });
    instance.on("load", () => {
      if (cancelled) return;
      instance.addSource("heat-points", { type: "geojson", data: geojson(latest.current.points) });
      instance.addLayer({ id: "heat-field", type: "heatmap", source: "heat-points", paint: {
        "heatmap-weight": ["get", "weight"],
        "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 3, 0.8, 12, 1.5, 17, 2.0],
        "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 2, 24, 7, 44, 12, 58, 17, 76],
        "heatmap-opacity": 0.8,
        "heatmap-color": heatRamp(color),
      } });
      instance.addLayer({ id: "point-halo", type: "circle", source: "heat-points", paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "score"], 0, 9, 100, 19],
        "circle-color": color, "circle-opacity": 0.1, "circle-stroke-width": 1, "circle-stroke-color": color, "circle-stroke-opacity": 0.4,
      } });
      instance.addLayer({ id: "point-center", type: "circle", source: "heat-points", paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "score"], 0, 3.5, 100, 6.5],
        "circle-color": color, "circle-stroke-width": 1.7, "circle-stroke-color": "#f9dfb6",
      } });
      instance.addLayer({ id: "point-label", type: "symbol", source: "heat-points", layout: {
        "text-field": ["get", "label"], "text-font": ["Noto Sans Regular"],
        "text-size": 13, "text-anchor": "top", "text-offset": [0, 1.5],
        "text-max-width": 12, "text-padding": 12, "text-optional": true,
      }, paint: { "text-color": "#ede8de", "text-halo-color": "#101716", "text-halo-width": 2 } });
      instance.addSource("tour-route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      instance.addLayer({ id: "tour-route-line", type: "line", source: "tour-route", paint: { "line-color": "#b6a2ff", "line-width": 2.5, "line-opacity": 0.9, "line-dasharray": [2, 2] } });
      for (const id of ["point-halo", "point-center", "point-label"]) {
        instance.on("click", id, event => {
          const idValue = event.features?.[0]?.properties?.id;
          if (typeof idValue === "string") latest.current.onSelect(idValue);
        });
        instance.on("mouseenter", id, () => { instance.getCanvas().style.cursor = "pointer"; });
        instance.on("mouseleave", id, () => { instance.getCanvas().style.cursor = ""; });
      }
      setReady(true);
    });
    instance.on("moveend", () => {
      const b = instance.getBounds();
      // Longitude wrapping is a rendering concern; the API accepts canonical bbox values.
      latest.current.onBounds([Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], instance.getZoom());
    });
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container.current);
    return () => { cancelled = true; observer.disconnect(); selectedMarker.current?.remove(); instance.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource("heat-points") as GeoJSONSource | undefined)?.setData(geojson(points));
    m.setPaintProperty("heat-field", "heatmap-color", heatRamp(color));
    m.setPaintProperty("point-halo", "circle-color", color);
    m.setPaintProperty("point-halo", "circle-stroke-color", color);
    m.setPaintProperty("point-center", "circle-color", ["case", ["get", "unknown"], "#7d9180", color]);
    if (lastLayer.current !== layer && points.length > 0) { fit(m, points); lastLayer.current = layer; }
  }, [points, layer, color, ready]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    selectedMarker.current?.remove();
    selectedMarker.current = null;
    const p = points.find(p => p.id === selectedId);
    if (!p) return;
    const label = document.createElement("div");
    label.className = "selected-map-label";
    const name = document.createElement("strong"); name.textContent = p.label;
    const value = document.createElement("span"); value.textContent = p.score === null ? "Insufficient data" : `${Math.round(p.score)} / 100 intensity`;
    label.append(name, value);
    selectedMarker.current = new maplibregl.Marker({ element: label, anchor: "bottom", offset: [0, -24] }).setLngLat([p.lng, p.lat]).addTo(m);
    if (!m.getBounds().contains([p.lng, p.lat])) m.easeTo({ center: [p.lng, p.lat], duration: 800 });
  }, [selectedId, points, ready]);

  useEffect(() => {
    if (fitToken > 0 && map.current && ready && points.length) fit(map.current, routePoints.length > 1 ? routePoints : points);
  }, [fitToken, ready]);

  useEffect(() => {
    if (!map.current || !ready) return;
    const source = map.current.getSource("tour-route") as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: routePoints.length < 2 ? [] : [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: routePoints.map(p => [p.lng, p.lat]) } }] });
  }, [routePoints, ready]);

  function toggleHeat() { setShowHeat(v => { map.current?.setLayoutProperty("heat-field", "visibility", v ? "none" : "visible"); return !v; }); }
  function locate() {
    if (!navigator.geolocation) { onMessage("Location is unavailable in this browser. Search for a market instead."); return; }
    navigator.geolocation.getCurrentPosition(position => {
      map.current?.easeTo({ center: [position.coords.longitude, position.coords.latitude], zoom: 11, duration: 900 });
      onMessage("Map centered on your location. Precise coordinates stay on this device.");
    }, () => onMessage("Location permission is unavailable. You can still explore every market on the map."), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }

  if (unavailable) return <Suspense fallback={<div className="map-loading" role="status">Preparing compatible map…</div>}><FlatMapCanvas points={points} layer={layer} color={color} selectedId={selectedId} onSelect={onSelect} onBounds={onBounds} onMessage={onMessage} routePoints={routePoints} fitToken={fitToken} initialViewport={initialViewport} /></Suspense>;

  return <div className="map-canvas-wrap">
    <div className="map-canvas" ref={container} aria-label="Interactive HEAT map. All map locations are also available in the ranked list." />
    {unavailable && <div className="map-unavailable"><MapPin size={32} /><h3>Map graphics are unavailable</h3><p>Use the ranked list to explore the same locations and insights.</p></div>}
    {tileError && !unavailable && <div className="map-network-note">Some map tiles could not load. Analytics remain available in the list.</div>}
    <div className="map-tools" aria-label="Map controls">
      <button aria-label="Zoom in" onClick={() => map.current?.zoomIn()}><Plus size={19} /></button>
      <button aria-label="Zoom out" onClick={() => map.current?.zoomOut()}><Minus size={19} /></button>
      <span />
      <button aria-label="Fit all locations" onClick={() => map.current && fit(map.current, points)}><Expand size={18} /></button>
      <button aria-label="Center on my location" onClick={locate}><Crosshair size={18} /></button>
      <button className={showHeat ? "active" : ""} aria-pressed={showHeat} aria-label="Toggle heat overlay" disabled={!ready} onClick={toggleHeat}><Layers3 size={18} /></button>
    </div>
  </div>;
}

function fit(map: LibreMap, points: HeatPoint[]): void {
  if (!points.length) return;
  const bounds = new maplibregl.LngLatBounds();
  points.forEach(p => bounds.extend([p.lng, p.lat]));
  map.fitBounds(bounds, { padding: { top: 100, bottom: 80, left: 60, right: 70 }, maxZoom: 12, duration: 800 });
}
function heatRamp(color: string): ExpressionSpecification {
  return ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(0,0,0,0)", 0.1, "rgba(73,86,52,0.18)", 0.3, color + "66", 0.58, color + "bb", 0.8, color, 1, "#ffe9b2"];
}
