import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import {
  expandPatternInstances,
  inferPartFabrication,
  resolveSpecWorldTransforms,
  type Build3DPart,
  type Build3DPartFabrication,
  type Build3DSpec,
} from "./build3dSchema";

export interface PartMetric {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  readonly fabrication: Build3DPartFabrication;
  readonly shape: string;
  readonly color: string;
  readonly size: readonly [number, number, number];
  readonly volumeCm3: number;
}

export interface SpecMetrics {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
  readonly totalVolumeCm3: number;
  readonly printableVolumeCm3: number;
  readonly estimatedFilamentGrams: number;
  readonly estimatedPrintMinutes: number;
  readonly parts: ReadonlyArray<PartMetric>;
}

function approximatePartVolumeMm3(part: Build3DPart): number {
  const [w, h, d] = part.size;
  const count = expandPatternInstances(part.pattern).length;
  let vol: number;
  switch (part.shape) {
    case "cylinder":
    case "capsule":
    case "lathe":
      vol = Math.PI * (w / 2) ** 2 * h;
      break;
    case "tube": {
      const outer = Math.PI * (w / 2) ** 2;
      const inner = Math.PI * (part.innerRadius ?? w * 0.25) ** 2;
      vol = Math.max(1, outer - inner) * d;
      break;
    }
    case "sphere":
      vol = (4 / 3) * Math.PI * (Math.max(w, h, d) / 2) ** 3;
      break;
    case "cone":
      vol = (1 / 3) * Math.PI * (w / 2) ** 2 * h;
      break;
    case "wedge":
      vol = w * h * d * 0.5;
      break;
    case "torus": {
      const r = Math.min(w, h, d) * 0.22;
      const R = Math.max(r, w / 2 - r);
      vol = 2 * Math.PI ** 2 * R * r ** 2;
      break;
    }
    case "rounded-rect":
    case "box":
    case "extrude":
    default:
      vol = w * h * d * 0.92;
      break;
  }
  if (part.cutouts) {
    for (const c of part.cutouts) {
      if (c.op === "subtract" || c.op === undefined) {
        const cCount = expandPatternInstances(c.pattern).length;
        vol -= c.size[0] * c.size[1] * c.size[2] * 0.6 * cCount;
      }
    }
  }
  return Math.max(10, vol * count);
}

/** Volumes are estimated from each part's size where there is neither a mesh nor a `measure`. */
export function computeSpecMetrics(
  spec: Build3DSpec,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
  measure?: (part: Build3DPart) => number | null,
): SpecMetrics {
  const localBoundsByPartId = compiledMeshes
    ? new Map(Array.from(compiledMeshes.entries()).map(([id, mesh]) => [id, mesh.localBounds]))
    : undefined;
  const worldMap = resolveSpecWorldTransforms(spec, localBoundsByPartId);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  let totalVolumeCm3 = 0;
  let printableVolumeCm3 = 0;
  const parts: PartMetric[] = [];

  for (const part of spec.parts) {
    const resolved = worldMap.get(part.id);
    if (resolved) {
      minX = Math.min(minX, resolved.worldAabb.min[0]);
      maxX = Math.max(maxX, resolved.worldAabb.max[0]);
      minY = Math.min(minY, resolved.worldAabb.min[1]);
      maxY = Math.max(maxY, resolved.worldAabb.max[1]);
      minZ = Math.min(minZ, resolved.worldAabb.min[2]);
      maxZ = Math.max(maxZ, resolved.worldAabb.max[2]);
    }

    const fabrication = inferPartFabrication(part, spec.fabrication);
    const volMm3 =
      compiledMeshes?.get(part.id)?.volumeMm3 ?? measure?.(part) ?? approximatePartVolumeMm3(part);
    const volumeCm3 = Math.max(10, volMm3) / 1000;
    totalVolumeCm3 += volumeCm3;
    if (fabrication === "3d-print") {
      printableVolumeCm3 += volumeCm3;
    }
    parts.push({
      id: part.id,
      name: part.name,
      group: part.group ?? "Assembly",
      fabrication,
      shape: part.shape,
      color: part.color,
      size: part.size,
      volumeCm3,
    });
  }

  const widthMm = Number.isFinite(maxX - minX) ? Math.max(0, maxX - minX) : 0;
  const heightMm = Number.isFinite(maxY - minY) ? Math.max(0, maxY - minY) : 0;
  const depthMm = Number.isFinite(maxZ - minZ) ? Math.max(0, maxZ - minZ) : 0;
  const effectivePrintableCm3 = printableVolumeCm3 > 0 ? printableVolumeCm3 : totalVolumeCm3;
  const estimatedFilamentGrams = Math.max(1, Math.round(effectivePrintableCm3 * 0.42 * 1.24));
  const estimatedPrintMinutes = Math.max(10, Math.round(estimatedFilamentGrams * 2.4));

  return {
    widthMm,
    heightMm,
    depthMm,
    totalVolumeCm3,
    printableVolumeCm3,
    estimatedFilamentGrams,
    estimatedPrintMinutes,
    parts,
  };
}
