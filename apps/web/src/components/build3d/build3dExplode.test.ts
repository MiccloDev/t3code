import { parseBuild3DSpec } from "@t3tools/shared/build3d";
import * as THREE from "three";
import { expect, it } from "vite-plus/test";
import { explodeParts } from "./build3dExplode";
import { buildAssemblyScene } from "./build3dGeometry";

const box = (id: string, position: ReadonlyArray<number>, more: object = {}) => ({
  id,
  name: id,
  shape: "box",
  size: [10, 10, 10],
  position,
  ...more,
});

it("spreads parts that carry each other as if each stood alone", () => {
  const alone = [box("shell", [0, 5, 0]), box("lid", [0, 65, 0]), box("knob", [30, 65, 20])];
  // The same places, with the lid turned and the knob given in the lid's frame.
  const carried = [
    alone[0]!,
    box("lid", [0, 60, 0], { parentId: "shell", rotation: [0, 90, 0] }),
    box("knob", [-20, 0, 30], { parentId: "lid" }),
  ];
  const [left, right] = [alone, carried].map((parts) => {
    const spec = parseBuild3DSpec(JSON.stringify({ title: "Model", parts }))!;
    const { root, entries } = buildAssemblyScene(spec);
    const exits = explodeParts(entries);
    const before = entries.map(({ group }) => group.getWorldPosition(new THREE.Vector3()));
    for (const { part, group } of entries) group.position.add(exits.get(part.id)!.offset);
    root.updateMatrixWorld(true);
    return entries.map(({ group }, index) => {
      const moved = group.getWorldPosition(new THREE.Vector3());
      return [before[index]!.toArray(), moved.toArray()].map((at) => at.map(Math.round));
    });
  });
  expect(right).toEqual(left);
  const [shell, lid, knob] = left!;
  // Nothing sinks into the floor, and the model opens up most the way it is thinnest.
  expect(shell![1]![1]).toBeGreaterThan(5);
  const growth = (axis: number) =>
    (knob![1]![axis]! - lid![1]![axis]!) / (knob![0]![axis]! - lid![0]![axis]!);
  expect(growth(2)).toBeGreaterThan(growth(0));
  expect(growth(0)).toBeGreaterThan(2);
});
