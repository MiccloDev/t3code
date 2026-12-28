import * as THREE from "three";
import type { BuiltPartEntry } from "./build3dGeometry";

/** The least pointer travel, in pixels, that takes a part through its whole motion. */
const LEAST_TRAVEL = 40;

/**
 * Moves a part with the pointer that grabs it at `point`. The result takes how far the pointer has
 * travelled, in pixels, and gives how far along its motion the part then is.
 */
export function grabPart(grab: {
  readonly entry: Pick<BuiltPartEntry, "part" | "group" | "basePosition" | "parentId">;
  readonly point: THREE.Vector3;
  readonly value: number;
  readonly camera: THREE.PerspectiveCamera;
  readonly view: { readonly width: number; readonly height: number };
}): (x: number, y: number) => number {
  const { entry, point, value, camera, view } = grab;
  const { motion } = entry.part;
  if (!motion) return () => value;
  const limit = (next: number) =>
    motion.type === "spin" ? next : THREE.MathUtils.clamp(next, 0, 1);
  const toPixels = (at: THREE.Vector3) => {
    const { x, y } = at.clone().project(camera);
    return new THREE.Vector2((x * view.width) / 2, (-y * view.height) / 2);
  };

  // A part's motion is given in the frame of the part that carries it.
  const frame = entry.group.parent?.matrixWorld ?? new THREE.Matrix4();
  const axis = new THREE.Vector3(...motion.axis).transformDirection(frame);
  const start = toPixels(point);
  const sight = point.clone().sub(camera.position).normalize();
  const path = axis.clone();
  let range = motion.type === "slide" ? motion.distance : Math.PI * 2;

  if (motion.type !== "slide") {
    const pivot = entry.basePosition.clone();
    if (motion.type === "hinge") {
      range = THREE.MathUtils.degToRad(motion.maxDeg - motion.minDeg);
      const isLocal = motion.pivotSpace === "local" || entry.parentId !== undefined;
      if (!isLocal) pivot.set(0, 0, 0);
      pivot.add(new THREE.Vector3(...motion.pivot));
    }
    const lever = point.clone().sub(pivot.applyMatrix4(frame));
    if (Math.abs(axis.dot(sight)) > 0.5) {
      const center = toPixels(pivot.addScaledVector(axis, lever.dot(axis)));
      const angleAt = (x: number, y: number) =>
        Math.atan2(start.y + y - center.y, start.x + x - center.x);
      let last = angleAt(0, 0);
      let turned = 0;
      return (x, y) => {
        const angle = angleAt(x, y);
        turned += Math.atan2(Math.sin(angle - last), Math.cos(angle - last));
        last = angle;
        return limit(value + (Math.sign(axis.dot(sight)) * turned) / (range || 1));
      };
    }
    path.cross(lever);
  }

  const length = path.length();
  path.normalize();
  const step = toPixels(point.clone().add(path)).sub(start);
  const acrossTheView = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const pixelsPerMm = toPixels(point.clone().add(acrossTheView)).sub(start).length();
  // What moves straight at the eye hardly moves on screen: pulling down brings it nearer.
  if (step.length() < pixelsPerMm * 0.3) {
    step.set(0, pixelsPerMm * (path.dot(sight) > 0 ? -0.3 : 0.3));
  }
  const travel = Math.max(LEAST_TRAVEL, step.length() * length * Math.abs(range));
  step.normalize().multiplyScalar(Math.sign(range) / travel);
  return (x, y) => limit(value + x * step.x + y * step.y);
}
