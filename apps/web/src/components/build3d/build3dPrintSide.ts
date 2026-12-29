import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import * as THREE from "three";
import type { Build3DPart } from "./build3dSchema";

const DOWN = new THREE.Vector3(0, -1, 0);
const BACK = new THREE.Vector3(0, 0, -1);
const LEFT = new THREE.Vector3(-1, 0, 0);
/** The sides of the box around a part. Of two that are as good, the first one is used. */
const SIDES = [DOWN, BACK, LEFT].flatMap((side) => [side, side.clone().negate()]);

/** For each triangle its normal, as long as its area, then that area, then its middle. */
function measureTriangles({ positions, indices }: CompiledManifoldMesh): Float64Array {
  const triangles = new Float64Array((indices.length / 3) * 7);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const normal = new THREE.Vector3();
  for (let first = 0; first < indices.length; first += 3) {
    a.fromArray(positions, indices[first]! * 3);
    b.fromArray(positions, indices[first + 1]! * 3).sub(a);
    c.fromArray(positions, indices[first + 2]! * 3).sub(a);
    normal.crossVectors(b, c).divideScalar(2);
    const at = (first / 3) * 7;
    normal.toArray(triangles, at);
    triangles[at + 3] = normal.length();
    b.add(c)
      .divideScalar(3)
      .add(a)
      .toArray(triangles, at + 4);
  }
  return triangles;
}

/** The directions of the largest flat faces, for parts that were drawn at an angle. */
function flatFaces(triangles: Float64Array): ReadonlyArray<THREE.Vector3> {
  const faces = new Map<number, THREE.Vector3>();
  const normal = new THREE.Vector3();
  let surface = 0;
  for (let at = 0; at < triangles.length; at += 7) {
    const area = triangles[at + 3]!;
    if (area === 0) continue;
    surface += area;
    normal.fromArray(triangles, at);
    const step = 100 / area;
    const direction =
      Math.round(normal.x * step) * 1e6 +
      Math.round(normal.y * step) * 1e3 +
      Math.round(normal.z * step);
    const face = faces.get(direction);
    if (face) face.add(normal);
    else faces.set(direction, normal.clone());
  }
  return Array.from(faces.values())
    .filter((face) => face.length() > surface * 0.01)
    .toSorted((one, other) => other.lengthSq() - one.lengthSq())
    .slice(0, 4)
    .map((face) => face.normalize());
}

/**
 * The plastic in mm³ that goes to waste when a part prints with its `down` side on the bed: thin
 * filling under overhangs, their rough undersides, and the whole part where it is likely to tip.
 */
function wasteOnSide(
  { positions, volumeMm3 }: CompiledManifoldMesh,
  triangles: Float64Array,
  down: THREE.Vector3,
): number {
  const { x, y, z } = down;
  let bed = -Infinity;
  let top = Infinity;
  for (let at = 0; at < positions.length; at += 3) {
    const along = positions[at]! * x + positions[at + 1]! * y + positions[at + 2]! * z;
    if (along > bed) bed = along;
    if (along < top) top = along;
  }
  let onBed = 0;
  let waste = 0;
  for (let at = 0; at < triangles.length; at += 7) {
    const area = triangles[at]! * x + triangles[at + 1]! * y + triangles[at + 2]! * z;
    // Slopes of up to 45 degrees print without support.
    if (area <= triangles[at + 3]! * 0.72) continue;
    const height = bed - (triangles[at + 4]! * x + triangles[at + 5]! * y + triangles[at + 6]! * z);
    // Rounded undersides have hardly any flat area, so what is close to the bed counts in part.
    const touching = Math.max(0, 1 - height);
    onBed += area * touching;
    waste += area * (height * 0.15 + (1 - touching) * 0.4);
  }
  return waste + volumeMm3 * Math.min(1, (bed - top) ** 2 / (50 * onBed + 1e-6));
}

const sidesByMesh = new WeakMap<CompiledManifoldMesh, THREE.Vector3>();

function bestSide(mesh: CompiledManifoldMesh): THREE.Vector3 {
  const known = sidesByMesh.get(mesh);
  if (known) return known;
  const triangles = measureTriangles(mesh);
  const faces = flatFaces(triangles);
  let best = DOWN;
  let least = Infinity;
  for (const side of [...SIDES, ...faces, ...faces.map((face) => face.clone().negate())]) {
    const waste = wasteOnSide(mesh, triangles, side);
    if (waste >= least * 0.97) continue;
    best = side;
    least = waste;
  }
  sidesByMesh.set(mesh, best);
  return best;
}

/** The side of a part that is thin enough to lie on, going by its size alone. */
function thinSide([width, height, depth]: Build3DPart["size"]): THREE.Vector3 {
  if (depth <= height && depth <= width && height > depth * 1.15) return BACK;
  if (width < height && width < depth && height > width * 1.15) return LEFT;
  return DOWN;
}

/** The turn that lays a part down the way it prints best. */
export function layDown(
  part: Build3DPart,
  mesh: CompiledManifoldMesh | undefined,
  autoOrient = true,
): THREE.Quaternion {
  const side = autoOrient && mesh && mesh.indices.length > 0 ? bestSide(mesh) : thinSide(part.size);
  return new THREE.Quaternion().setFromUnitVectors(side, DOWN);
}

/** The box around a part once it is turned, in millimeters from the part's origin. */
export function turnedBounds(
  part: Build3DPart,
  mesh: CompiledManifoldMesh | undefined,
  turn: THREE.Quaternion,
): THREE.Box3 {
  if (!mesh) {
    const size = new THREE.Vector3(...part.size);
    const drawn = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), size);
    return drawn.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(turn));
  }
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let at = 0; at < mesh.positions.length; at += 3) {
    bounds.expandByPoint(point.fromArray(mesh.positions, at).applyQuaternion(turn));
  }
  return bounds;
}
