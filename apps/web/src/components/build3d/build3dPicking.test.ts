import { parseBuild3DSpec } from "@t3tools/shared/build3d";
import * as THREE from "three";
import { describe, expect, it } from "vite-plus/test";
import { buildAssemblyScene } from "./build3dGeometry";
import { findLabelSpots, labelFrameOf } from "./build3dPicking";

function build(parts: ReadonlyArray<object>) {
  const spec = parseBuild3DSpec(JSON.stringify({ title: "Lock", parts }))!;
  const { root, entries } = buildAssemblyScene(spec);
  root.updateMatrixWorld(true);
  /** Where each label points, for someone who looks from this side. */
  const labelsFrom = (position: [number, number, number], showAll = false) => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(...position);
    return Object.fromEntries(
      [...findLabelSpots(spec, entries, camera, showAll)].map(([id, spot]) => {
        const entry = entries.find(({ part }) => part.id === id)!;
        return [id, spot.clone().applyMatrix4(labelFrameOf(entry))] as const;
      }),
    );
  };
  return { root, entries, labelsFrom };
}

const box = (id: string, size: number[], position: number[], rest: object = {}) => ({
  id,
  shape: "box",
  size,
  position,
  ...rest,
});
const works = { triggers: [{ targetPartId: "door", mode: "toggle" }] };

describe("picking the parts of a model", () => {
  it("meets a part where trying each of its triangles does", () => {
    const { entries } = build([
      { id: "ball", shape: "sphere", size: [40, 40, 40], position: [5, 30, 0] },
    ]);
    const { mesh } = entries[0]!;
    const plain = new THREE.Mesh(mesh.geometry, mesh.material);
    plain.matrixWorld.copy(mesh.matrixWorld);
    const hitsFrom = (object: THREE.Mesh) =>
      [0, 12, 19, 40].map((y) => {
        const from = new THREE.Vector3(3.1, 30 + y, 200);
        const raycaster = new THREE.Raycaster(from, new THREE.Vector3(0, 0, -1));
        return raycaster
          .intersectObject(object)
          .map(({ distance, faceIndex, face }) => [distance.toFixed(3), faceIndex, face?.a]);
      });
    expect(hitsFrom(mesh)).toEqual(hitsFrom(plain));
    expect(hitsFrom(mesh).map((hits) => hits.length > 0)).toEqual([true, true, true, false]);
  });

  it("labels the controls on the side that someone looks at", () => {
    const { labelsFrom } = build([
      box("door", [100, 100, 40], [0, 50, 0]),
      box("ok", [10, 10, 4], [0, 60, 21], { motion: { type: "press", axis: "-z", ...works } }),
      box("legend", [12, 12, 1], [0, 60, 24], { parentId: "ok" }),
      box("cover", [40, 40, 1], [0, 60, 30], { material: "glass" }),
      box("digit", [10, 10, 4], [0, 45, 21], { motion: { type: "press", axis: "-z" } }),
      box("reader", [10, 10, 4], [0, 30, 21], { motion: { type: "press", axis: "-z", ...works } }),
      box("inner", [10, 10, 4], [0, 40, -21], { motion: { type: "press", axis: "z", ...works } }),
      box("thumb", [20, 20, 9], [0, 70, -24], { motion: { type: "dial", axis: "-z" } }),
    ]);
    const front = labelsFrom([60, 90, 300]);
    expect(Object.keys(front)).toEqual(["ok", "reader"]);
    expect(Math.min(front.ok!.z, front.reader!.z)).toBeGreaterThan(20);
    expect(Object.keys(labelsFrom([60, 90, 300], true))).toEqual(["ok", "digit", "reader"]);
    const back = labelsFrom([60, 90, -300]);
    expect(Object.keys(back).toSorted()).toEqual(["inner", "thumb"]);
    expect(Math.max(back.inner!.z, back.thumb!.z)).toBeLessThan(-20);
  });

  it("keeps the label of a wheel in place while the wheel turns", () => {
    const { root, entries, labelsFrom } = build([
      box("wheel", [40, 40, 6], [0, 30, 0], { motion: { type: "spin", axis: "z" } }),
    ]);
    const before = labelsFrom([0, 30, 200]).wheel!;
    entries[0]!.group.rotation.z = 2;
    root.updateMatrixWorld(true);
    expect(labelsFrom([0, 30, 200]).wheel!.distanceTo(before)).toBeLessThan(0.001);
  });
});
