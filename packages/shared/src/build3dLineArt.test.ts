import { expect, it } from "vite-plus/test";
import { drawSolids, PATH_STEPS_PER_UNIT, prepareSolid } from "./build3dLineArt.ts";

const FRONT = {
  right: [1, 0, 0],
  up: [0, 1, 0],
  toward: [0, 0, 1],
  center: [0, 0, 0],
  unitsPerMm: 1,
} as const;

/** An upright prism whose first corner is `turn` degrees round from the right. */
function prism(shape: {
  sides: number;
  radius: number;
  height: number;
  z?: number;
  turn?: number;
}) {
  const { sides, radius, height, z = 0, turn = 0 } = shape;
  const ring = (y: number) =>
    Array.from({ length: sides }, (_, side) => {
      const angle = ((turn + (side * 360) / sides) * Math.PI) / 180;
      return [radius * Math.cos(angle), y, z - radius * Math.sin(angle)];
    });
  const triangles = Array.from({ length: sides }, (_, side) => {
    const next = (side + 1) % sides;
    const walls = [side, next, side + sides, next, next + sides, side + sides];
    const ends = [0, next, side, sides, sides + side, sides + next];
    return side > 0 && next > 0 ? [...walls, ...ends] : walls;
  });
  return prepareSolid(
    [...ring(-height / 2), ...ring(height / 2)].flat(),
    Uint32Array.from(triangles.flat()),
    false,
  );
}

/** The corners of each line, in units of the drawing. */
function linesIn(path: string): Array<ReadonlyArray<{ readonly x: number; readonly y: number }>> {
  return path
    .split("M")
    .slice(1)
    .map((line) => {
      let x = 0;
      let y = 0;
      return line.split("l").map((step) => {
        const [dx, dy] = step.split(" ").map(Number);
        x += dx!;
        y += dy!;
        return { x: x / PATH_STEPS_PER_UNIT, y: y / PATH_STEPS_PER_UNIT };
      });
    });
}

it("stops a line where something nearer covers it", () => {
  const wall = prism({ sides: 4, radius: 30, height: 40, z: 50, turn: 45 });
  const post = prism({ sides: 4, radius: 10, height: 60, turn: 45 });
  const heightsOnPost = (path: string) =>
    linesIn(path)
      .flat()
      .filter(({ x }) => Math.abs(x) < 8)
      .map(({ y }) => Math.abs(y));

  const { outlines, details, hidden } = drawSolids([wall, post], FRONT);
  expect(Math.min(...heightsOnPost(outlines + details))).toBeCloseTo(20, 0);
  expect(Math.max(...heightsOnPost(outlines + details))).toBe(30);
  expect(hidden).toBe("");

  const shown = drawSolids([wall, post], { ...FRONT, showHidden: true });
  expect(heightsOnPost(shown.hidden)).toContainEqual(expect.closeTo(20, 0));
});

it("closes the outline of a cut that goes through corners of the mesh", () => {
  // Two of the eight corners are on the cutting plane, z = 0.
  const { cuts, hatching } = drawSolids([prism({ sides: 8, radius: 10, height: 24 })], {
    ...FRONT,
    cutAway: true,
  });

  const [outline, ...others] = linesIn(cuts);
  expect(others).toEqual([]);
  expect(outline!.at(-1)).toEqual(outline![0]);
  for (const corners of [outline!, linesIn(hatching).flat()]) {
    expect(Math.min(...corners.map(({ x }) => x))).toBeCloseTo(-10, 0);
    expect(Math.max(...corners.map(({ x }) => x))).toBeCloseTo(10, 0);
    expect(Math.min(...corners.map(({ y }) => y))).toBeCloseTo(-12, 0);
    expect(Math.max(...corners.map(({ y }) => y))).toBeCloseTo(12, 0);
  }
});
