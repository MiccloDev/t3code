import * as THREE from "three";
import { acceleratedRaycast, CENTER, MeshBVH } from "three-mesh-bvh";
import type { BuiltPartEntry } from "./build3dGeometry";
import { controlsByKind } from "./build3dMotion";
import type { Build3DPart, Build3DSpec } from "./build3dSchema";

const MOST_LABELS = 4;

/** Copies of a geometry share its `userData`, so each shape needs one search tree. */
const trees = new WeakMap<object, MeshBVH>();

/** Stands in for `Mesh.raycast`, which tries every triangle: longer than a frame for a whole build. */
export function raycastPart(
  this: THREE.Mesh,
  raycaster: THREE.Raycaster,
  hits: THREE.Intersection[],
): void {
  const { geometry } = this;
  let tree = trees.get(geometry.userData);
  if (!tree) {
    tree = new MeshBVH(geometry, { strategy: CENTER, indirect: true });
    trees.set(geometry.userData, tree);
  }
  geometry.boundsTree = tree;
  acceleratedRaycast.call(this, raycaster, hits);
}

/** What moves when someone takes hold of a part: the part itself, or what carries it. */
export function movableEntryOf(
  entries: ReadonlyArray<BuiltPartEntry>,
  object: THREE.Object3D | null | undefined,
): BuiltPartEntry | null {
  for (let at = object; at; at = at.parent) {
    const entry = entries.find(({ group }) => group === at);
    if (entry?.part.motion) return entry;
  }
  return null;
}

/** Where a label's spot is in the world. The label of a wheel stays put while the wheel turns. */
export function labelFrameOf(entry: BuiltPartEntry): THREE.Matrix4 {
  const { part, group, basePosition, baseRotation } = entry;
  if (part.motion?.type !== "spin" || !group.parent) return group.matrixWorld;
  return new THREE.Matrix4()
    .makeRotationFromEuler(baseRotation)
    .setPosition(basePosition)
    .premultiply(group.parent.matrixWorld);
}

const isClear = ({ material, opacity = 1, display }: Build3DPart) =>
  !display && (material === "glass" || opacity < 1);

/** A spot on a part, in its own frame, that is in plain sight from the camera. */
function visibleSpotOf(
  entry: BuiltPartEntry,
  entries: ReadonlyArray<BuiltPartEntry>,
  camera: THREE.Camera,
): THREE.Vector3 | null {
  const { geometry } = entry.mesh;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const middle = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const corners = geometry.getAttribute("position");
  const cornerAt = (share: number) =>
    new THREE.Vector3().fromBufferAttribute(corners, Math.floor(corners.count * share));
  // Just inside the edge, where a ray does not slip past.
  const inner = [0.25, 0.75].map((share) => cornerAt(share).lerp(middle, 0.1));
  const inTheWay = entries
    .filter((other) => other.mesh.visible && (other === entry || !isClear(other.part)))
    .map(({ mesh }) => mesh);
  const frame = labelFrameOf(entry);
  const raycaster = new THREE.Raycaster();
  for (const spot of [entry.calloutLocalAnchor, middle, ...inner]) {
    const towards = spot.clone().applyMatrix4(frame).sub(camera.position);
    raycaster.set(camera.position, towards.normalize());
    const hit = raycaster.intersectObjects(inTheWay, false)[0];
    if (hit && movableEntryOf(entries, hit.object) === entry) {
      return hit.point.applyMatrix4(frame.clone().invert());
    }
  }
  return null;
}

/**
 * Where labels point: at one control in sight for each kind of motion, then at others that make
 * something happen. With `showAll`, at everything in sight that moves.
 */
export function findLabelSpots(
  spec: Build3DSpec,
  entries: ReadonlyArray<BuiltPartEntry>,
  camera: THREE.Camera,
  showAll = false,
): ReadonlyMap<string, THREE.Vector3> {
  const spots = new Map<string, THREE.Vector3>();
  const tried = new Set<string>();
  const label = ({ id }: Build3DPart) => {
    if (tried.has(id)) return false;
    tried.add(id);
    const entry = entries.find(({ part }) => part.id === id);
    const spot = entry && visibleSpotOf(entry, entries, camera);
    if (spot) spots.set(id, spot);
    return spots.has(id);
  };
  if (showAll) {
    for (const part of spec.parts) if (part.motion) label(part);
    return spots;
  }
  const kinds = controlsByKind(spec);
  for (const controls of kinds) controls.some(label);
  for (const control of kinds.flat()) {
    if (spots.size < MOST_LABELS && control.motion?.triggers?.length) label(control);
  }
  return spots;
}
