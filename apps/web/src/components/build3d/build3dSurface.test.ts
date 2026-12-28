import { CylinderGeometry } from "three";
import { expect, it } from "vite-plus/test";
import { creaseSurface } from "./build3dSurface";

it("shades a cylinder round and outlines only its rims, though its seams repeat vertices", () => {
  const segments = 24;
  const { positions, normals, edges } = creaseSurface(
    new CylinderGeometry(10, 10, 30, segments).toNonIndexed().getAttribute("position").array,
    null,
  );

  const rims = Array.from({ length: edges.length / 6 }, (_, line) => [
    edges[line * 6 + 1],
    edges[line * 6 + 4],
  ]);
  expect(rims.filter(([from, to]) => from === 15 && to === 15)).toHaveLength(segments);
  expect(rims.filter(([from, to]) => from === -15 && to === -15)).toHaveLength(segments);
  expect(rims).toHaveLength(segments * 2);

  for (let at = 0; at < positions.length; at += 3) {
    const [x, y, z] = normals.slice(at, at + 3) as unknown as [number, number, number];
    const radius = Math.hypot(positions[at]!, positions[at + 2]!);
    const outward = radius < 1 ? 0 : (x * positions[at]! + z * positions[at + 2]!) / radius;
    expect(Math.max(Math.abs(y), outward)).toBeCloseTo(1, 2);
  }
});
