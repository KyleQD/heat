import { useEffect, useRef, useState } from "react";
import * as L from "leaflet";
import { Crosshair, Expand, Layers3, Minus, Plus } from "lucide-react";
import type { MapCanvasProps } from "./MapCanvas";
import type { HeatPoint, LayerId } from "@heat/intelligence";
import "leaflet/dist/leaflet.css";

/** CPU/DOM fallback for embedded browsers without WebGL2. Same canonical data. */
export default function FlatMapCanvas({ points, layer, color, selectedId, onSelect, onBounds, onMessage, routePoints = [], fitToken, initialViewport }: MapCanvasProps) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const heatGroup = useRef<L.LayerGroup | null>(null);
  const pointGroup = useRef<L.LayerGroup | null>(null);
  const route = useRef<L.Polyline | null>(null);
  const markerMap = useRef(new Map<string, L.Marker>());
  const latest = useRef({ onSelect, onBounds });
  latest.current = { onSelect, onBounds };
  const [ready, setReady] = useState(false);
  const [showHeat, setShowHeat] = useState(true);
  const [tilesFailed, setTilesFailed] = useState(false);
  const lastLayer = useRef<LayerId | null>(initialViewport?.bounds || initialViewport?.zoom !== undefined ? layer : null);

  useEffect(() => {
    if (!element.current) return;
    const requestedBounds = initialViewport?.bounds;
    const center: L.LatLngTuple = requestedBounds ? [(requestedBounds[1] + requestedBounds[3]) / 2, (requestedBounds[0] + requestedBounds[2]) / 2] : [36.14, -115.15];
    const instance = L.map(element.current, { zoomControl: false, attributionControl: false, minZoom: 0, maxZoom: 22, zoomSnap: 0.25, scrollWheelZoom: true }).setView(center, initialViewport?.zoom ?? 11);
    if (requestedBounds && initialViewport?.zoom === undefined) instance.fitBounds([[requestedBounds[1], requestedBounds[0]], [requestedBounds[3], requestedBounds[2]]], { padding: [30, 30], animate: false });
    map.current = instance;
    const tiles = L.tileLayer(import.meta.env.VITE_HEAT_RASTER_TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: import.meta.env.VITE_HEAT_RASTER_ATTRIBUTION ?? '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      maxNativeZoom: 19, maxZoom: 22, updateWhenIdle: true, keepBuffer: 1,
    }).addTo(instance);
    tiles.on("tileerror", () => setTilesFailed(true));
    L.control.attribution({ position: "bottomright", prefix: false }).addTo(instance);
    L.control.scale({ position: "bottomleft", maxWidth: 85, metric: false }).addTo(instance);
    const heatPane = instance.createPane("heat-field"); heatPane.style.zIndex = "420"; heatPane.style.pointerEvents = "none";
    const pointsPane = instance.createPane("heat-markers"); pointsPane.style.zIndex = "450";
    heatGroup.current = L.layerGroup().addTo(instance);
    pointGroup.current = L.layerGroup().addTo(instance);
    route.current = L.polyline([], { color: "#b6a2ff", weight: 2.5, opacity: 0.8, dashArray: "7 8", interactive: false }).addTo(instance);
    instance.on("moveend", () => {
      const b = instance.getBounds();
      latest.current.onBounds([Math.max(-180, b.getWest()), Math.max(-85, b.getSouth()), Math.min(180, b.getEast()), Math.min(85, b.getNorth())], instance.getZoom());
    });
    const observer = new ResizeObserver(() => instance.invalidateSize({ pan: false }));
    observer.observe(element.current);
    setReady(true);
    return () => { observer.disconnect(); instance.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current, heat = heatGroup.current, markers = pointGroup.current;
    if (!m || !heat || !markers || !ready) return;
    heat.clearLayers(); markers.clearLayers(); markerMap.current.clear();
    points.forEach(point => {
      const score = point.score ?? 0;
      if (point.score !== null && showHeat) {
        const diameter = Math.round(85 + score * 1.2);
        const disc = document.createElement("div");
        disc.className = "flat-heat-disc";
        disc.style.width = `${diameter}px`; disc.style.height = `${diameter}px`;
        disc.style.opacity = String(0.3 + score / 180);
        disc.style.background = `radial-gradient(circle, #ffe8ad88 0%, ${color}bb 10%, ${color}80 24%, ${color}35 42%, ${color}10 58%, transparent 72%)`;
        L.marker([point.lat, point.lng], { pane: "heat-field", interactive: false, keyboard: false, icon: L.divIcon({ html: disc, className: "flat-heat-icon", iconSize: [diameter, diameter], iconAnchor: [diameter / 2, diameter / 2] }) }).addTo(heat);
      }
      const pin = document.createElement("div"); pin.className = "flat-marker-dot";
      pin.style.setProperty("--point-color", point.score === null ? "#8b9d8d" : color);
      const marker = L.marker([point.lat, point.lng], {
        pane: "heat-markers", title: point.label, alt: point.label, keyboard: true,
        icon: L.divIcon({ html: pin, className: "flat-point-icon", iconSize: [28, 28], iconAnchor: [14, 14] }),
      }).addTo(markers);
      const label = document.createElement("span"); label.textContent = point.label;
      marker.bindTooltip(label, { permanent: points.length <= 40, direction: "bottom", offset: [0, 13], className: "flat-point-label" });
      marker.on("click", () => latest.current.onSelect(point.id));
      markerMap.current.set(point.id, marker);
    });
    if (lastLayer.current !== layer && points.length) { fit(m, points); lastLayer.current = layer; }
  }, [points, layer, color, showHeat, ready]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    markerMap.current.forEach((marker, id) => {
      marker.getElement()?.classList.toggle("selected", id === selectedId);
      marker.setZIndexOffset(id === selectedId ? 1000 : 0);
    });
    const p = points.find(p => p.id === selectedId);
    if (p && !m.getBounds().contains([p.lat, p.lng])) m.panTo([p.lat, p.lng]);
  }, [selectedId, points, ready]);

  useEffect(() => { if (fitToken > 0 && map.current && ready) fit(map.current, routePoints.length > 1 ? routePoints : points); }, [fitToken, ready]);
  useEffect(() => { route.current?.setLatLngs(routePoints.map(p => [p.lat, p.lng])); }, [routePoints, ready]);

  function locate() {
    if (!navigator.geolocation) { onMessage("Location is unavailable. Search for a market instead."); return; }
    navigator.geolocation.getCurrentPosition(position => {
      map.current?.setView([position.coords.latitude, position.coords.longitude], 11);
      onMessage("Map centered on your location. Precise coordinates stay on this device.");
    }, () => onMessage("Location permission is unavailable. You can still explore the map."), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }

  return <div className="map-canvas-wrap flat-map">
    <div ref={element} className="map-canvas" aria-label="Interactive HEAT map using compatible 2D graphics. Locations are also in the ranked list." />
    {tilesFailed && <div className="map-network-note">Some basemap tiles are unavailable. Location markers and the ranked list remain usable.</div>}
    <div className="map-tools" aria-label="Map controls">
      <button aria-label="Zoom in" onClick={() => map.current?.zoomIn()}><Plus size={19} /></button>
      <button aria-label="Zoom out" onClick={() => map.current?.zoomOut()}><Minus size={19} /></button>
      <span />
      <button aria-label="Fit all locations" onClick={() => map.current && fit(map.current, points)}><Expand size={18} /></button>
      <button aria-label="Center on my location" onClick={locate}><Crosshair size={18} /></button>
      <button className={showHeat ? "active" : ""} aria-pressed={showHeat} aria-label="Toggle heat overlay" onClick={() => setShowHeat(v => !v)}><Layers3 size={18} /></button>
    </div>
  </div>;
}

function fit(map: L.Map, points: HeatPoint[]) {
  if (!points.length) return;
  map.fitBounds(L.latLngBounds(points.map(p => [p.lat, p.lng])), { paddingTopLeft: [55, 125], paddingBottomRight: [70, 90], maxZoom: 12, animate: false });
}
