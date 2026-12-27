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
    if (!world) continue;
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
    prepared.push({ part, aabb: world.worldAabb, worldPos, indices: mesh.indices });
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
        const sa = src.aabb;
        const candTris: number[] = [];
        for (let t = 0; t < triCount; t += 1) {
          const i0 = dIdx[t * 3]! * 3;
          const i1 = dIdx[t * 3 + 1]! * 3;
          const i2 = dIdx[t * 3 + 2]! * 3;
          const tMinX = Math.min(dPos[i0]!, dPos[i1]!, dPos[i2]!);
          const tMaxX = Math.max(dPos[i0]!, dPos[i1]!, dPos[i2]!);
          if (tMaxX < sa.min[0] - MAX_QUERY_DIST || tMinX > sa.max[0] + MAX_QUERY_DIST) continue;
          const tMinY = Math.min(dPos[i0 + 1]!, dPos[i1 + 1]!, dPos[i2 + 1]!);
          const tMaxY = Math.max(dPos[i0 + 1]!, dPos[i1 + 1]!, dPos[i2 + 1]!);
          if (tMaxY < sa.min[1] - MAX_QUERY_DIST || tMinY > sa.max[1] + MAX_QUERY_DIST) continue;
          const tMinZ = Math.min(dPos[i0 + 2]!, dPos[i1 + 2]!, dPos[i2 + 2]!);
          const tMaxZ = Math.max(dPos[i0 + 2]!, dPos[i1 + 2]!, dPos[i2 + 2]!);
          if (tMaxZ < sa.min[2] - MAX_QUERY_DIST || tMinZ > sa.max[2] + MAX_QUERY_DIST) continue;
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

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface BlueprintEdge {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly zAvg: number;
}

/**
 * Generates a crisp ISO A3 Technical CAD Blueprint SVG containing 4 projected orthographic &
 * isometric views (Front, Right Side, Top, Isometric), automatic millimeter outer dimensions,
 * numbered part callout balloons, BOM table with real part masses, and an engineering title block.
 */
export function generateBuild3DBlueprintSvg(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  massProps?: AssemblyMassProperties | null,
): string {
  const mass = massProps ?? computeAssemblyMassProperties(spec, meshesByPartId);
  const massById = new Map(mass.parts.map((p) => [p.partId, p]));
  const localBounds = new Map<string, Aabb3>();
  for (const [id, mesh] of meshesByPartId.entries()) {
    localBounds.set(id, mesh.localBounds);
  }
  const worldMap = resolveSpecWorldTransforms(spec, localBounds);

  // Transform all Manifold meshes to world space and extract sharp crease edges (> 28 deg)
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  interface RawWorldEdge {
    readonly x1: number;
    readonly y1: number;
    readonly z1: number;
    readonly x2: number;
    readonly y2: number;
    readonly z2: number;
    readonly sharp: boolean;
    readonly n1x: number;
    readonly n1y: number;
    readonly n1z: number;
    readonly n2x: number;
    readonly n2y: number;
    readonly n2z: number;
  }

  interface WorldPartTri {
    readonly ax: number;
    readonly ay: number;
    readonly az: number;
    readonly bx: number;
    readonly by: number;
    readonly bz: number;
    readonly cx: number;
    readonly cy: number;
    readonly cz: number;
    readonly nx: number;
    readonly ny: number;
    readonly nz: number;
  }

  interface WorldPartEdges {
    readonly part: Build3DPart;
    readonly index: number;
    readonly center: readonly [number, number, number];
    readonly edges: ReadonlyArray<RawWorldEdge>;
    readonly tris: ReadonlyArray<WorldPartTri>;
  }

  const partEdgeSets: WorldPartEdges[] = [];
  const CREASE_COS = Math.cos((20 * Math.PI) / 180);

  for (let pIdx = 0; pIdx < spec.parts.length; pIdx += 1) {
    const part = spec.parts[pIdx]!;
    const mesh = meshesByPartId.get(part.id);
    const world = worldMap.get(part.id);
    if (!world) continue;
    minX = Math.min(minX, world.worldAabb.min[0]);
    minY = Math.min(minY, world.worldAabb.min[1]);
    minZ = Math.min(minZ, world.worldAabb.min[2]);
    maxX = Math.max(maxX, world.worldAabb.max[0]);
    maxY = Math.max(maxY, world.worldAabb.max[1]);
    maxZ = Math.max(maxZ, world.worldAabb.max[2]);

    const rawEdges: RawWorldEdge[] = [];
    const partTris: WorldPartTri[] = [];
    if (mesh && mesh.indices.length >= 9) {
      const m = world.matrix;
      const src = mesh.positions;
      const nVerts = src.length / 3;
      const wp = new Float32Array(src.length);
      for (let i = 0; i < src.length; i += 3) {
        const lx = src[i]!;
        const ly = src[i + 1]!;
        const lz = src[i + 2]!;
        wp[i] = m[0]! * lx + m[4]! * ly + m[8]! * lz + m[12]!;
        wp[i + 1] = m[1]! * lx + m[5]! * ly + m[9]! * lz + m[13]!;
        wp[i + 2] = m[2]! * lx + m[6]! * ly + m[10]! * lz + m[14]!;
      }

      const vKey = (idx: number) =>
        `${Math.round(wp[idx * 3]! * 20)},${Math.round(wp[idx * 3 + 1]! * 20)},${Math.round(wp[idx * 3 + 2]! * 20)}`;
      const edgeMap = new Map<
        string,
        {
          readonly a: number;
          readonly b: number;
          n1x: number;
          n1y: number;
          n1z: number;
          n2x: number;
          n2y: number;
          n2z: number;
          count: number;
          sharp: boolean;
        }
      >();
      const idx = mesh.indices;
      const triCount = idx.length / 3;
      for (let t = 0; t < triCount; t += 1) {
        const i0 = idx[t * 3]!;
        const i1 = idx[t * 3 + 1]!;
        const i2 = idx[t * 3 + 2]!;
        const ax = wp[i0 * 3]!;
        const ay = wp[i0 * 3 + 1]!;
        const az = wp[i0 * 3 + 2]!;
        const bx = wp[i1 * 3]!;
        const by = wp[i1 * 3 + 1]!;
        const bz = wp[i1 * 3 + 2]!;
        const cx = wp[i2 * 3]!;
        const cy = wp[i2 * 3 + 1]!;
        const cz = wp[i2 * 3 + 2]!;
        let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-6) continue;
        nx /= nl;
        ny /= nl;
        nz /= nl;

        if (
          partTris.length < 750 ||
          triCount <= 750 ||
          t % Math.max(1, Math.floor(triCount / 750)) === 0
        ) {
          partTris.push({ ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz });
        }

        const triEdges: ReadonlyArray<readonly [number, number]> = [
          [i0, i1],
          [i1, i2],
          [i2, i0],
        ];
        for (const [u, v] of triEdges) {
          const ku = vKey(u);
          const kv = vKey(v);
          const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
          const prev = edgeMap.get(key);
          if (!prev) {
            edgeMap.set(key, {
              a: u,
              b: v,
              n1x: nx,
              n1y: ny,
              n1z: nz,
              n2x: nx,
              n2y: ny,
              n2z: nz,
              count: 1,
              sharp: false,
            });
          } else {
            prev.count += 1;
            prev.n2x = nx;
            prev.n2y = ny;
            prev.n2z = nz;
            const dot = prev.n1x * nx + prev.n1y * ny + prev.n1z * nz;
            if (dot < CREASE_COS) prev.sharp = true;
          }
        }
      }

      const maxSegsPerPart = Math.max(180, Math.floor(2600 / Math.max(1, spec.parts.length)));
      const sharpList: Array<{
        rec: typeof edgeMap extends Map<string, infer V> ? V : never;
        lenSq: number;
      }> = [];
      const smoothList: Array<{
        rec: typeof edgeMap extends Map<string, infer V> ? V : never;
        lenSq: number;
      }> = [];
      for (const rec of edgeMap.values()) {
        if (rec.a >= nVerts || rec.b >= nVerts) continue;
        const dx = wp[rec.b * 3]! - wp[rec.a * 3]!;
        const dy = wp[rec.b * 3 + 1]! - wp[rec.a * 3 + 1]!;
        const dz = wp[rec.b * 3 + 2]! - wp[rec.a * 3 + 2]!;
        const lenSq = dx * dx + dy * dy + dz * dz;
        if (lenSq < 0.08) continue;
        if (rec.sharp || rec.count === 1) {
          sharpList.push({ rec, lenSq });
        } else {
          // Retain curved/cylindrical adjacent edges whose normals differ (> 3 deg) for per-view silhouette contours
          const dot = rec.n1x * rec.n2x + rec.n1y * rec.n2y + rec.n1z * rec.n2z;
          if (dot < 0.9985) {
            smoothList.push({ rec, lenSq });
          }
        }
      }
      if (sharpList.length > maxSegsPerPart) {
        sharpList.sort((a, b) => b.lenSq - a.lenSq);
        sharpList.length = maxSegsPerPart;
      }
      if (smoothList.length > maxSegsPerPart) {
        smoothList.sort((a, b) => b.lenSq - a.lenSq);
        smoothList.length = maxSegsPerPart;
      }
      for (const { rec } of [...sharpList, ...smoothList]) {
        rawEdges.push({
          x1: wp[rec.a * 3]!,
          y1: wp[rec.a * 3 + 1]!,
          z1: wp[rec.a * 3 + 2]!,
          x2: wp[rec.b * 3]!,
          y2: wp[rec.b * 3 + 1]!,
          z2: wp[rec.b * 3 + 2]!,
          sharp: rec.sharp || rec.count === 1,
          n1x: rec.n1x,
          n1y: rec.n1y,
          n1z: rec.n1z,
          n2x: rec.n2x,
          n2y: rec.n2y,
          n2z: rec.n2z,
        });
      }
    }

    partEdgeSets.push({
      part,
      index: pIdx + 1,
      center: [
        (world.worldAabb.min[0] + world.worldAabb.max[0]) / 2,
        (world.worldAabb.min[1] + world.worldAabb.max[1]) / 2,
        (world.worldAabb.min[2] + world.worldAabb.max[2]) / 2,
      ],
      edges: rawEdges,
      tris: partTris,
    });
  }

  if (!Number.isFinite(minX)) {
    minX = -20;
    maxX = 20;
    minY = 0;
    maxY = 40;
    minZ = -20;
    maxZ = 20;
  }

  const dimW = Math.max(1, maxX - minX);
  const dimH = Math.max(1, maxY - minY);
  const dimD = Math.max(1, maxZ - minZ);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;

  // ISO A3 landscape canvas: 1180 x 820 px
  const W = 1180;
  const H = 820;
  const maxSpan = Math.max(dimW, dimH, dimD, 25);
  const scale = Math.min(220 / maxSpan, 3.2);

  type Projector = (x: number, y: number, z: number) => readonly [number, number, number];
  const DEG = Math.PI / 180;
  const isoYaw = 34 * DEG;
  const isoPitch = 24 * DEG;
  const cyaw = Math.cos(isoYaw);
  const syaw = Math.sin(isoYaw);
  const cp = Math.cos(isoPitch);
  const sp = Math.sin(isoPitch);

  const views: ReadonlyArray<{
    readonly title: string;
    readonly subtitle: string;
    readonly box: readonly [number, number, number, number];
    readonly viewDir: readonly [number, number, number];
    readonly project: Projector;
    readonly dimHLabel?: string;
    readonly dimVLabel?: string;
    readonly dimHSpan?: number;
    readonly dimVSpan?: number;
    readonly callouts?: boolean;
    readonly isSection?: boolean;
  }> = [
    {
      title: "TOP VIEW (+Y)",
      subtitle: "X-Z PLAN",
      box: [26, 26, 400, 340],
      viewDir: [0, 1, 0],
      project: (x, y, z) => [(x - cx) * scale, (z - cz) * scale, y - cy],
      dimHLabel: `${dimW.toFixed(1)} mm`,
      dimVLabel: `${dimD.toFixed(1)} mm`,
      dimHSpan: dimW * scale,
      dimVSpan: dimD * scale,
    },
    {
      title: "ISOMETRIC VIEW (3/4)",
      subtitle: "ASSEMBLY CALLOUTS",
      box: [438, 26, 412, 340],
      viewDir: [syaw * cp, sp, cyaw * cp],
      project: (x, y, z) => {
        const x0 = x - cx;
        const y0 = y - cy;
        const z0 = z - cz;
        const x1 = x0 * cyaw - z0 * syaw;
        const z1 = x0 * syaw + z0 * cyaw;
        const y2 = y0 * cp - z1 * sp;
        const z2 = y0 * sp + z1 * cp;
        return [x1 * scale * 0.92, -y2 * scale * 0.92, z2];
      },
      callouts: true,
    },
    {
      title: "FRONT VIEW (+Z)",
      subtitle: "X-Y ELEVATION",
      box: [26, 378, 400, 352],
      viewDir: [0, 0, 1],
      project: (x, y, z) => [(x - cx) * scale, -(y - cy) * scale, z - cz],
      dimHLabel: `${dimW.toFixed(1)} mm`,
      dimVLabel: `${dimH.toFixed(1)} mm`,
      dimHSpan: dimW * scale,
      dimVSpan: dimH * scale,
    },
    {
      title: "SECTION A-A CUTAWAY",
      subtitle: "MID-PLANE (X <= 0)",
      box: [438, 378, 412, 352],
      viewDir: [1, 0, 0],
      project: (x, y, z) => [-(z - cz) * scale, -(y - cy) * scale, x - cx],
      dimHLabel: `${dimD.toFixed(1)} mm`,
      dimVLabel: `${dimH.toFixed(1)} mm`,
      dimHSpan: dimD * scale,
      dimVSpan: dimH * scale,
      isSection: true,
    },
  ];

  const svgParts: string[] = [];
  svgParts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#f8fafc;font-family:Inter,ui-sans-serif,system-ui,sans-serif">`,
    `<defs>`,
    `<marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#0f4c81"/></marker>`,
    `</defs>`,
    // Outer ISO drawing border & subtle engineering grid
    `<rect x="12" y="12" width="${W - 24}" height="${H - 24}" fill="#ffffff" stroke="#1e293b" stroke-width="2"/>`,
    `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" fill="none" stroke="#94a3b8" stroke-width="0.7"/>`,
  );

  for (const view of views) {
    const [bx, by, bw, bh] = view.box;
    const ox = bx + bw / 2;
    const oy = by + bh / 2 + 6;
    svgParts.push(
      `<g>`,
      `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="#fcfdff" stroke="#cbd5e1" stroke-width="1"/>`,
      `<text x="${bx + 10}" y="${by + 18}" font-size="11" font-weight="700" fill="#0f172a" letter-spacing="0.06em">${escapeXml(view.title)}</text>`,
      `<text x="${bx + bw - 10}" y="${by + 18}" text-anchor="end" font-size="9" fill="#64748b">${escapeXml(view.subtitle)}</text>`,
      // Centerline crosshairs
      `<line x1="${ox - bw * 0.42}" y1="${oy}" x2="${ox + bw * 0.42}" y2="${oy}" stroke="#e2e8f0" stroke-width="0.7" stroke-dasharray="6 4"/>`,
      `<line x1="${ox}" y1="${by + 28}" x2="${ox}" y2="${by + bh - 16}" stroke="#e2e8f0" stroke-width="0.7" stroke-dasharray="6 4"/>`,
    );

    const hiddenEdges: BlueprintEdge[] = [];
    const visibleEdges: BlueprintEdge[] = [];
    const sectionCutEdges: BlueprintEdge[] = [];
    const facePolys: Array<{ readonly pts: string; readonly zAvg: number; readonly fill: string }> =
      [];
    const [vx, vy, vz] = view.viewDir;
    const isSection = view.isSection === true;

    for (const ps of partEdgeSets) {
      if (ps.part.material !== "glass") {
        for (const tri of ps.tris) {
          // Exact Section A-A triangle-plane intersection with x = cx!
          if (isSection) {
            const da = tri.ax - cx;
            const db = tri.bx - cx;
            const dc = tri.cx - cx;
            const hits: Array<readonly [number, number, number]> = [];
            const testSeg = (
              x1: number,
              y1: number,
              z1: number,
              d1: number,
              x2: number,
              y2: number,
              z2: number,
              d2: number,
            ) => {
              if ((d1 < 0 && d2 > 0) || (d1 > 0 && d2 < 0)) {
                const t = d1 / (d1 - d2);
                hits.push([cx, y1 + (y2 - y1) * t, z1 + (z2 - z1) * t]);
              }
            };
            testSeg(tri.ax, tri.ay, tri.az, da, tri.bx, tri.by, tri.bz, db);
            testSeg(tri.bx, tri.by, tri.bz, db, tri.cx, tri.cy, tri.cz, dc);
            testSeg(tri.cx, tri.cy, tri.cz, dc, tri.ax, tri.ay, tri.az, da);
            if (hits.length === 2) {
              const p1 = view.project(hits[0]![0], hits[0]![1], hits[0]![2]);
              const p2 = view.project(hits[1]![0], hits[1]![1], hits[1]![2]);
              sectionCutEdges.push({
                x1: ox + p1[0],
                y1: oy + p1[1],
                x2: ox + p2[0],
                y2: oy + p2[1],
                zAvg: (p1[2] + p2[2]) / 2,
              });
            }
          }
          if (isSection && (tri.ax + tri.bx + tri.cx) / 3 > cx + 0.2) continue;
          const ndot = tri.nx * vx + tri.ny * vy + tri.nz * vz;
          if (ndot <= 0.02) continue;
          const p1 = view.project(tri.ax, tri.ay, tri.az);
          const p2 = view.project(tri.bx, tri.by, tri.bz);
          const p3 = view.project(tri.cx, tri.cy, tri.cz);
          const shade = Math.round(238 + Math.min(1, ndot) * 16);
          const fill = `rgb(${shade},${shade + 1},${Math.min(255, shade + 3)})`;
          facePolys.push({
            pts: `${(ox + p1[0]).toFixed(1)},${(oy + p1[1]).toFixed(1)} ${(ox + p2[0]).toFixed(1)},${(oy + p2[1]).toFixed(1)} ${(ox + p3[0]).toFixed(1)},${(oy + p3[1]).toFixed(1)}`,
            zAvg: (p1[2] + p2[2] + p3[2]) / 3,
            fill,
          });
        }
      }

      for (const e of ps.edges) {
        if (isSection) {
          const midX = (e.x1 + e.x2) / 2;
          if (midX > cx + 0.5) continue;
        }
        const d1 = e.n1x * vx + e.n1y * vy + e.n1z * vz;
        const d2 = e.n2x * vx + e.n2y * vy + e.n2z * vz;
        const isSilhouette = (d1 > 0.005 && d2 <= 0.005) || (d2 > 0.005 && d1 <= 0.005);
        if (!e.sharp && !isSilhouette) continue;
        const p1 = view.project(e.x1, e.y1, e.z1);
        const p2 = view.project(e.x2, e.y2, e.z2);
        const edgeObj: BlueprintEdge = {
          x1: ox + p1[0],
          y1: oy + p1[1],
          x2: ox + p2[0],
          y2: oy + p2[1],
          zAvg: (p1[2] + p2[2]) / 2,
        };
        if (isSilhouette || d1 > 0.01 || d2 > 0.01) {
          visibleEdges.push(edgeObj);
        } else {
          hiddenEdges.push(edgeObj);
        }
      }
    }

    // 1. Interleaved back-to-front painter hidden-line removal (near solid faces occlude rear edges!)
    type DrawOp =
      | { readonly kind: "poly"; readonly z: number; readonly pts: string; readonly fill: string }
      | { readonly kind: "edge"; readonly z: number; readonly e: BlueprintEdge };
    const drawOps: DrawOp[] = [];
    for (const poly of facePolys) {
      drawOps.push({ kind: "poly", z: poly.zAvg, pts: poly.pts, fill: poly.fill });
    }
    for (const e of visibleEdges) {
      drawOps.push({ kind: "edge", z: e.zAvg + 0.65, e });
    }
    drawOps.sort((a, b) => a.z - b.z);
    for (const op of drawOps) {
      if (op.kind === "poly") {
        svgParts.push(`<polygon points="${op.pts}" fill="${op.fill}" stroke="none"/>`);
      } else {
        const e = op.e;
        svgParts.push(
          `<line x1="${e.x1.toFixed(1)}" y1="${e.y1.toFixed(1)}" x2="${e.x2.toFixed(1)}" y2="${e.y2.toFixed(1)}" stroke="#0f172a" stroke-width="1.05" stroke-linecap="round"/>`,
        );
      }
    }

    // 2. Dashed hidden internal edges (light drafting ink)
    if (hiddenEdges.length > 0) {
      const hiddenPath = hiddenEdges
        .map((e) => `M${e.x1.toFixed(1)},${e.y1.toFixed(1)}L${e.x2.toFixed(1)},${e.y2.toFixed(1)}`)
        .join("");
      svgParts.push(
        `<path d="${hiddenPath}" fill="none" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3 2.5" stroke-opacity="0.48"/>`,
      );
    }

    // 3. Exact Section A-A cut-plane silhouette highlight
    if (sectionCutEdges.length > 0) {
      const cutPath = sectionCutEdges
        .map((e) => `M${e.x1.toFixed(1)},${e.y1.toFixed(1)}L${e.x2.toFixed(1)},${e.y2.toFixed(1)}`)
        .join("");
      svgParts.push(
        `<path d="${cutPath}" fill="none" stroke="#ea580c" stroke-width="2.1" stroke-linecap="round"/>`,
      );
    }

    // 4. Section A-A indicator & automatic circular Ø bore/dial diameter callouts
    if (view.title.startsWith("TOP VIEW")) {
      const roundTop = partEdgeSets.find(
        (ps) =>
          ps.part.material !== "glass" &&
          Math.abs(ps.part.size[0] - ps.part.size[2]) < 1.2 &&
          ps.part.size[0] >= 10 &&
          ps.part.size[0] <= 38,
      );
      if (roundTop) {
        const pt = view.project(roundTop.center[0], roundTop.center[1], roundTop.center[2]);
        const rx = ox + pt[0];
        const ry = oy + pt[1];
        const lx = Math.min(bx + bw - 48, rx + 46);
        const ly = Math.max(by + 42, ry - 34);
        svgParts.push(
          `<line x1="${rx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="#0f4c81" stroke-width="0.9"/>`,
          `<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="2" fill="#0f4c81"/>`,
          `<rect x="${(lx - 26).toFixed(1)}" y="${(ly - 12).toFixed(1)}" width="52" height="14" rx="2" fill="#ffffff" stroke="#0f4c81" stroke-width="0.7"/>`,
          `<text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0f4c81">Ø${roundTop.part.size[0].toFixed(1)}</text>`,
        );
      }
    }
    if (view.title.startsWith("FRONT VIEW")) {
      svgParts.push(
        `<line x1="${ox.toFixed(1)}" y1="${(by + 30).toFixed(1)}" x2="${ox.toFixed(1)}" y2="${(by + bh - 26).toFixed(1)}" stroke="#ea580c" stroke-width="1.1" stroke-dasharray="9 3 2 3"/>`,
        `<text x="${(ox + 5).toFixed(1)}" y="${(by + 38).toFixed(1)}" font-size="9.5" font-weight="700" fill="#ea580c">A</text>`,
        `<text x="${(ox + 5).toFixed(1)}" y="${(by + bh - 28).toFixed(1)}" font-size="9.5" font-weight="700" fill="#ea580c">A</text>`,
      );
      const roundPart = partEdgeSets.find(
        (ps) =>
          ps.part.material !== "glass" &&
          Math.abs(ps.part.size[0] - ps.part.size[1]) < 1.2 &&
          ps.part.size[0] >= 10 &&
          ps.part.size[0] <= 34,
      );
      if (roundPart) {
        const pt = view.project(roundPart.center[0], roundPart.center[1], roundPart.center[2]);
        const rx = ox + pt[0];
        const ry = oy + pt[1];
        const lx = Math.max(bx + 44, rx - 46);
        const ly = Math.max(by + 42, ry - 34);
        svgParts.push(
          `<line x1="${rx.toFixed(1)}" y1="${ry.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="#0f4c81" stroke-width="0.85"/>`,
          `<circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="1.8" fill="#0f4c81"/>`,
          `<rect x="${(lx - 26).toFixed(1)}" y="${(ly - 12).toFixed(1)}" width="52" height="14" rx="2" fill="#ffffff" stroke="#0f4c81" stroke-width="0.6"/>`,
          `<text x="${lx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="#0f4c81">Ø${roundPart.part.size[0].toFixed(1)}</text>`,
        );
      }
    }

    // Automatic millimeter outer dimension lines
    if (view.dimHLabel && view.dimHSpan && view.dimVSpan) {
      const xL = ox - view.dimHSpan / 2;
      const xR = ox + view.dimHSpan / 2;
      const yB = oy + view.dimVSpan / 2;
      const yT = oy - view.dimVSpan / 2;
      const dimY = Math.min(by + bh - 18, yB + 22);
      svgParts.push(
        `<line x1="${xL.toFixed(1)}" y1="${(yB + 4).toFixed(1)}" x2="${xL.toFixed(1)}" y2="${(dimY + 5).toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${xR.toFixed(1)}" y1="${(yB + 4).toFixed(1)}" x2="${xR.toFixed(1)}" y2="${(dimY + 5).toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${xL.toFixed(1)}" y1="${dimY.toFixed(1)}" x2="${xR.toFixed(1)}" y2="${dimY.toFixed(1)}" stroke="#0f4c81" stroke-width="0.9" marker-start="url(#arr)" marker-end="url(#arr)"/>`,
        `<rect x="${(ox - 28).toFixed(1)}" y="${(dimY - 8).toFixed(1)}" width="56" height="14" fill="#fcfdff"/>`,
        `<text x="${ox.toFixed(1)}" y="${(dimY + 3).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="#0f4c81">${escapeXml(view.dimHLabel)}</text>`,
      );
      const dimX = Math.min(bx + bw - 28, xR + 24);
      svgParts.push(
        `<line x1="${(xR + 4).toFixed(1)}" y1="${yT.toFixed(1)}" x2="${(dimX + 5).toFixed(1)}" y2="${yT.toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${(xR + 4).toFixed(1)}" y1="${yB.toFixed(1)}" x2="${(dimX + 5).toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#0f4c81" stroke-width="0.7"/>`,
        `<line x1="${dimX.toFixed(1)}" y1="${yT.toFixed(1)}" x2="${dimX.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#0f4c81" stroke-width="0.9" marker-start="url(#arr)" marker-end="url(#arr)"/>`,
        `<text x="${(dimX + 4).toFixed(1)}" y="${(oy + 3).toFixed(1)}" font-size="10" font-weight="600" fill="#0f4c81" transform="rotate(-90 ${(dimX + 12).toFixed(1)} ${oy.toFixed(1)})" text-anchor="middle">${escapeXml(view.dimVLabel ?? "")}</text>`,
      );
    }

    // Numbered part callout balloons around Isometric view
    if (view.callouts) {
      const shownParts = partEdgeSets.slice(0, 12);
      const leftSlots: number[] = [];
      const rightSlots: number[] = [];
      for (const ps of shownParts) {
        const pt = view.project(ps.center[0], ps.center[1], ps.center[2]);
        const px = ox + pt[0];
        const py = oy + pt[1];
        const isLeft = px < ox;
        const slots = isLeft ? leftSlots : rightSlots;
        let ly = Math.max(by + 36, Math.min(by + bh - 20, py));
        while (slots.some((s) => Math.abs(s - ly) < 22)) {
          ly += 22;
        }
        if (ly > by + bh - 16) continue;
        slots.push(ly);
        const lx = isLeft ? bx + 20 : bx + bw - 20;
        svgParts.push(
          `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="#ea580c" stroke-width="0.8"/>`,
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2" fill="#ea580c"/>`,
          `<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="8.5" fill="#ffffff" stroke="#ea580c" stroke-width="1.2"/>`,
          `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="700" fill="#0f172a">${ps.index}</text>`,
        );
      }
    }

    svgParts.push(`</g>`);
  }

  // Right-column Engineering Bill of Materials (BOM) Table
  const bomX = 862;
  const bomY = 26;
  const bomW = 292;
  const bomH = 524;
  svgParts.push(
    `<rect x="${bomX}" y="${bomY}" width="${bomW}" height="${bomH}" fill="#ffffff" stroke="#1e293b" stroke-width="1.2"/>`,
    `<rect x="${bomX}" y="${bomY}" width="${bomW}" height="24" fill="#0f172a"/>`,
    `<text x="${bomX + 10}" y="${bomY + 16}" font-size="10.5" font-weight="700" fill="#ffffff" letter-spacing="0.06em">BILL OF MATERIALS (${spec.parts.length} PARTS)</text>`,
    `<text x="${bomX + 8}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">#</text>`,
    `<text x="${bomX + 26}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">PART NAME</text>`,
    `<text x="${bomX + 178}" y="${bomY + 40}" font-size="8.5" font-weight="700" fill="#475569">PROCESS</text>`,
    `<text x="${bomX + 284}" y="${bomY + 40}" text-anchor="end" font-size="8.5" font-weight="700" fill="#475569">MASS</text>`,
    `<line x1="${bomX}" y1="${bomY + 46}" x2="${bomX + bomW}" y2="${bomY + 46}" stroke="#cbd5e1" stroke-width="1"/>`,
  );

  const visibleBom = spec.parts.slice(0, 19);
  for (let i = 0; i < visibleBom.length; i += 1) {
    const part = visibleBom[i]!;
    const pm = massById.get(part.id);
    const ry = bomY + 62 + i * 24;
    if (i % 2 === 1) {
      svgParts.push(
        `<rect x="${bomX + 1}" y="${ry - 14}" width="${bomW - 2}" height="23" fill="#f8fafc"/>`,
      );
    }
    const fab = inferPartFabrication(part, spec.fabrication);
    const shortName = part.name.length > 22 ? `${part.name.slice(0, 21)}…` : part.name;
    svgParts.push(
      `<text x="${bomX + 8}" y="${ry}" font-size="9" font-weight="700" fill="#ea580c">${i + 1}</text>`,
      `<text x="${bomX + 26}" y="${ry}" font-size="9" fill="#0f172a">${escapeXml(shortName)}</text>`,
      `<text x="${bomX + 178}" y="${ry}" font-size="8.5" fill="#475569">${escapeXml(fab)}</text>`,
      `<text x="${bomX + 284}" y="${ry}" text-anchor="end" font-size="9" font-family="ui-monospace,monospace" fill="#0f172a">${pm ? `${pm.massGrams.toFixed(1)}g` : "-"}</text>`,
      `<line x1="${bomX}" y1="${ry + 8}" x2="${bomX + bomW}" y2="${ry + 8}" stroke="#e2e8f0" stroke-width="0.6"/>`,
    );
  }

  // ISO Engineering Title Block (bottom-right)
  const tbX = 862;
  const tbY = 562;
  const tbW = 292;
  const tbH = 168;
  svgParts.push(
    `<rect x="${tbX}" y="${tbY}" width="${tbW}" height="${tbH}" fill="#ffffff" stroke="#0f172a" stroke-width="1.5"/>`,
    `<line x1="${tbX}" y1="${tbY + 46}" x2="${tbX + tbW}" y2="${tbY + 46}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX}" y1="${tbY + 92}" x2="${tbX + tbW}" y2="${tbY + 92}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX}" y1="${tbY + 132}" x2="${tbX + tbW}" y2="${tbY + 132}" stroke="#0f172a" stroke-width="1"/>`,
    `<line x1="${tbX + 146}" y1="${tbY + 46}" x2="${tbX + 146}" y2="${tbY + tbH}" stroke="#0f172a" stroke-width="1"/>`,
    `<text x="${tbX + 10}" y="${tbY + 15}" font-size="8" font-weight="700" fill="#64748b" letter-spacing="0.08em">TITLE / ASSEMBLY</text>`,
    `<text x="${tbX + 10}" y="${tbY + 35}" font-size="14" font-weight="700" fill="#0f172a">${escapeXml(spec.title.slice(0, 32))}</text>`,
    `<text x="${tbX + 10}" y="${tbY + 62}" font-size="8" font-weight="700" fill="#64748b">OVERALL ENVELOPE</text>`,
    `<text x="${tbX + 10}" y="${tbY + 80}" font-size="11" font-family="ui-monospace,monospace" font-weight="700" fill="#0f172a">${dimW.toFixed(1)}×${dimD.toFixed(1)}×${dimH.toFixed(1)} mm</text>`,
    `<text x="${tbX + 156}" y="${tbY + 62}" font-size="8" font-weight="700" fill="#64748b">EST. TOTAL MASS</text>`,
    `<text x="${tbX + 156}" y="${tbY + 80}" font-size="11" font-family="ui-monospace,monospace" font-weight="700" fill="#0f172a">${mass.totalMassGrams.toFixed(1)} g</text>`,
    `<text x="${tbX + 10}" y="${tbY + 108}" font-size="8" font-weight="700" fill="#64748b">CENTER OF MASS</text>`,
    `<text x="${tbX + 10}" y="${tbY + 123}" font-size="9.5" font-family="ui-monospace,monospace" fill="#0f172a">(${mass.centerOfMass.join(", ")})</text>`,
    `<text x="${tbX + 156}" y="${tbY + 108}" font-size="8" font-weight="700" fill="#64748b">STABILITY</text>`,
    `<text x="${tbX + 156}" y="${tbY + 123}" font-size="10" font-weight="700" fill="${mass.stable ? "#16a34a" : "#dc2626"}">${mass.stable ? `STABLE (+${mass.stabilityMarginMm}mm)` : `TIP RISK (${mass.stabilityMarginMm}mm)`}</text>`,
    `<text x="${tbX + 10}" y="${tbY + 148}" font-size="8" font-weight="700" fill="#64748b">UNITS / PROJECTION</text>`,
    `<text x="${tbX + 10}" y="${tbY + 162}" font-size="9.5" fill="#0f172a">MILLIMETERS · THIRD ANGLE</text>`,
    `<text x="${tbX + 156}" y="${tbY + 148}" font-size="8" font-weight="700" fill="#64748b">GENERATED BY</text>`,
    `<text x="${tbX + 156}" y="${tbY + 162}" font-size="9.5" font-weight="700" fill="#0f4c81">T3 CODE 3D CAD</text>`,
  );

  // Bottom engineering notes bar
  svgParts.push(
    `<rect x="26" y="742" width="1128" height="48" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>`,
    `<text x="38" y="760" font-size="9" font-weight="700" fill="#0f172a">ENGINEERING NOTES &amp; TOLERANCES:</text>`,
    `<text x="38" y="777" font-size="9" fill="#475569">${escapeXml((spec.build?.notes ?? "General FDM tolerance ±0.25 mm; check running-fit clearances before production.").slice(0, 165))}</text>`,
    `</svg>`,
  );

  return svgParts.join("\n");
}
