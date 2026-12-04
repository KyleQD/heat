import type { HeatPoint } from "@heat/intelligence";

/** Zero and missing measurements remain selectable without creating active heat. */
export function heatWeight(point: Pick<HeatPoint, "score">): number { return point.score === null || point.score <= 0 ? 0 : Math.min(1, point.score / 100); }
export interface PointCluster { id: string; lat: number; lng: number; points: HeatPoint[] }
export function priorityLabelIds(points: readonly HeatPoint[], selectedId: string | null, limit = 60): Set<string> {
  const ordered = [...points].sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId) || (b.score ?? -1) - (a.score ?? -1) || a.id.localeCompare(b.id));
  return new Set(ordered.slice(0, Math.max(0, limit)).map(point => point.id));
}
export function collisionSafeLabelIds(points: readonly HeatPoint[], zoom: number, selectedId: string | null, limit = 12): Set<string> {
  const candidates = priorityLabelIds(points, selectedId, points.length), byId = new Map(points.map(point => [point.id, point]));
  const world = 256 * 2 ** zoom, occupied: { x: number; y: number }[] = [], labels = new Set<string>();
  for (const id of candidates) {
    const point = byId.get(id)!;
    const sin = Math.sin(Math.max(-85, Math.min(85, point.lat)) * Math.PI / 180);
    const x = (point.lng + 180) / 360 * world, y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
    if (occupied.some(label => Math.abs(label.x - x) < 172 && Math.abs(label.y - y) < 36)) continue;
    labels.add(id); occupied.push({ x, y }); if (labels.size >= limit) break;
  }
  return labels;
}
/** Screen-space clustering for the compatible renderer; selected points stay individually reachable. */
export function clusterPoints(points: HeatPoint[], zoom: number, selectedId: string | null, cellSize = 64): PointCluster[] {
  if (points.length < 80 || zoom > 14) return points.map(point => ({ id: point.id, lat: point.lat, lng: point.lng, points: [point] }));
  const world = 256 * 2 ** zoom, buckets = new Map<string, HeatPoint[]>();
  for (const point of points) {
    const sin = Math.sin(Math.max(-85, Math.min(85, point.lat)) * Math.PI / 180);
    const x = ((point.lng + 180) / 360) * world, y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
    const key = point.id === selectedId ? `selected:${point.id}` : `${Math.floor(x / cellSize)}:${Math.floor(y / cellSize)}`;
    const bucket = buckets.get(key) ?? []; bucket.push(point); buckets.set(key, bucket);
  }
  return [...buckets.entries()].map(([key, group]) => ({ id: group.length === 1 ? group[0]!.id : `cluster:${key}`, lat: group.reduce((sum, p) => sum + p.lat, 0) / group.length, lng: group.reduce((sum, p) => sum + p.lng, 0) / group.length, points: group }));
}
