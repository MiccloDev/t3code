import * as THREE from "three";
import { expect, it } from "vite-plus/test";
import { buildAssemblyScene } from "./build3dGeometry";
import { createTrayStage, layoutTrays, trayNameOf } from "./build3dTrays";
import { SAMPLE_CASSETTE_PLAYER_SPEC } from "./sampleCassettePlayer";

interface Area {
  readonly left: number;
  readonly back: number;
  readonly width: number;
  readonly depth: number;
}

const ROUNDING = 1e-6;

const overlap = (a: Area, b: Area) =>
  a.left + a.width > b.left + ROUNDING &&
  b.left + b.width > a.left + ROUNDING &&
  a.back + a.depth > b.back + ROUNDING &&
  b.back + b.depth > a.back + ROUNDING;

const holds = (outer: Area, inner: Area) =>
  inner.left > outer.left - ROUNDING &&
  inner.back > outer.back - ROUNDING &&
  inner.left + inner.width < outer.left + outer.width + ROUNDING &&
  inner.back + inner.depth < outer.back + outer.depth + ROUNDING;

/** Parts from 2 to 120 mm, the same ones on every run. */
const parts = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({
    width: 2 + (((index + from) * 47) % 118),
    depth: 2 + (((index + from) * 71) % 59),
  }));

it.each([
  { model: "one small part", trays: [[{ width: 3, depth: 3 }]] },
  { model: "rods", trays: [parts(2), [{ width: 400, depth: 4 }], [{ width: 4, depth: 400 }]] },
  { model: "a crowded tray", trays: [parts(70), parts(1)] },
  { model: "seven trays", trays: [1, 2, 3, 5, 8, 13, 21].map((count) => parts(count, count)) },
])("keeps the parts and trays of $model apart in every view", ({ trays }) => {
  for (const aspect of [0.4, 1, 2.2]) {
    const placed = layoutTrays(trays, aspect);
    expect(placed).toHaveLength(trays.length);
    placed.forEach((tray, index) => {
      const laid = tray.spots.map(({ x, z }, spot) => {
        const { width, depth } = trays[index]![spot]!;
        return { left: x - width / 2, back: z - depth / 2, width, depth };
      });
      expect(laid).toHaveLength(trays[index]!.length);
      expect(laid.filter((part) => !holds(tray, part))).toEqual([]);
      expect(
        laid.filter((part, at) => laid.some((other, i) => i > at && overlap(part, other))),
      ).toEqual([]);
      expect(placed.filter((other, i) => i > index && overlap(tray, other))).toEqual([]);
    });
  }
});

it("lays every part flat on its own tray, again when the view changes shape", () => {
  const spec = SAMPLE_CASSETTE_PLAYER_SPEC;
  const { root, entries } = buildAssemblyScene(spec);
  // Its cutouts left nothing of the first part.
  const [empty, ...solid] = entries;
  empty!.mesh.geometry = new THREE.BufferGeometry().setFromPoints([]);
  const shade = {
    mesh: new THREE.Mesh(),
    bake: (area: Area) => expect(Object.values(area).every(Number.isFinite)).toBe(true),
    dispose: () => {},
  };
  const stage = createTrayStage(root, entries, spec, shade);
  const parted = new Set(entries.map(({ group }) => group));
  const slabs = root.children.find((child) => !parted.has(child as THREE.Group))!;

  for (const view of [
    { width: 1500, height: 900, covered: 90 },
    { width: 420, height: 900, covered: 140 },
    { width: 1500, height: 900, covered: 90 },
  ]) {
    const corners = stage.arrange(view).flatMap((point) => point.toArray());
    expect(corners.filter((value) => !Number.isFinite(value))).toEqual([]);
    root.updateMatrixWorld(true);
    const trays = slabs.children.map((slab) => new THREE.Box3().setFromObject(slab));
    for (const { part, mesh } of solid) {
      const label = stage.labels.get(trayNameOf(part, spec))!;
      const tray = trays.find(
        ({ min, max }) =>
          Math.abs((min.x + max.x) / 2 - label.x) < 0.01 && Math.abs(max.z - label.z) < 0.01,
      )!;
      const { min, max } = new THREE.Box3().setFromObject(mesh, true);
      expect.soft(min.y, `${part.name} rests on the tray`).toBeCloseTo(0, 3);
      const area = { left: min.x, back: min.z, width: max.x - min.x, depth: max.z - min.z };
      const on = {
        left: tray.min.x,
        back: tray.min.z,
        width: tray.max.x - tray.min.x,
        depth: tray.max.z - tray.min.z,
      };
      expect.soft(holds(on, area), `${part.name} is within its tray`).toBe(true);
    }
  }

  const nothing = createTrayStage(new THREE.Group(), [empty!], spec, shade);
  expect(nothing.arrange({ width: 1500, height: 900, covered: 90 })).toEqual([]);
});
