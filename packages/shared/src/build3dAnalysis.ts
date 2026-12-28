import {
  inferPartFabrication,
  resolveSpecWorldTransforms,
  type Aabb3,
  type Build3DMaterialKind,
  type Build3DOverlapBox,
  type Build3DPart,
  type Build3DSpec,
} from "./build3d.ts";
import type { CompiledManifoldMesh } from "./build3dManifold.ts";

// Realistic engineering densities in g/cm^3
const MATERIAL_DENSITY_G_CM3: Readonly<Record<Build3DMaterialKind, number>> = {
  pla: 1.24,
  matte: 1.27,
  glossy: 1.18,
  metal: 2.7, // 6061 Aluminum
  brass: 8.5, // C360 Free-machining Brass
  glass: 2.5, // Soda-lime / Acrylic glass
  rubber: 1.15, // TPU / Silicone shore 85A
  wood: 0.72, // Hardwood / Walnut
};

export interface PartMassEntry {
  readonly partId: string;
  readonly name: string;
  readonly material: Build3DMaterialKind;
  readonly volumeCm3: number;
  readonly massGrams: number;
  readonly center: readonly [number, number, number];
}

export interface AssemblyMassProperties {
  readonly totalMassGrams: number;
  readonly centerOfMass: readonly [number, number, number];
  readonly supportBounds: {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    readonly floorY: number;
  };
  readonly stabilityMarginMm: number;
  readonly stable: boolean;
  readonly parts: ReadonlyArray<PartMassEntry>;
}

/**
 * Computes exact per-part and assembly mass properties (using exact Manifold mesh volumes and
 * material densities), 3D weighted Center of Gravity, and ground tip-over stability margin.
 */
export function computeAssemblyMassProperties(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
): AssemblyMassProperties {
  const localBounds = new Map<string, Aabb3>();
  for (const [id, mesh] of meshesByPartId.entries()) {
    localBounds.set(id, mesh.localBounds);
  }
  const worldMap = resolveSpecWorldTransforms(spec, localBounds);

  let floorY = Infinity;
  for (const part of spec.parts) {
    const w = worldMap.get(part.id);
    if (w && Number.isFinite(w.worldAabb.min[1])) {
      floorY = Math.min(floorY, w.worldAabb.min[1]);
    }
  }
  if (!Number.isFinite(floorY)) floorY = 0;

  let supportMinX = Infinity;
  let supportMaxX = -Infinity;
  let supportMinZ = Infinity;
  let supportMaxZ = -Infinity;

  let totalMass = 0;
  let wx = 0;
  let wy = 0;
  let wz = 0;
  const partEntries: PartMassEntry[] = [];

  for (const part of spec.parts) {
    const mesh = meshesByPartId.get(part.id);
    const world = worldMap.get(part.id);
    if (!world || mesh?.positions.length === 0) continue;
    const mat: Build3DMaterialKind = part.material ?? "pla";
    const fab = inferPartFabrication(part, spec.fabrication);
    const rawVolCm3 = mesh
      ? mesh.volumeMm3 / 1000
      : (part.size[0] * part.size[1] * part.size[2]) / 1000;
    // Printed parts use ~42% effective infill density; solid CNC/hardware/glass use 100% (electronic cores ~55%)
    const fillFactor =
      fab === "3d-print"
        ? 0.42
        : fab === "hardware" && mat === "matte"
          ? 0.55
          : fab === "decal"
            ? 0.5
            : 1.0;
    const density = MATERIAL_DENSITY_G_CM3[mat] ?? 1.24;
    const massGrams = Math.max(0.01, rawVolCm3 * fillFactor * density);

    // Compute exact mesh centroid in world space
    let cx = (world.worldAabb.min[0] + world.worldAabb.max[0]) / 2;
    let cy = (world.worldAabb.min[1] + world.worldAabb.max[1]) / 2;
    let cz = (world.worldAabb.min[2] + world.worldAabb.max[2]) / 2;
    if (mesh && mesh.positions.length >= 9) {
      const m = world.matrix;
      const pos = mesh.positions;
      const step = Math.max(1, Math.floor(pos.length / 3 / 600));
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let cnt = 0;
      for (let i = 0; i < pos.length; i += 3 * step) {
        const lx = pos[i]!;
        const ly = pos[i + 1]!;
        const lz = pos[i + 2]!;
        const px = m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!;
        const py = m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!;
        const pz = m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!;
        sx += px;
        sy += py;
        sz += pz;
        cnt += 1;
        if (py <= floorY + 2.2) {
          supportMinX = Math.min(supportMinX, px);
          supportMaxX = Math.max(supportMaxX, px);
          supportMinZ = Math.min(supportMinZ, pz);
          supportMaxZ = Math.max(supportMaxZ, pz);
        }
      }
      if (cnt > 0) {
        cx = sx / cnt;
        cy = sy / cnt;
        cz = sz / cnt;
      }
    } else if (world.worldAabb.min[1] <= floorY + 2.2) {
      supportMinX = Math.min(supportMinX, world.worldAabb.min[0]);
      supportMaxX = Math.max(supportMaxX, world.worldAabb.max[0]);
      supportMinZ = Math.min(supportMinZ, world.worldAabb.min[2]);
      supportMaxZ = Math.max(supportMaxZ, world.worldAabb.max[2]);
    }

    totalMass += massGrams;
    wx += cx * massGrams;
    wy += cy * massGrams;
    wz += cz * massGrams;
    partEntries.push({
      partId: part.id,
      name: part.name,
      material: mat,
      volumeCm3: Number(rawVolCm3.toFixed(2)),
      massGrams: Number(massGrams.toFixed(1)),
      center: [Number(cx.toFixed(1)), Number(cy.toFixed(1)), Number(cz.toFixed(1))],
    });
  }

  const comX = totalMass > 0 ? wx / totalMass : 0;
  const comY = totalMass > 0 ? wy / totalMass : 0;
  const comZ = totalMass > 0 ? wz / totalMass : 0;

  if (!Number.isFinite(supportMinX)) {
    supportMinX = comX - 10;
    supportMaxX = comX + 10;
    supportMinZ = comZ - 10;
    supportMaxZ = comZ + 10;
  }

  const marginX = Math.min(comX - supportMinX, supportMaxX - comX);
  const marginZ = Math.min(comZ - supportMinZ, supportMaxZ - comZ);
  const stabilityMarginMm = Number(Math.min(marginX, marginZ).toFixed(1));

  return {
    totalMassGrams: Number(totalMass.toFixed(1)),
    centerOfMass: [Number(comX.toFixed(1)), Number(comY.toFixed(1)), Number(comZ.toFixed(1))],
    supportBounds: {
      minX: Number(supportMinX.toFixed(1)),
      maxX: Number(supportMaxX.toFixed(1)),
      minZ: Number(supportMinZ.toFixed(1)),
      maxZ: Number(supportMaxZ.toFixed(1)),
      floorY: Number(floorY.toFixed(1)),
    },
    stabilityMarginMm,
    stable: stabilityMarginMm >= 1.5,
    parts: partEntries,
  };
}

