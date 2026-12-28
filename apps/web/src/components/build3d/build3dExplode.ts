import * as THREE from "three";
import type { BuiltPartEntry } from "./build3dGeometry";

/** The way a part leaves the model, in the frame of the part that carries it. */
export interface PartExit {
  /** Where the part stands in the model, which gives the trace lines their start. */
  readonly home: THREE.Vector3;
  /** From its place in the model to its place in the exploded view. */
  readonly offset: THREE.Vector3;
  readonly direction: THREE.Vector3;
}

const SPREAD = 0.85;
const MOST_STRETCH = 3;

/**
 * Spreads the parts of a model as it now stands, whichever parts carry them. They rise from the
 * floor and part most along the directions in which the model is thin, as layers of a device do.
 */
export function explodeParts(
  entries: ReadonlyArray<Pick<BuiltPartEntry, "part" | "group" | "mesh">>,
): ReadonlyMap<string, PartExit> {
  const whole = new THREE.Box3();
  const centers = entries.map(({ mesh }) => {
    const box = new THREE.Box3().setFromObject(mesh);
    whole.union(box);
    return box.getCenter(new THREE.Vector3());
  });
  if (whole.isEmpty()) return new Map();
  const base = whole.getCenter(new THREE.Vector3()).setY(whole.min.y);
  const size = whole.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z);
  const stretch = new THREE.Vector3(
    ...size.toArray().map((side) => SPREAD * Math.min(MOST_STRETCH, longest / Math.max(side, 1))),
  );
  const travels = new Map<THREE.Object3D | null, THREE.Vector3>(
    entries.map(({ group }, index) => [group, centers[index]!.sub(base).multiply(stretch)]),
  );
  return new Map(
    entries.map(({ part, group }) => {
      const carrier = group.parent;
      const toCarrier = (carrier ?? group).getWorldQuaternion(new THREE.Quaternion()).invert();
      const travel = travels.get(group)!;
      const offset = travel.clone().sub(travels.get(carrier) ?? new THREE.Vector3());
      const exit: PartExit = {
        home: group.getWorldPosition(new THREE.Vector3()),
        offset: offset.applyQuaternion(toCarrier),
        direction: travel.clone().normalize().applyQuaternion(toCarrier),
      };
      return [part.id, exit];
    }),
  );
}
