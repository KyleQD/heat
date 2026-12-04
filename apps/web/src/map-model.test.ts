import { describe, expect, it } from "vitest";
import { clusterPoints, collisionSafeLabelIds, heatWeight, priorityLabelIds } from "./map-model";
import { denseEventFixture } from "./dense-fixtures";

describe("heat semantics and dense preparation", () => {
  it("never paints active heat for null or measured zero", () => {
    expect([null, 0, 25, 50, 100].map(score => heatWeight({ score }))).toEqual([0, 0, .25, .5, 1]);
  });
  it("prevents nearby fallback labels overlapping while preserving the selected label", () => {
    const points = denseEventFixture(100).slice(0, 5).map((point, index) => ({ ...point, lat: 36.15 + index * .00001, lng: -115.15 + index * .00001 }));
    expect([...collisionSafeLabelIds(points, 12, points[4]!.id)]).toEqual([points[4]!.id]);
  });
  for (const count of [100, 500, 2000] as const) {
    it(`${count} events remain represented, bounded and selectable through clustering`, () => {
      const points = denseEventFixture(count), selected = points[count - 1]!.id;
      const clusters = clusterPoints(points, 11, selected);
      const all = clusters.flatMap(cluster => cluster.points.map(point => point.id));
      expect(new Set(all).size).toBe(count); expect(all).toHaveLength(count);
      expect(clusters.length).toBeLessThanOrEqual(100);
      expect(clusters.find(cluster => cluster.id === selected)?.points).toHaveLength(1);
      expect(priorityLabelIds(points, selected, 60).size).toBe(60);
      const compatibleLabels = priorityLabelIds(clusters.flatMap(cluster => cluster.points.length === 1 ? cluster.points : []), selected, 12);
      expect(compatibleLabels.size).toBeLessThanOrEqual(12); expect(compatibleLabels.has(selected)).toBe(true);
      expect(clusterPoints(points, 15, selected)).toHaveLength(count);
    });
    it(`${count} event JS preparation stays within the recorded 75ms CPU budget`, () => {
      const points = denseEventFixture(count), timings: number[] = [];
      for (let i = 0; i < 35; i++) {
        const start = performance.now(); clusterPoints(points, 11, points[0]!.id); priorityLabelIds(points, points[0]!.id, 60); points.map(heatWeight);
        if (i >= 5) timings.push(performance.now() - start);
      }
      timings.sort((a,b) => a-b); const p95 = timings[Math.floor(timings.length * .95)]!;
      console.info(`HEAT CPU preparation only: ${count} points; 30 warmed samples; p95 ${p95.toFixed(3)}ms; budget75ms. Browser frame/device timing is a separate release measurement.`);
      expect(p95).toBeLessThan(75);
    });
  }
});