export type ClearanceClassification = "interference" | "fused" | "tight" | "running" | "loose";

export interface ClearancePair {
  readonly partIds: readonly [string, string];
  readonly partNames: readonly [string, string];
  readonly minGapMm: number;
  readonly classification: ClearanceClassification;
  readonly pointMm: readonly [number, number, number];
}

export interface AssemblyClearanceReport {
  readonly pairs: ReadonlyArray<ClearancePair>;
  readonly interferenceCount: number;
  readonly fusedCount: number;
  readonly tightCount: number;
  readonly runningFitCount: number;
  readonly minGapMm: number | null;
  readonly passed: boolean;
}

function pointToTriangleDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function aabbMinDistSq(a: Aabb3, b: Aabb3): number {
  const dx = Math.max(0, a.min[0] - b.max[0], b.min[0] - a.max[0]);
  const dy = Math.max(0, a.min[1] - b.max[1], b.min[1] - a.max[1]);
  const dz = Math.max(0, a.min[2] - b.max[2], b.min[2] - a.max[2]);
  return dx * dx + dy * dy + dz * dz;
}

type Vec3 = [number, number, number];

/**
 * Analyzes real surface-to-surface mating clearances between neighboring parts in millimeter
 * units, identifying interferences, fused (< 0.14 mm) FDM contacts, press fits, and running fits.
 */
