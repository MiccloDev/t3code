import * as THREE from "three";
import { expect, it } from "vite-plus/test";
import { clearSize, fitCamera, TABLE_FOV, TABLE_VIEW } from "./build3dTabletop";

it.each([
  { shape: "wide", view: { width: 1520, height: 1080, covered: 96 } },
  { shape: "side panel", view: { width: 540, height: 860, covered: 150 } },
  { shape: "short", view: { width: 900, height: 360, covered: 110 } },
  { shape: "topped", view: { width: 540, height: 620, covered: 120, coveredTop: 90 } },
])("fits a table into the clear part of a $shape view", ({ view }) => {
  for (const [width, depth] of [
    [400, 260],
    [120, 900],
  ] as const) {
    const points = [0, width].flatMap((x) =>
      [0, depth].flatMap((z) => [0, 40].map((y) => new THREE.Vector3(x - 700, y, z + 300))),
    );
    const camera = new THREE.PerspectiveCamera(TABLE_FOV, view.width / view.height, 1, 1e6);
    camera.lookAt(fitCamera(camera, TABLE_VIEW, points, view));
    camera.updateMatrixWorld();

    const seen = new THREE.Box2().setFromPoints(
      points.map((point) => {
        const { x, y } = point.clone().project(camera);
        return new THREE.Vector2(((x + 1) / 2) * view.width, ((1 - y) / 2) * view.height);
      }),
    );
    const clear = clearSize(view);
    const coveredTop = view.coveredTop ?? 0;
    const margin = coveredTop + (view.height - view.covered - coveredTop - clear.height) / 2;
    expect(seen.min.x).toBeGreaterThan((view.width - clear.width) / 2 - 0.5);
    expect(seen.max.x).toBeLessThan((view.width + clear.width) / 2 + 0.5);
    expect(seen.min.y).toBeGreaterThan(margin - 0.5);
    expect(seen.max.y).toBeLessThan(margin + clear.height + 0.5);

    const { x, y } = seen.getSize(new THREE.Vector2());
    expect(Math.max(x / clear.width, y / clear.height)).toBeCloseTo(1, 2);
  }
});
