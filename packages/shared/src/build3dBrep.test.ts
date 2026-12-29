import { describe, expect, it } from "vite-plus/test";
import { meshToBrep, offSurface } from "./build3dBrep.ts";
import { executeCadScriptWithManifold } from "./build3dManifold.ts";
import type { Point3 } from "./build3dMesh.ts";

/** The mesh that the engine makes of a `cad.*` drawing. */
async function drawMesh(drawing: string) {
  const meshes: Array<{ points: Point3[]; indices: Uint32Array }> = [];
  const { error } = await executeCadScriptWithManifold(
    `return { parts: [{ solid: ${drawing} }] };`,
    {
      onPart: (_, solid) => {
        if (solid.kind !== "mesh") return;
        const { positions, indices } = solid;
        const points = Array.from({ length: positions.length / 3 }, (_vertex, at): Point3 => [
          positions[at * 3]!,
          positions[at * 3 + 1]!,
          positions[at * 3 + 2]!,
        ]);
        meshes.push({ points, indices });
      },
    },
  );
  expect(error).toBeNull();
  return meshes[0]!;
}

const tally = (kinds: ReadonlyArray<string>) =>
  Object.fromEntries(kinds.map((kind) => [kind, kinds.filter((each) => each === kind).length]));

describe("meshToBrep", () => {
  it.each([
    {
      drawing: "cad.box([30, 30, 30]).cut(cad.box([20, 10, 10]))",
      faces: { plane: 12 },
      edges: { line: 24 },
      hollows: 1,
    },
    {
      drawing: "cad.cylinder(5, 20)",
      faces: { plane: 2, cylinder: 2 },
      edges: { circle: 4, line: 2 },
    },
    {
      drawing: "cad.torus(10, 2).rotate(20, 35, 50)",
      faces: { torus: 4 },
      edges: { circle: 8 },
    },
    {
      drawing: "cad.capsule(3, 10)",
      faces: { cylinder: 2, sphere: 8 },
      edges: { circle: 16, line: 2 },
    },
    {
      drawing: "cad.block([0, 20], [0, 10], [0, 5], { corner: 3, bevel: 1 })",
      faces: { plane: 6, cylinder: 12, torus: 8 },
      edges: { circle: 32, line: 24 },
    },
    {
      drawing: "cad.block([0, 20], [0, 10], [0, 5], { bevel: 1 })",
      faces: { plane: 6, cylinder: 12, sphere: 8 },
      edges: { circle: 24, line: 24 },
    },
    {
      drawing: "cad.block([0, 20], [0, 10], [0, 5], { corner: 5, bevel: 1 })",
      faces: { plane: 4, cylinder: 6, torus: 4 },
      edges: { circle: 16, line: 12 },
    },
    {
      drawing: "cad.rod(5, [0, 0, 0], [0, 0, 20]).cut(cad.rod(2, [-9, 0, 10], [9, 0, 10]))",
      faces: { plane: 2, cylinder: 4 },
      edges: { circle: 4, line: 6, spline: 8 },
    },
    {
      drawing:
        "cad.extrude([[0, 0], [20, 0], [25, 10], [10, 14], [10, 8], [0, 10]], [0, 8], { bevel: 1 })",
      faces: { plane: 14, cylinder: 21, torus: 10 },
      edges: { line: 49, circle: 40, ellipse: 6 },
    },
    {
      drawing:
        "cad.sphere(4.83).move(-4.63, -0.28, 5.66).add(cad.sphere(7.35).move(-10.74, 2.42, 9.74))",
      faces: { sphere: 17 },
      edges: { circle: 35 },
    },
  ])(
    "finds the true surfaces and edges of $drawing",
    async ({ drawing, faces, edges, hollows = 0 }) => {
      const { points, indices } = await drawMesh(drawing);
      const brep = meshToBrep(points, indices)!;

      expect(tally(brep.faces.map(({ surface }) => surface.kind))).toEqual(faces);
      expect(tally(brep.edges.map(({ curve }) => curve.kind))).toEqual(edges);
      expect(brep.solids.map(({ voids }) => voids.length)).toEqual([hollows]);

      const steps = brep.faces.flatMap(({ surface, loops }) =>
        loops.flat().map((step) => ({ ...step, surface })),
      );
      // Every edge joins two faces that go along it in opposite directions, and lies on both.
      expect(
        brep.edges.map((_, edge) =>
          steps.filter((step) => step.edge === edge).map(({ forward }) => forward),
        ),
      ).toEqual(
        brep.edges.map(() =>
          expect.toBeOneOf([
            [true, false],
            [false, true],
          ]),
        ),
      );
      const gaps = steps.flatMap(({ edge, surface }) => {
        const { start, end } = brep.edges[edge]!;
        return [start, end].map((corner) =>
          Math.abs(offSurface(surface, brep.points[corner]!).distance),
        );
      });
      expect(Math.max(...gaps)).toBeLessThan(1e-9);
    },
  );

  it("refuses a mesh with a gap", async () => {
    const { points, indices } = await drawMesh("cad.cylinder(5, 20)");
    expect(meshToBrep(points, indices.slice(3))).toBeNull();
  });
});
