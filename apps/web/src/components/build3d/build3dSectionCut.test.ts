import {
  BoxGeometry,
  ExtrudeGeometry,
  Mesh,
  MeshStandardMaterial,
  Path,
  Plane,
  Shape,
  Vector2,
  Vector3,
} from "three";
import { expect, it } from "vite-plus/test";
import type { Build3DPart } from "./build3dSchema";
import { cutParts } from "./build3dSectionCut";

function part(id: string, mesh: Mesh) {
  mesh.updateMatrixWorld();
  return { part: { id } as Build3DPart, mesh, baseMaterial: new MeshStandardMaterial() };
}

/** A 20 mm square tube with a 10 mm bore and a loose 4 mm rod in it, 30 mm long along z. */
function tubeWithRod() {
  const square = (half: number) =>
    [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
    ] as const;
  const outside = new Shape(square(10).map(([x, y]) => new Vector2(x, y)));
  outside.holes.push(new Path(square(5).map(([x, y]) => new Vector2(x, y))));
  const tube = new Mesh(new ExtrudeGeometry(outside, { depth: 30, bevelEnabled: false }));
  tube.position.set(100, 0, -15);
  const rod = new Mesh(new BoxGeometry(4, 4, 30));
  rod.position.set(100, 0, 0);
  return [part("tube", tube), part("rod", rod)];
}

it.each([
  ["across", new Vector3(0, 0, -1), 0, { tube: 300, rod: 16 }],
  ["along", new Vector3(-1, 0, 0), 100, { tube: 300, rod: 120 }],
  ["from below", new Vector3(0, 1, 0), 0, { tube: 300, rod: 120 }],
])("fills what a plane cuts %s, but not the holes in it", (_, normal, constant, areas) => {
  const { faces, partIds } = cutParts(tubeWithRod(), new Plane(normal, constant));

  const cut: Record<string, number> = {};
  const positions = faces.getAttribute("position");
  const corners = faces.getIndex()!.array;
  partIds.forEach((partId, triangle) => {
    const [a, b, c] = [0, 1, 2].map((corner) =>
      new Vector3().fromBufferAttribute(positions, corners[triangle * 3 + corner]!),
    ) as [Vector3, Vector3, Vector3];
    const doubleArea = b.sub(a).cross(c.sub(a));
    // The faces look out from what is left, where the cut-off piece was.
    cut[partId] = (cut[partId] ?? 0) - doubleArea.dot(normal) / 2;
  });
  expect(cut.tube).toBeCloseTo(areas.tube);
  expect(cut.rod).toBeCloseTo(areas.rod);
});
