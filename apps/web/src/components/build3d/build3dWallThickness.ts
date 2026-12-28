import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

const PRINTABLE_WALL_MM = 1.2;
const SURFACE_GAP_MM = 0.01;

const TOO_THIN = new THREE.Color("#ef4444");
const BARELY_ENOUGH = new THREE.Color("#f59e0b");
const GOOD = new THREE.Color("#06b6d4");
const SOLID = new THREE.Color("#475569");

export interface WallThicknessSummary {
  readonly minThicknessMm: number;
  readonly medianThicknessMm: number;
  readonly thinAreaPercent: number;
  readonly passed: boolean;
}

interface WallThickness {
  readonly colors: Float32Array;
  readonly summary: WallThicknessSummary;
}

/** Copies of a geometry share its `userData`, so a part is measured once however often it is rebuilt. */
const measured = new WeakMap<object, WallThickness>();

function colorFor(thickness: number): THREE.Color {
  if (thickness < PRINTABLE_WALL_MM) return TOO_THIN;
  if (thickness < PRINTABLE_WALL_MM + 0.6) return BARELY_ENOUGH;
  return thickness < 2.6 ? GOOD : SOLID;
}

/** Looks from the middle of every triangle straight into the part for the wall's other side. */
function measureWalls(positions: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const bvh = new MeshBVH(new THREE.BufferGeometry().setAttribute("position", positions));
  const colors = new Float32Array(positions.count * 3);
  const walls: { readonly thickness: number; readonly area: number }[] = [];
  const triangle = new THREE.Triangle();
  const inward = new THREE.Ray();
  for (let first = 0; first < positions.count; first += 3) {
    triangle.setFromAttributeAndIndices(positions, first, first + 1, first + 2);
    triangle.getMidpoint(inward.origin);
    triangle.getNormal(inward.direction).negate();
    const hit = bvh.raycastFirst(inward, THREE.BackSide, SURFACE_GAP_MM);
    if (hit) walls.push({ thickness: hit.distance, area: triangle.getArea() });
    const color = colorFor(hit?.distance ?? Infinity);
    for (let vertex = first; vertex < first + 3; vertex += 1) color.toArray(colors, vertex * 3);
  }
  return { colors, walls };
}

function summarize(walls: ReturnType<typeof measureWalls>["walls"]): WallThicknessSummary {
  const byThickness = walls.toSorted((a, b) => a.thickness - b.thickness);
  const total = walls.reduce((sum, { area }) => sum + area, 0);
  let covered = 0;
  let thin = 0;
  let min: number | null = null;
  let median: number | null = null;
  for (const { thickness, area } of byThickness) {
    covered += area;
    if (thickness < PRINTABLE_WALL_MM) thin = covered;
    if (covered >= total * 0.01) min ??= thickness;
    if (covered >= total * 0.5) median ??= thickness;
  }
  const thinAreaPercent = total > 0 ? Number(((thin / total) * 100).toFixed(1)) : 0;
  const minThicknessMm = Number((min ?? 0).toFixed(2));
  return {
    minThicknessMm,
    medianThicknessMm: Number((median ?? 0).toFixed(2)),
    thinAreaPercent,
    passed: thinAreaPercent < 5 && minThicknessMm >= PRINTABLE_WALL_MM * 0.75,
  };
}

/** Colours each triangle of a part by the thickness of the wall behind it. */
export function applyWallThicknessHeatmap(geometry: THREE.BufferGeometry): WallThicknessSummary {
  let result = measured.get(geometry.userData);
  if (!result) {
    const { colors, walls } = measureWalls(geometry.getAttribute("position"));
    result = { colors, summary: summarize(walls) };
    measured.set(geometry.userData, result);
  }
  if (geometry.getAttribute("color")?.array !== result.colors) {
    geometry.setAttribute("color", new THREE.BufferAttribute(result.colors, 3));
  }
  return result.summary;
}
