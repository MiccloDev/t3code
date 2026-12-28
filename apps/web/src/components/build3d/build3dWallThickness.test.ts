import { ExtrudeGeometry, Path, Shape, Vector2 } from "three";
import { expect, it } from "vite-plus/test";
import { applyWallThicknessHeatmap } from "./build3dWallThickness";

const rectangle = (width: number, height: number) => [
  new Vector2(-width / 2, -height / 2),
  new Vector2(width / 2, -height / 2),
  new Vector2(width / 2, height / 2),
  new Vector2(-width / 2, height / 2),
];

function squareTube(wallMm: number) {
  const shape = new Shape(rectangle(60, 40));
  shape.holes.push(new Path(rectangle(60 - wallMm * 2, 40 - wallMm * 2)));
  return new ExtrudeGeometry(shape, { depth: 30, bevelEnabled: false });
}

it("measures through a wall, though every corner of it touches the next wall", () => {
  expect(applyWallThicknessHeatmap(squareTube(2))).toEqual({
    minThicknessMm: 2,
    medianThicknessMm: 2,
    thinAreaPercent: 0,
    passed: true,
  });
  expect(applyWallThicknessHeatmap(squareTube(0.8))).toMatchObject({
    minThicknessMm: 0.8,
    thinAreaPercent: 97.4,
    passed: false,
  });
});