export function analyzeAssemblyClearances(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  exactOverlaps?: ReadonlyArray<Build3DOverlapBox> | null,
): AssemblyClearanceReport {
  const localBounds = new Map<string, Aabb3>();
  for (const [id, mesh] of meshesByPartId.entries()) {
    localBounds.set(id, mesh.localBounds);
  }
  const worldMap = resolveSpecWorldTransforms(spec, localBounds);

  const overlapKeySet = new Set<string>();
  const overlapByKey = new Map<string, Build3DOverlapBox>();
  for (const ov of exactOverlaps ?? []) {
    const k1 = `${ov.partIds[0]}|${ov.partIds[1]}`;
    const k2 = `${ov.partIds[1]}|${ov.partIds[0]}`;
    overlapKeySet.add(k1);
    overlapKeySet.add(k2);
    overlapByKey.set(k1, ov);
    overlapByKey.set(k2, ov);
  }

  // Precompute sampled world positions + world triangles for candidate parts
  interface PreparedPart {
    readonly part: Build3DPart;
    readonly aabb: Aabb3;
    readonly worldPos: Float32Array;
    readonly indices: Uint32Array;
    /** Smallest and largest x, y and z of every triangle, in that order. */
    readonly triBoxes: Float32Array;
  }

  const prepared: PreparedPart[] = [];
  for (const part of spec.parts) {
    const fab = inferPartFabrication(part, spec.fabrication);
    if (fab === "decal" || part.material === "glass") continue;
    const mesh = meshesByPartId.get(part.id);
    const world = worldMap.get(part.id);
    if (!mesh || !world || mesh.indices.length < 9) continue;

    const m = world.matrix;
    const src = mesh.positions;
    const worldPos = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      const lx = src[i]!;
      const ly = src[i + 1]!;
      const lz = src[i + 2]!;
      worldPos[i] = m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!;
      worldPos[i + 1] = m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!;
      worldPos[i + 2] = m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!;
    }
    const { indices } = mesh;
    const triBoxes = new Float32Array(indices.length * 2);
    for (let corner = 0; corner < indices.length; corner += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const a = worldPos[indices[corner]! * 3 + axis]!;
        const b = worldPos[indices[corner + 1]! * 3 + axis]!;
        const c = worldPos[indices[corner + 2]! * 3 + axis]!;
        triBoxes[corner * 2 + axis] = Math.min(a, b, c);
        triBoxes[corner * 2 + axis + 3] = Math.max(a, b, c);
      }
    }
    prepared.push({ part, aabb: world.worldAabb, worldPos, indices, triBoxes });
  }

  const pairs: ClearancePair[] = [];
  const MAX_QUERY_DIST = 2.0;
  const MAX_QUERY_DIST_SQ = MAX_QUERY_DIST * MAX_QUERY_DIST;

  for (let i = 0; i < prepared.length; i += 1) {
    const a = prepared[i]!;
    for (let j = i + 1; j < prepared.length; j += 1) {
      const b = prepared[j]!;
      if (a.part.parentId === b.part.id || b.part.parentId === a.part.id) continue;

      const pairKey = `${a.part.id}|${b.part.id}`;
      const existingOv = overlapByKey.get(pairKey);
      if (existingOv) {
        pairs.push({
          partIds: [a.part.id, b.part.id],
          partNames: [a.part.name, b.part.name],
          minGapMm: -Number(Math.min(...existingOv.dims).toFixed(2)),
          classification: "interference",
          pointMm: [
            Number(((existingOv.min[0] + existingOv.max[0]) / 2).toFixed(1)),
            Number(((existingOv.min[1] + existingOv.max[1]) / 2).toFixed(1)),
            Number(((existingOv.min[2] + existingOv.max[2]) / 2).toFixed(1)),
          ],
        });
        continue;
      }

      if (aabbMinDistSq(a.aabb, b.aabb) > MAX_QUERY_DIST_SQ) continue;

      // Restrict triangle checks to triangles whose AABB intersects the expanded partner AABB
      let bestDistSq = MAX_QUERY_DIST_SQ;
      let bestPoint: readonly [number, number, number] = [
        (a.aabb.min[0] + a.aabb.max[0] + b.aabb.min[0] + b.aabb.max[0]) / 4,
        (a.aabb.min[1] + a.aabb.max[1] + b.aabb.min[1] + b.aabb.max[1]) / 4,
        (a.aabb.min[2] + a.aabb.max[2] + b.aabb.min[2] + b.aabb.max[2]) / 4,
      ];

      const checkDirection = (src: PreparedPart, dst: PreparedPart) => {
        const triCount = dst.indices.length / 3;
        const dPos = dst.worldPos;
        const dIdx = dst.indices;
        const box = dst.triBoxes;
        const [minX, minY, minZ] = src.aabb.min.map((value) => value - MAX_QUERY_DIST) as Vec3;
        const [maxX, maxY, maxZ] = src.aabb.max.map((value) => value + MAX_QUERY_DIST) as Vec3;
        const candTris: number[] = [];
        for (let t = 0; t < triCount; t += 1) {
          const at = t * 6;
          if (box[at]! > maxX || box[at + 3]! < minX) continue;
          if (box[at + 1]! > maxY || box[at + 4]! < minY) continue;
          if (box[at + 2]! > maxZ || box[at + 5]! < minZ) continue;
          candTris.push(t);
        }
        if (candTris.length === 0) return;
        const triStride = Math.max(1, Math.floor(candTris.length / 320));

        // Filter source vertices to only those near dst's AABB BEFORE downsampling
        const nearVerts: Array<readonly [number, number, number]> = [];
        const sPos = src.worldPos;
        const sCount = sPos.length / 3;
        for (let v = 0; v < sCount; v += 1) {
          const px = sPos[v * 3]!;
          const py = sPos[v * 3 + 1]!;
          const pz = sPos[v * 3 + 2]!;
          if (
            px < dst.aabb.min[0] - MAX_QUERY_DIST ||
            px > dst.aabb.max[0] + MAX_QUERY_DIST ||
            py < dst.aabb.min[1] - MAX_QUERY_DIST ||
            py > dst.aabb.max[1] + MAX_QUERY_DIST ||
            pz < dst.aabb.min[2] - MAX_QUERY_DIST ||
            pz > dst.aabb.max[2] + MAX_QUERY_DIST
          ) {
            continue;
          }
          nearVerts.push([px, py, pz]);
        }
        if (nearVerts.length === 0) return;
        const vStride = Math.max(1, Math.floor(nearVerts.length / 240));

        for (let vi = 0; vi < nearVerts.length; vi += vStride) {
          const [px, py, pz] = nearVerts[vi]!;
          for (let ti = 0; ti < candTris.length; ti += triStride) {
            const t = candTris[ti]!;
            // Nothing in a triangle is closer than its box, and few boxes are close enough.
            const at = t * 6;
            const dx = Math.max(0, box[at]! - px, px - box[at + 3]!);
            const dy = Math.max(0, box[at + 1]! - py, py - box[at + 4]!);
            const dz = Math.max(0, box[at + 2]! - pz, pz - box[at + 5]!);
            if (dx * dx + dy * dy + dz * dz >= bestDistSq) continue;
            const i0 = dIdx[t * 3]! * 3;
            const i1 = dIdx[t * 3 + 1]! * 3;
            const i2 = dIdx[t * 3 + 2]! * 3;
            const dSq = pointToTriangleDistSq(
              px,
              py,
              pz,
              dPos[i0]!,
              dPos[i0 + 1]!,
              dPos[i0 + 2]!,
              dPos[i1]!,
              dPos[i1 + 1]!,
              dPos[i1 + 2]!,
              dPos[i2]!,
              dPos[i2 + 1]!,
              dPos[i2 + 2]!,
            );
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestPoint = [Number(px.toFixed(1)), Number(py.toFixed(1)), Number(pz.toFixed(1))];
            }
          }
        }
      };

      checkDirection(a, b);
      checkDirection(b, a);

      if (bestDistSq >= MAX_QUERY_DIST_SQ - 1e-4) continue;
      const gapMm = Number(Math.sqrt(bestDistSq).toFixed(2));
      const bothPrinted =
        inferPartFabrication(a.part, spec.fabrication) === "3d-print" &&
        inferPartFabrication(b.part, spec.fabrication) === "3d-print";
      const hasMoving = a.part.motion !== undefined || b.part.motion !== undefined;

      let classification: ClearanceClassification;
      if (gapMm < 0.14 && (bothPrinted || hasMoving)) {
        classification = "fused";
      } else if (gapMm < 0.24) {
        classification = "tight";
      } else if (gapMm <= 0.58) {
        classification = "running";
      } else {
        classification = "loose";
      }

      pairs.push({
        partIds: [a.part.id, b.part.id],
        partNames: [a.part.name, b.part.name],
        minGapMm: gapMm,
        classification,
        pointMm: bestPoint,
      });
    }
  }

  pairs.sort((a, b) => a.minGapMm - b.minGapMm);
  const interferenceCount = pairs.filter((p) => p.classification === "interference").length;
  const fusedCount = pairs.filter((p) => p.classification === "fused").length;
  const tightCount = pairs.filter((p) => p.classification === "tight").length;
  const runningFitCount = pairs.filter((p) => p.classification === "running").length;
  const minGapMm = pairs.length > 0 ? pairs[0]!.minGapMm : null;

  return {
    pairs: pairs.slice(0, 24),
    interferenceCount,
    fusedCount,
    tightCount,
    runningFitCount,
    minGapMm,
    passed: interferenceCount === 0 && fusedCount === 0,
  };
}
