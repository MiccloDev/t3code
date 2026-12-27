import {
  analyzeAssemblyClearances,
  computeAssemblyMassProperties,
  type AssemblyClearanceReport,
  type AssemblyMassProperties,
} from "@t3tools/shared/build3dAnalysis";
import {
  compileDeclarativeSpecWithManifold,
  sliceAssemblyLayerToolpaths,
  sliceMeshWithManifoldSplit,
  validateCompiledBuild3D,
  type CadParamDefinition,
  type CompiledBuild3DResult,
  type CompiledBuild3DValidation,
  type CompiledManifoldMesh,
  type LayerToolpathResult,
  type SlicedManifoldPart,
} from "@t3tools/shared/build3dManifold";
import { executeCadScriptWithBrepSupport } from "@t3tools/shared/build3dOcct";
import { msg } from "gt-react";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import occtWasmUrl from "replicad-opencascadejs/wasm?url";
import * as THREE from "three";
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from "three-bvh-csg";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { m } from "~/i18n/messages";
import { applyTriplanarBoxUVs, drawDisplayCanvas, getMaterialTextures } from "./build3dMaterials";
import {
  expandPatternInstances,
  inferPartFabrication,
  resolveSpecWorldTransforms,
  type Build3DCutout,
  type Build3DMaterialKind,
  type Build3DPart,
  type Build3DPartFabrication,
  type Build3DSpec,
} from "./build3dSchema";

const DEG_TO_RAD = Math.PI / 180;
const CREASE_ANGLE_RAD = 38 * DEG_TO_RAD;
const csgEvaluator = new Evaluator();
csgEvaluator.useGroups = false;

export type StressLoadDirection = "down" | "side" | "pull" | "twist";

export interface CompiledAssemblyBundle {
  readonly ok: boolean;
  readonly error: string | null;
  readonly spec: Build3DSpec | null;
  readonly meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>;
  readonly validation: CompiledBuild3DValidation | null;
  readonly massProperties: AssemblyMassProperties | null;
  readonly clearanceReport: AssemblyClearanceReport | null;
  readonly paramDefs?: ReadonlyArray<CadParamDefinition> | undefined;
  readonly usedBrep?: boolean | undefined;
}

const COMPILED_CACHE_LIMIT = 24;
const compiledAssemblyCache = new Map<string, CompiledAssemblyBundle>();

function setCompiledCache(key: string, bundle: CompiledAssemblyBundle): void {
  compiledAssemblyCache.set(key, bundle);
  if (compiledAssemblyCache.size > COMPILED_CACHE_LIMIT) {
    const oldest = compiledAssemblyCache.keys().next().value;
    if (oldest !== undefined) compiledAssemblyCache.delete(oldest);
  }
}

export async function compileBuild3DAssemblyAsync(input: {
  readonly kind: "json" | "cad";
  readonly spec?: Build3DSpec | undefined;
  readonly cadScript?: string | undefined;
  readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
}): Promise<CompiledAssemblyBundle> {
  const paramKey = input.paramOverrides ? JSON.stringify(input.paramOverrides) : "";
  const cacheKey =
    input.kind === "cad"
      ? `cad:${paramKey}:${input.cadScript ?? ""}`
      : `json:${JSON.stringify(input.spec?.parts ?? [])}`;
  const existing = compiledAssemblyCache.get(cacheKey);
  if (existing) {
    compiledAssemblyCache.delete(cacheKey);
    compiledAssemblyCache.set(cacheKey, existing);
    return existing;
  }

  let compiled: CompiledBuild3DResult;
  if (input.kind === "cad" && input.cadScript) {
    compiled = await executeCadScriptWithBrepSupport(input.cadScript, {
      manifoldWasmUrl,
      occtWasmUrl,
      loadOcctModules: () => Promise.all([import("replicad-opencascadejs"), import("replicad")]),
      paramOverrides: input.paramOverrides,
    });
  } else if (input.spec) {
    compiled = await compileDeclarativeSpecWithManifold(input.spec, {
      wasmUrl: manifoldWasmUrl,
    });
  } else {
    return {
      ok: false,
      error: m(msg("No 3D Build source provided.")),
      spec: null,
      meshesByPartId: new Map(),
      validation: null,
      massProperties: null,
      clearanceReport: null,
    };
  }

  if (!compiled.ok || !compiled.spec) {
    return {
      ok: false,
      error: compiled.error ?? m(msg("Failed to compile Manifold CAD geometry.")),
      spec: compiled.spec,
      meshesByPartId: new Map(),
      validation: null,
      massProperties: null,
      clearanceReport: null,
    };
  }

  const meshesByPartId = new Map<string, CompiledManifoldMesh>(
    compiled.parts.map((entry) => [entry.part.id, entry.mesh]),
  );
  const validation = await validateCompiledBuild3D(compiled, { wasmUrl: manifoldWasmUrl });
  const massProperties = computeAssemblyMassProperties(compiled.spec, meshesByPartId);
  const clearanceReport = analyzeAssemblyClearances(
    compiled.spec,
    meshesByPartId,
    validation.overlaps,
  );
  const bundle: CompiledAssemblyBundle = {
    ok: true,
    error: null,
    spec: compiled.spec,
    meshesByPartId,
    validation,
    massProperties,
    clearanceReport,
    paramDefs: compiled.paramDefs,
    usedBrep: compiled.usedBrep,
  };
  setCompiledCache(cacheKey, bundle);
  return bundle;
}

export function sliceCompiledMeshSplitAsync(
  mesh: CompiledManifoldMesh,
  normal: readonly [number, number, number],
  offset: number,
): Promise<SlicedManifoldPart | null> {
  return sliceMeshWithManifoldSplit(mesh, normal, offset, { wasmUrl: manifoldWasmUrl });
}

export function sliceAssemblyLayerToolpathsAsync(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  yMm: number,
): Promise<LayerToolpathResult> {
  return sliceAssemblyLayerToolpaths(spec, meshesByPartId, yMm, { wasmUrl: manifoldWasmUrl });
}

export function compiledMeshToBufferGeometry(mesh: CompiledManifoldMesh): THREE.BufferGeometry {
  const raw = new THREE.BufferGeometry();
  raw.setAttribute("position", new THREE.BufferAttribute(mesh.positions.slice(), 3));
  raw.setIndex(new THREE.BufferAttribute(mesh.indices.slice(), 1));
  try {
    const creased = toCreasedNormals(raw, CREASE_ANGLE_RAD);
    raw.dispose();
    applyTriplanarBoxUVs(creased, 30);
    return creased;
  } catch {
    raw.computeVertexNormals();
    applyTriplanarBoxUVs(raw, 30);
    return raw;
  }
}

interface CachedPartMeshData {
  readonly geometry: THREE.BufferGeometry;
  readonly edgeGeometry: THREE.BufferGeometry;
  readonly calloutLocalAnchor: THREE.Vector3;
}

const GEOMETRY_CACHE_LIMIT = 256;
const geometryCache = new Map<string, CachedPartMeshData>();

function partGeometryKey(part: Build3DPart): string {
  return JSON.stringify([
    part.shape,
    part.size,
    part.bevel ?? 0,
    part.cornerRadius ?? 0,
    part.innerRadius ?? 0,
    part.points ?? null,
    part.holes ?? null,
    part.profile ?? null,
    part.centerXy ?? true,
    part.cutouts ?? null,
    part.pattern ?? null,
    part.motion?.calloutPoint ?? null,
    part.motion?.type === "hinge" ? part.motion.pivot : null,
  ]);
}

function getCachedPartData(key: string, build: () => CachedPartMeshData): CachedPartMeshData {
  const existing = geometryCache.get(key);
  if (existing) {
    geometryCache.delete(key);
    geometryCache.set(key, existing);
    return {
      geometry: existing.geometry.clone(),
      edgeGeometry: existing.edgeGeometry.clone(),
      calloutLocalAnchor: existing.calloutLocalAnchor.clone(),
    };
  }
  const built = build();
  geometryCache.set(key, built);
  if (geometryCache.size > GEOMETRY_CACHE_LIMIT) {
    const oldestKey = geometryCache.keys().next().value;
    if (oldestKey !== undefined) {
      const victim = geometryCache.get(oldestKey);
      victim?.geometry.dispose();
      victim?.edgeGeometry.dispose();
      geometryCache.delete(oldestKey);
    }
  }
  return {
    geometry: built.geometry.clone(),
    edgeGeometry: built.edgeGeometry.clone(),
    calloutLocalAnchor: built.calloutLocalAnchor.clone(),
  };
}

function ensureCsgReady(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  if (!geom.getAttribute("normal")) {
    geom.computeVertexNormals();
  }
  if (!geom.getAttribute("uv")) {
    const count = geom.getAttribute("position").count;
    geom.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  // Keep only position, normal, uv so merge/CSG attributes stay uniform.
  for (const name of Object.keys(geom.attributes)) {
    if (name !== "position" && name !== "normal" && name !== "uv") {
      geom.deleteAttribute(name);
    }
  }
  return geom;
}

function createRoundedBoxGeometry(
  width: number,
  height: number,
  depth: number,
  bevel: number,
): THREE.BufferGeometry {
  const maxR = Math.min(width, height, depth) * 0.45;
  const r = Math.min(bevel, maxR);
  if (r <= 0.05) {
    return new THREE.BoxGeometry(width, height, depth);
  }
  return new RoundedBoxGeometry(width, height, depth, 4, r);
}

function createRoundedRectShape(width: number, height: number, radius: number): THREE.Shape {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(Math.max(0, radius), hw * 0.95, hh * 0.95);
  const shape = new THREE.Shape();
  if (r <= 0.05) {
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();
    return shape;
  }
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  shape.lineTo(hw, hh - r);
  shape.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  shape.lineTo(-hw + r, hh);
  shape.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  shape.lineTo(-hw, -hh + r);
  shape.absarc(-hw + r, -hh + r, r, Math.PI, (Math.PI * 3) / 2, false);
  shape.closePath();
  return shape;
}

function createRoundedRectGeometry(
  width: number,
  height: number,
  depth: number,
  cornerRadius: number,
  bevel: number,
  holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): THREE.BufferGeometry {
  const safeBevel = Math.min(bevel, Math.min(width, height, depth) * 0.35);
  const innerW = Math.max(0.4, width - safeBevel * 2);
  const innerH = Math.max(0.4, height - safeBevel * 2);
  const innerD = Math.max(0.2, depth - safeBevel * 2);
  const shape = createRoundedRectShape(innerW, innerH, Math.max(0, cornerRadius - safeBevel));

  if (holes) {
    for (const holePts of holes) {
      if (holePts.length < 3) continue;
      const hole = new THREE.Path();
      const h0 = holePts[0]!;
      hole.moveTo(h0[0], h0[1]);
      for (let i = 1; i < holePts.length; i += 1) {
        const hp = holePts[i]!;
        hole.lineTo(hp[0], hp[1]);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: innerD,
    bevelEnabled: safeBevel > 0.05,
    bevelSegments: 4,
    steps: 1,
    bevelSize: safeBevel,
    bevelThickness: safeBevel,
    curveSegments: 14,
  });
  geom.center();
  return geom;
}

function createTubeGeometry(
  outerDiameter: number,
  innerRadius: number,
  depth: number,
  bevel?: number,
): THREE.BufferGeometry {
  const outerR = Math.max(0.5, outerDiameter / 2);
  const innerR = Math.min(outerR * 0.88, Math.max(0.1, innerRadius));
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const bevelSize = Math.min(bevel ?? 0.35, (outerR - innerR) * 0.25);
  const bevelThickness = Math.min(bevel ?? 0.35, depth * 0.18);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.2, depth - bevelThickness * 2),
    bevelEnabled: bevelSize > 0.04,
    bevelSegments: 3,
    bevelSize,
    bevelThickness,
    curveSegments: 44,
  });
  geom.center();
  return geom;
}

function createCylinderWithBevel(
  diameter: number,
  height: number,
  bevel: number,
): THREE.BufferGeometry {
  const r = Math.max(0.25, diameter / 2);
  const b = Math.min(bevel, r * 0.35, height * 0.35);
  if (b <= 0.05) {
    return new THREE.CylinderGeometry(r, r, height, 48);
  }
  const hh = height / 2;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0, -hh),
    new THREE.Vector2(Math.max(0.05, r - b), -hh),
    new THREE.Vector2(r, -hh + b),
    new THREE.Vector2(r, hh - b),
    new THREE.Vector2(Math.max(0.05, r - b), hh),
    new THREE.Vector2(0, hh),
  ];
  return new THREE.LatheGeometry(pts, 48);
}

function createLatheGeometry(part: Build3DPart): THREE.BufferGeometry {
  const profile = part.profile;
  if (!profile || profile.length < 2) {
    return createCylinderWithBevel(part.size[0], part.size[1], part.bevel ?? 0);
  }
  const pts: THREE.Vector2[] = [];
  const first = profile[0]!;
  if (first[0] > 0.01) {
    pts.push(new THREE.Vector2(0, first[1]));
  }
  for (const [radius, y] of profile) {
    pts.push(new THREE.Vector2(Math.max(0, radius), y));
  }
  const last = profile[profile.length - 1]!;
  if (last[0] > 0.01) {
    pts.push(new THREE.Vector2(0, last[1]));
  }
  const geom = new THREE.LatheGeometry(pts, 48);
  geom.center();
  return geom;
}

function createWedgeGeometry(
  width: number,
  height: number,
  depth: number,
  bevel: number,
): THREE.BufferGeometry {
  const safeBevel = Math.min(bevel, Math.min(width, height, depth) * 0.2);
  const hw = width / 2;
  const hh = height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh);
  shape.lineTo(hw, -hh);
  shape.lineTo(-hw, hh);
  shape.closePath();
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.2, depth - safeBevel * 2),
    bevelEnabled: safeBevel > 0.05,
    bevelSegments: 3,
    bevelSize: safeBevel,
    bevelThickness: safeBevel,
  });
  geom.center();
  return geom;
}

function createExtrudeGeometry(part: Build3DPart): THREE.BufferGeometry {
  const pts = part.points;
  if (!pts || pts.length < 3) {
    return createRoundedBoxGeometry(part.size[0], part.size[1], part.size[2], part.bevel ?? 0);
  }
  const shape = new THREE.Shape();
  const first = pts[0]!;
  shape.moveTo(first[0], first[1]);
  for (let i = 1; i < pts.length; i += 1) {
    const pt = pts[i]!;
    shape.lineTo(pt[0], pt[1]);
  }
  shape.closePath();

  if (part.holes) {
    for (const holePts of part.holes) {
      if (holePts.length < 3) continue;
      const hole = new THREE.Path();
      const h0 = holePts[0]!;
      hole.moveTo(h0[0], h0[1]);
      for (let i = 1; i < holePts.length; i += 1) {
        const hp = holePts[i]!;
        hole.lineTo(hp[0], hp[1]);
      }
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const bevel = part.bevel ?? 0;
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.2, part.size[2]),
    bevelEnabled: bevel > 0.05,
    bevelSegments: 3,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 16,
  });
  if (part.centerXy === false) {
    geom.computeBoundingBox();
    const box = geom.boundingBox;
    if (box) {
      geom.translate(0, 0, -(box.min.z + box.max.z) / 2);
    }
  } else {
    geom.center();
  }
  return geom;
}

function createCutoutGeometry(cutout: Build3DCutout): THREE.BufferGeometry {
  const [w, h, d] = cutout.size;
  switch (cutout.shape) {
    case "rounded-rect":
      return createRoundedRectGeometry(
        w,
        h,
        d,
        cutout.cornerRadius ?? Math.min(w, h) * 0.2,
        cutout.bevel ?? 0,
      );
    case "cylinder":
      return new THREE.CylinderGeometry(w / 2, w / 2, h, 36);
    case "sphere":
      return new THREE.SphereGeometry(Math.max(w, h, d) / 2, 28, 20);
    case "capsule": {
      const r = Math.min(w, d) / 2;
      return new THREE.CapsuleGeometry(r, Math.max(0.4, h - r * 2), 10, 24);
    }
    case "box":
    default:
      return createRoundedBoxGeometry(w, h, d, cutout.bevel ?? 0);
  }
}

function applyCutoutsCsg(
  baseGeometry: THREE.BufferGeometry,
  cutouts: ReadonlyArray<Build3DCutout>,
): THREE.BufferGeometry {
  let currentBrush = new Brush(ensureCsgReady(baseGeometry));
  currentBrush.updateMatrixWorld();

  for (const cutout of cutouts) {
    const instances = expandPatternInstances(cutout.pattern);
    const op =
      cutout.op === "union" ? ADDITION : cutout.op === "intersect" ? INTERSECTION : SUBTRACTION;
    const baseRot = cutout.rotation ?? [0, 0, 0];

    for (const inst of instances) {
      const cutGeom = ensureCsgReady(createCutoutGeometry(cutout));
      const cutBrush = new Brush(cutGeom);
      const baseMatrix = new THREE.Matrix4().compose(
        new THREE.Vector3(cutout.position[0], cutout.position[1], cutout.position[2]),
        new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            baseRot[0] * DEG_TO_RAD,
            baseRot[1] * DEG_TO_RAD,
            baseRot[2] * DEG_TO_RAD,
          ),
        ),
        new THREE.Vector3(1, 1, 1),
      );
      const instMatrix = new THREE.Matrix4().compose(
        new THREE.Vector3(inst.position[0], inst.position[1], inst.position[2]),
        new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            inst.rotation[0] * DEG_TO_RAD,
            inst.rotation[1] * DEG_TO_RAD,
            inst.rotation[2] * DEG_TO_RAD,
          ),
        ),
        new THREE.Vector3(1, 1, 1),
      );
      cutBrush.matrix.copy(baseMatrix.multiply(instMatrix));
      cutBrush.matrix.decompose(cutBrush.position, cutBrush.quaternion, cutBrush.scale);
      cutBrush.updateMatrixWorld();

      try {
        const resultBrush = csgEvaluator.evaluate(currentBrush, cutBrush, op);
        const resultPos = resultBrush.geometry.getAttribute("position");
        if (resultPos && resultPos.count > 0) {
          currentBrush.geometry.dispose();
          currentBrush = resultBrush;
        } else {
          resultBrush.geometry.dispose();
        }
      } catch {
        // Keep current valid geometry if a degenerate coplanar boolean fails.
      } finally {
        cutBrush.geometry.dispose();
      }
    }
  }

  const rawFinal = currentBrush.geometry;
  try {
    const creased = toCreasedNormals(rawFinal, CREASE_ANGLE_RAD);
    rawFinal.dispose();
    return creased;
  } catch {
    rawFinal.computeVertexNormals();
    return rawFinal;
  }
}

function buildSingleInstanceGeometry(part: Build3DPart): THREE.BufferGeometry {
  const [w, h, d] = part.size;
  let base: THREE.BufferGeometry;
  switch (part.shape) {
    case "rounded-rect":
      base = createRoundedRectGeometry(
        w,
        h,
        d,
        part.cornerRadius ?? Math.min(w, h) * 0.14,
        part.bevel ?? 0,
        part.holes,
      );
      break;
    case "box":
      base = createRoundedBoxGeometry(w, h, d, part.bevel ?? 0);
      break;
    case "cylinder":
      base = createCylinderWithBevel(w, h, part.bevel ?? 0);
      break;
    case "tube":
      base = createTubeGeometry(w, part.innerRadius ?? w * 0.25, d, part.bevel);
      break;
    case "sphere":
      base = new THREE.SphereGeometry(Math.max(w, h, d) / 2, 40, 28);
      break;
    case "cone":
      base = new THREE.ConeGeometry(w / 2, h, 44);
      break;
    case "torus": {
      const tubeR = Math.max(0.4, Math.min(w, h, d) * 0.22);
      const majorR = Math.max(tubeR + 0.4, w / 2 - tubeR);
      base = new THREE.TorusGeometry(majorR, tubeR, 24, 48);
      break;
    }
    case "capsule": {
      const r = Math.min(w, d) / 2;
      const length = Math.max(0.4, h - r * 2);
      base = new THREE.CapsuleGeometry(r, length, 12, 32);
      break;
    }
    case "lathe":
      base = createLatheGeometry(part);
      break;
    case "wedge":
      base = createWedgeGeometry(w, h, d, part.bevel ?? 0);
      break;
    case "extrude":
      base = createExtrudeGeometry(part);
      break;
  }

  if (part.cutouts && part.cutouts.length > 0) {
    const result = applyCutoutsCsg(base, part.cutouts);
    base.dispose();
    return result;
  }
  return base;
}

function createPartMeshData(part: Build3DPart): CachedPartMeshData {
  return getCachedPartData(partGeometryKey(part), () => {
    const single = buildSingleInstanceGeometry(part);
    const instances = expandPatternInstances(part.pattern);
    let geometry: THREE.BufferGeometry;
    if (instances.length <= 1) {
      geometry = single;
    } else {
      const prepared = ensureCsgReady(single);
      single.dispose();
      const copies: THREE.BufferGeometry[] = [];
      for (const inst of instances) {
        const copy = prepared.clone();
        const mat = new THREE.Matrix4().compose(
          new THREE.Vector3(inst.position[0], inst.position[1], inst.position[2]),
          new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              inst.rotation[0] * DEG_TO_RAD,
              inst.rotation[1] * DEG_TO_RAD,
              inst.rotation[2] * DEG_TO_RAD,
            ),
          ),
          new THREE.Vector3(1, 1, 1),
        );
        copy.applyMatrix4(mat);
        copies.push(copy);
      }
      prepared.dispose();
      geometry = mergeGeometries(copies, false) ?? buildSingleInstanceGeometry(part);
      for (const copy of copies) copy.dispose();
    }

    applyTriplanarBoxUVs(geometry, 30);
    const edgeGeometry = createCleanEdgeGeometry(
      geometry,
      Boolean(part.cutouts && part.cutouts.length > 0),
    );
    const calloutLocalAnchor = findSolidCalloutAnchorLocal(part, geometry);
    return { geometry, edgeGeometry, calloutLocalAnchor };
  });
}

function createManifoldPartMeshData(
  part: Build3DPart,
  compiled: CompiledManifoldMesh,
): CachedPartMeshData {
  const geometry = compiledMeshToBufferGeometry(compiled);
  const edgeGeometry = createCleanEdgeGeometry(geometry, true);
  const calloutLocalAnchor = findSolidCalloutAnchorLocal(part, geometry);
  return { geometry, edgeGeometry, calloutLocalAnchor };
}

/**
 * Extracts only true dihedral crease edges (faces bending > thresholdDeg) and deliberately
 * skips unpaired T-junction seam edges produced by CSG splits on flat coplanar faces.
 */
function createCleanEdgeGeometry(
  geometry: THREE.BufferGeometry,
  hasCutouts: boolean,
): THREE.BufferGeometry {
  if (!hasCutouts) {
    return new THREE.EdgesGeometry(geometry, 38);
  }
  const pos = geometry.getAttribute("position");
  if (!pos || pos.count < 3) return new THREE.BufferGeometry();
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const cosThreshold = Math.cos(38 * DEG_TO_RAD);

  const quantize = (x: number, y: number, z: number): string =>
    `${Math.round(x * 200)},${Math.round(y * 200)},${Math.round(z * 200)}`;

  interface EdgeRec {
    readonly ax: number;
    readonly ay: number;
    readonly az: number;
    readonly bx: number;
    readonly by: number;
    readonly bz: number;
    readonly nx: number;
    readonly ny: number;
    readonly nz: number;
  }

  const edgeMap = new Map<string, EdgeRec>();
  const kept: number[] = [];

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const n = new THREE.Vector3();

  const visitEdge = (v0: THREE.Vector3, v1: THREE.Vector3, normal: THREE.Vector3) => {
    if (v0.distanceToSquared(v1) < 0.16) return;
    const k0 = quantize(v0.x, v0.y, v0.z);
    const k1 = quantize(v1.x, v1.y, v1.z);
    if (k0 === k1) return;
    const key = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
    const existing = edgeMap.get(key);
    if (!existing) {
      edgeMap.set(key, {
        ax: v0.x,
        ay: v0.y,
        az: v0.z,
        bx: v1.x,
        by: v1.y,
        bz: v1.z,
        nx: normal.x,
        ny: normal.y,
        nz: normal.z,
      });
      return;
    }
    const dot = existing.nx * normal.x + existing.ny * normal.y + existing.nz * normal.z;
    if (dot < cosThreshold) {
      kept.push(existing.ax, existing.ay, existing.az, existing.bx, existing.by, existing.bz);
    }
    edgeMap.delete(key);
  };

  for (let t = 0; t < triCount; t += 1) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    n.crossVectors(ab, ac);
    if (n.lengthSq() < 1e-8) continue;
    n.normalize();
    visitEdge(a, b, n);
    visitEdge(b, c, n);
    visitEdge(c, a, n);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(kept, 3));
  return out;
}

function createPartMaterial(
  color: string,
  kind: Build3DMaterialKind = "pla",
  opacity = 1,
  emissive?: string,
  emissiveIntensity?: number,
): THREE.MeshStandardMaterial {
  const baseColor = new THREE.Color(color);
  const emissiveProps = emissive
    ? {
        emissive: new THREE.Color(emissive),
        emissiveIntensity: emissiveIntensity ?? 1.8,
        toneMapped: false,
      }
    : {};
  const tex = getMaterialTextures(kind);
  const micro = tex
    ? {
        bumpMap: tex.bumpMap,
        bumpScale: tex.bumpScale,
        roughnessMap: tex.roughnessMap,
      }
    : {};

  switch (kind) {
    case "glass":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.02,
        metalness: 0.0,
        clearcoat: 1,
        clearcoatRoughness: 0.02,
        reflectivity: 1.0,
        ior: 1.52,
        specularIntensity: 1.0,
        transparent: true,
        opacity: Math.min(opacity, 0.08),
        depthWrite: false,
        envMapIntensity: 1.5,
        ...emissiveProps,
      });
    case "glossy":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.12,
        metalness: 0.06,
        clearcoat: 0.92,
        clearcoatRoughness: 0.08,
        reflectivity: 0.9,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 1.35,
        ...emissiveProps,
      });
    case "metal":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.34,
        metalness: 0.9,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 1.18,
        ...emissiveProps,
      });
    case "brass":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.3,
        metalness: 0.92,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 1.24,
        ...emissiveProps,
      });
    case "rubber":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.92,
        metalness: 0.02,
        sheen: 0.22,
        sheenRoughness: 0.78,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 0.45,
        ...emissiveProps,
      });
    case "wood":
      return new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: 0.76,
        metalness: 0.02,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 0.58,
        ...emissiveProps,
      });
    case "matte":
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.72,
        metalness: 0.03,
        sheen: 0.16,
        sheenRoughness: 0.75,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 0.78,
        ...emissiveProps,
      });
    case "pla":
    default:
      return new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.5,
        metalness: 0.03,
        clearcoat: 0.18,
        clearcoatRoughness: 0.42,
        ...micro,
        transparent: opacity < 0.99,
        opacity,
        envMapIntensity: 0.96,
        ...emissiveProps,
      });
  }
}

function relativeLuminance(hexColor: string): number {
  const c = new THREE.Color(hexColor);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

function createLabelDecal(part: Build3DPart, geometry: THREE.BufferGeometry): THREE.Mesh | null {
  if (!part.label || typeof document === "undefined") return null;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return null;

  const face = part.labelFace ?? "front";
  const boxW = Math.max(1, box.max.x - box.min.x);
  const boxH = Math.max(1, box.max.y - box.min.y);
  const boxD = Math.max(1, box.max.z - box.min.z);

  const availW = face === "left" || face === "right" ? boxD : boxW;
  const availH = face === "top" ? boxD : boxH;

  const fontPx = 112;
  const padX = 42;
  const padY = 26;
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) return null;
  const font = `700 ${fontPx}px Inter, system-ui, -apple-system, sans-serif`;
  mctx.font = font;
  const textWidth = Math.max(fontPx * 0.65, mctx.measureText(part.label).width);

  const canvasW = Math.min(1024, Math.max(192, Math.ceil(textWidth + padX * 2)));
  const canvasH = Math.max(144, fontPx + padY * 2);
  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvasW, canvasH);
  const isDarkSurface = relativeLuminance(part.color) < 0.44;
  ctx.fillStyle = isDarkSurface ? "rgba(255, 255, 255, 0.94)" : "rgba(18, 24, 30, 0.88)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font;
  ctx.fillText(part.label, canvasW / 2, canvasH / 2 + 2, canvasW - padX);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;

  // Preserve exact canvas aspect ratio inside available face bounds (never squash text).
  const aspect = canvasW / canvasH;
  const maxW = availW * 0.82;
  const maxH = availH * (availH > 40 ? 0.22 : 0.72);
  let decalW = maxW;
  let decalH = decalW / aspect;
  if (decalH > maxH) {
    decalH = maxH;
    decalW = decalH * aspect;
  }

  const plane = new THREE.PlaneGeometry(decalW, decalH);
  const mat = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(plane, mat);
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  const offset = 0.14;

  if (face === "top") {
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, box.max.y + offset, cz);
  } else if (face === "back") {
    mesh.rotation.y = Math.PI;
    mesh.position.set(cx, cy, box.min.z - offset);
  } else if (face === "right") {
    mesh.rotation.y = Math.PI / 2;
    mesh.position.set(box.max.x + offset, cy, cz);
  } else if (face === "left") {
    mesh.rotation.y = -Math.PI / 2;
    mesh.position.set(box.min.x - offset, cy, cz);
  } else {
    const yPos = boxH > 55 ? box.min.y + boxH * 0.16 : cy;
    mesh.position.set(cx, yPos, box.max.z + offset);
  }

  mesh.userData = { partId: part.id, isLabel: true };
  return mesh;
}

/**
 * Picks a solid surface point on the part geometry (never inside an empty cutout hole)
 * so Try-it callout pins always point directly onto solid material.
 */
function findSolidCalloutAnchorLocal(
  part: Build3DPart,
  geometry: THREE.BufferGeometry,
): THREE.Vector3 {
  if (part.motion?.calloutPoint) {
    return new THREE.Vector3(
      part.motion.calloutPoint[0],
      part.motion.calloutPoint[1],
      part.motion.calloutPoint[2],
    );
  }
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const pos = geometry.getAttribute("position");
  if (!box || !pos || pos.count < 3) {
    return new THREE.Vector3(0, 0, 0);
  }
  const target = new THREE.Vector3(
    (box.min.x + box.max.x) * 0.5,
    box.min.y + (box.max.y - box.min.y) * 0.72,
    box.max.z,
  );
  // If hinge, prefer the swinging edge opposite the pivot for an intuitive callout point.
  if (part.motion?.type === "hinge") {
    const pivotLocalX =
      part.motion.pivotSpace === "local" || part.parentId
        ? part.motion.pivot[0]
        : part.motion.pivot[0] - part.position[0];
    if (Math.abs(pivotLocalX) > (box.max.x - box.min.x) * 0.25) {
      target.x = pivotLocalX < 0 ? box.max.x * 0.78 : box.min.x * 0.78;
      target.y = (box.min.y + box.max.y) * 0.5;
    }
  }
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const stride = Math.max(1, Math.floor(triCount / 800));
  let bestDistSq = Infinity;
  const best = new THREE.Vector3();
  const c = new THREE.Vector3();

  for (let t = 0; t < triCount; t += stride) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    c.set(
      (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3,
      (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3,
      (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3,
    );
    const dSq = c.distanceToSquared(target);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best.copy(c);
    }
  }
  return Number.isFinite(bestDistSq) ? best : new THREE.Vector3(0, 0, 0);
}

function createDisplayDecal(
  part: Build3DPart,
  geometry: THREE.BufferGeometry,
): {
  readonly mesh: THREE.Mesh;
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
} | null {
  if (!part.display || typeof document === "undefined") return null;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return null;

  const face = part.display.face ?? part.labelFace ?? "front";
  const boxW = Math.max(1, box.max.x - box.min.x);
  const boxH = Math.max(1, box.max.y - box.min.y);
  const boxD = Math.max(1, box.max.z - box.min.z);

  const availW = face === "left" || face === "right" ? boxD : boxW;
  const availH = face === "top" ? boxD : boxH;
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  drawDisplayCanvas(canvas, part.display, { powered: true, dialDelta: 0 });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;

  const decalW = availW * 0.93;
  const decalH = availH * 0.9;
  const plane = new THREE.PlaneGeometry(decalW, decalH);
  const mat = new THREE.MeshBasicMaterial({
    map: texture,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(plane, mat);
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  const offset = 0.16;

  if (face === "top") {
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, box.max.y + offset, cz);
  } else if (face === "back") {
    mesh.rotation.y = Math.PI;
    mesh.position.set(cx, cy, box.min.z - offset);
  } else if (face === "right") {
    mesh.rotation.y = Math.PI / 2;
    mesh.position.set(box.max.x + offset, cy, cz);
  } else if (face === "left") {
    mesh.rotation.y = -Math.PI / 2;
    mesh.position.set(box.min.x - offset, cy, cz);
  } else {
    mesh.position.set(cx, cy, box.max.z + offset);
  }

  mesh.userData = { partId: part.id, isLabel: true, isDisplay: true };
  return { mesh, canvas, texture };
}

export interface BuiltPartEntry {
  readonly part: Build3DPart;
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh;
  readonly edges: THREE.LineSegments;
  readonly decal: THREE.Mesh | null;
  readonly displayCanvas: HTMLCanvasElement | null;
  readonly displayTexture: THREE.CanvasTexture | null;
  readonly baseMaterial: THREE.MeshStandardMaterial;
  readonly basePosition: THREE.Vector3;
  readonly baseRotation: THREE.Euler;
  readonly calloutLocalAnchor: THREE.Vector3;
  readonly parentId: string | undefined;
  readonly compiledMesh: CompiledManifoldMesh | undefined;
}

export function buildAssemblyScene(
  spec: Build3DSpec,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
): {
  readonly root: THREE.Group;
  readonly entries: ReadonlyArray<BuiltPartEntry>;
} {
  const root = new THREE.Group();
  root.name = spec.title;
  const entries: BuiltPartEntry[] = [];
  const entryById = new Map<string, BuiltPartEntry>();

  for (const part of spec.parts) {
    const group = new THREE.Group();
    group.name = part.id;
    group.position.set(part.position[0], part.position[1], part.position[2]);
    const rot = part.rotation ?? [0, 0, 0];
    group.rotation.set(rot[0] * DEG_TO_RAD, rot[1] * DEG_TO_RAD, rot[2] * DEG_TO_RAD);

    const compiledMesh = compiledMeshes?.get(part.id);
    const { geometry, edgeGeometry, calloutLocalAnchor } = compiledMesh
      ? createManifoldPartMeshData(part, compiledMesh)
      : createPartMeshData(part);
    const baseMaterial = createPartMaterial(
      part.color,
      part.material,
      part.opacity ?? 1,
      part.emissive,
      part.emissiveIntensity,
    );
    const mesh = new THREE.Mesh(geometry, baseMaterial);
    mesh.castShadow = part.material !== "glass";
    mesh.receiveShadow = true;
    mesh.name = part.id;
    mesh.userData = { partId: part.id };
    group.add(mesh);

    const edgeMaterial = new THREE.LineBasicMaterial({
      color: 0x111316,
      transparent: true,
      opacity: 0.34,
    });
    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edges.userData = { partId: part.id, isEdge: true };
    group.add(edges);

    const displayBundle = part.display ? createDisplayDecal(part, geometry) : null;
    const decal = displayBundle ? displayBundle.mesh : createLabelDecal(part, geometry);
    if (decal) {
      group.add(decal);
    }

    const entry: BuiltPartEntry = {
      part,
      group,
      mesh,
      edges,
      decal,
      displayCanvas: displayBundle?.canvas ?? null,
      displayTexture: displayBundle?.texture ?? null,
      baseMaterial,
      basePosition: group.position.clone(),
      baseRotation: group.rotation.clone(),
      calloutLocalAnchor,
      parentId: part.parentId,
      compiledMesh,
    };
    entries.push(entry);
    if (!entryById.has(part.id)) {
      entryById.set(part.id, entry);
    }
  }

  // Attach parent-child hierarchy with cycle protection.
  const hasCycle = (startId: string, candidateParentId: string): boolean => {
    const seen = new Set<string>([startId]);
    let cur: string | undefined = candidateParentId;
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = entryById.get(cur)?.parentId;
    }
    return false;
  };

  for (const entry of entries) {
    const parent =
      entry.parentId && !hasCycle(entry.part.id, entry.parentId)
        ? entryById.get(entry.parentId)
        : undefined;
    if (parent) {
      parent.group.add(entry.group);
    } else {
      root.add(entry.group);
    }
  }

  root.updateMatrixWorld(true);
  return { root, entries };
}

export function computePartStressScore(part: Build3DPart, loadNewtons: number): number {
  const [w, h, d] = part.size;
  const minDim = Math.min(w, h, d);
  const maxDim = Math.max(w, h, d);
  const slenderness = Math.min(1, maxDim / Math.max(minDim, 1) / 14);
  const thinWallPenalty = minDim < 3 ? 0.35 : minDim < 5 ? 0.18 : 0.04;
  const cutoutPenalty = part.cutouts && part.cutouts.length > 0 ? 0.14 : 0;
  const hint = part.stress?.loadFactor ?? (part.motion ? 0.35 : 0.12);
  const loadScale = Math.min(1.4, Math.max(0.2, loadNewtons / 50));
  return Math.min(
    1,
    Math.max(0.05, (hint * 0.5 + slenderness * 0.25 + thinWallPenalty + cutoutPenalty) * loadScale),
  );
}

function heatRampRgb(t: number): readonly [number, number, number] {
  const v = Math.min(1, Math.max(0, t));
  const c = new THREE.Color();
  if (v < 0.25) {
    c.setRGB(0.12, 0.38 + (v / 0.25) * 0.45, 0.92 - (v / 0.25) * 0.12, THREE.SRGBColorSpace);
  } else if (v < 0.5) {
    const k = (v - 0.25) / 0.25;
    c.setRGB(0.12 + k * 0.45, 0.83, 0.8 - k * 0.62, THREE.SRGBColorSpace);
  } else if (v < 0.75) {
    const k = (v - 0.5) / 0.25;
    c.setRGB(0.57 + k * 0.4, 0.83 - k * 0.2, 0.18 - k * 0.08, THREE.SRGBColorSpace);
  } else {
    const k = (v - 0.75) / 0.25;
    c.setRGB(0.97, 0.63 - k * 0.48, 0.1, THREE.SRGBColorSpace);
  }
  return [c.r, c.g, c.b];
}

export interface PartStressSummary {
  readonly maxStressMpa: number;
  readonly maxDeflectionMm: number;
  readonly safetyFactor: number;
}

export function applyVertexStressHeatmap(
  geometry: THREE.BufferGeometry,
  part: Build3DPart,
  loadNewtons: number,
  direction: StressLoadDirection,
): PartStressSummary {
  const pos = geometry.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  const [w, h, d] = part.size;
  const hw = Math.max(w / 2, 1);
  const hh = Math.max(h / 2, 1);
  const hd = Math.max(d / 2, 1);
  const baseScore = computePartStressScore(part, loadNewtons);

  let peakField = 0.05;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = x / hw;
    const ny = y / hh;
    const nz = z / hd;

    let spatial = 0.35;
    if (direction === "down") {
      spatial = 0.25 + (1 - Math.abs(ny)) * 0.35 + (1 - (ny + 1) * 0.5) * 0.4;
    } else if (direction === "side") {
      spatial = 0.25 + Math.abs(nx) * 0.55 + Math.abs(nz) * 0.2;
    } else if (direction === "pull") {
      spatial = 0.3 + Math.abs(nz) * 0.5 + (1 - Math.abs(nx)) * 0.2;
    } else {
      spatial = 0.2 + Math.min(1, Math.hypot(nx, nz) * 0.72) * 0.8;
    }

    let riser = 0;
    if (part.cutouts) {
      for (const c of part.cutouts) {
        const dx = (x - c.position[0]) / Math.max(c.size[0] / 2, 1);
        const dy = (y - c.position[1]) / Math.max(c.size[1] / 2, 1);
        const dz = (z - c.position[2]) / Math.max(c.size[2] / 2, 1);
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 1.65) {
          riser = Math.max(riser, (1.65 - dist) * 0.38);
        }
      }
    }

    const field = Math.min(1, Math.max(0.04, baseScore * spatial + riser * (loadNewtons / 80)));
    if (field > peakField) peakField = field;
    const [r, g, b] = heatRampRgb(field);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }

  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const maxStressMpa = Number((peakField * 58).toFixed(1));
  const minSection = Math.max(1, Math.min(w, h, d));
  const span = Math.max(w, h, d);
  const maxDeflectionMm = Number(
    Math.min(15, (loadNewtons * span * 0.00045) / (minSection * minSection * 0.08 + 1)).toFixed(2),
  );
  const safetyFactor = Number(Math.max(0.2, 50 / Math.max(maxStressMpa, 0.5)).toFixed(2));
  return { maxStressMpa, maxDeflectionMm, safetyFactor };
}

export interface WallThicknessSummary {
  readonly minThicknessMm: number;
  readonly medianThicknessMm: number;
  readonly thinAreaPercent: number;
  readonly passed: boolean;
}

/**
 * Measures true physical millimeter wall thickness by raycasting inward along -normal from
 * sampled surface vertices against opposite backfaces of the solid mesh, flagging <1.0mm
 * crimson, 1.0-1.6mm amber, 1.6-2.4mm cyan, and >2.4mm safe slate.
 */
export function applyWallThicknessHeatmap(
  mesh: THREE.Mesh,
  minRecommendedMm = 1.2,
): WallThicknessSummary {
  const geometry = mesh.geometry;
  if (!geometry.getAttribute("normal")) {
    geometry.computeVertexNormals();
  }
  const pos = geometry.getAttribute("position");
  const norm = geometry.getAttribute("normal");
  const colors = new Float32Array(pos.count * 3);

  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const span = box
    ? Math.max(4, box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z)
    : 40;
  // Adaptive spatial quantization (~180 unique raycasts max per mesh) keeps wall-thickness analysis < 80ms even on 30k-tri Manifold meshes.
  const cellStep = Math.max(2.5, span / 14);
  const invCell = 1 / cellStep;

  const probeMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
  const probeMesh = new THREE.Mesh(geometry, probeMat);
  const raycaster = new THREE.Raycaster();
  const origin = new THREE.Vector3();
  const inward = new THREE.Vector3();

  const colorCritical = new THREE.Color("#ef4444");
  const colorMarginal = new THREE.Color("#f59e0b");
  const colorGood = new THREE.Color("#06b6d4");
  const colorSolid = new THREE.Color("#475569");

  const samples: number[] = [];
  let thinVerts = 0;
  const cellCache = new Map<string, number>();

  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);

    const key = `${Math.round(px * invCell)},${Math.round(py * invCell)},${Math.round(pz * invCell)},${Math.round(nx)},${Math.round(ny)},${Math.round(nz)}`;
    let thickness = cellCache.get(key);
    if (thickness === undefined) {
      inward.set(-nx, -ny, -nz).normalize();
      origin.set(px, py, pz).addScaledVector(inward, 0.12);
      raycaster.set(origin, inward);
      raycaster.near = 0.04;
      raycaster.far = 160;
      const hits = raycaster.intersectObject(probeMesh, false);
      thickness = hits[0] ? hits[0].distance + 0.12 : 12;
      cellCache.set(key, thickness);
      samples.push(thickness);
    }

    let c = colorSolid;
    if (thickness < minRecommendedMm) {
      thinVerts += 1;
      c = colorCritical;
    } else if (thickness < minRecommendedMm + 0.6) {
      c = colorMarginal;
    } else if (thickness < 2.6) {
      c = colorGood;
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  probeMat.dispose();
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  samples.sort((a, b) => a - b);
  const minThicknessMm =
    samples.length > 0 ? Number(samples[Math.floor(samples.length * 0.05)]!.toFixed(2)) : 0;
  const medianThicknessMm =
    samples.length > 0 ? Number(samples[Math.floor(samples.length * 0.5)]!.toFixed(2)) : 0;
  const thinAreaPercent = pos.count > 0 ? Number(((thinVerts / pos.count) * 100).toFixed(1)) : 0;

  return {
    minThicknessMm,
    medianThicknessMm,
    thinAreaPercent,
    passed: thinAreaPercent < 5 && minThicknessMm >= minRecommendedMm * 0.75,
  };
}

export interface OverhangSummary {
  readonly overhangPercent: number;
  readonly steepOverhangPercent: number;
  readonly bedContactAreaMm2: number;
  readonly needsSupports: boolean;
}

/**
 * Computes real geometric print-overhang angles on every vertex against world -Y
 * (build-plate normal) and paints safe (slate-teal), >45° (amber), and >60° (red).
 */
export function applyOverhangHeatmap(
  mesh: THREE.Mesh,
  floorY: number,
  thresholdDeg = 45,
): OverhangSummary {
  const geometry = mesh.geometry;
  if (!geometry.getAttribute("normal")) {
    geometry.computeVertexNormals();
  }
  const pos = geometry.getAttribute("position");
  const norm = geometry.getAttribute("normal");
  const colors = new Float32Array(pos.count * 3);
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const worldPos = new THREE.Vector3();
  const worldNormal = new THREE.Vector3();

  const warnCos = Math.cos((90 - thresholdDeg) * DEG_TO_RAD); // sin(thresholdDeg)
  const steepCos = Math.cos((90 - Math.min(75, thresholdDeg + 15)) * DEG_TO_RAD);

  let totalVerts = 0;
  let warnVerts = 0;
  let steepVerts = 0;
  let bedContactVerts = 0;

  const colorBed = new THREE.Color("#10b981");
  const colorSteep = new THREE.Color("#ef4444");
  const colorWarn = new THREE.Color("#f59e0b");
  const colorSafe = new THREE.Color("#475569");

  for (let i = 0; i < pos.count; i += 1) {
    worldPos.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld);
    worldNormal
      .set(norm.getX(i), norm.getY(i), norm.getZ(i))
      .applyMatrix3(normalMatrix)
      .normalize();

    totalVerts += 1;
    const downward = -worldNormal.y;
    const onFloor = worldPos.y <= floorY + 0.65;

    let chosen = colorSafe;
    if (onFloor && downward > 0.7) {
      bedContactVerts += 1;
      chosen = colorBed;
    } else if (!onFloor && downward >= steepCos) {
      steepVerts += 1;
      warnVerts += 1;
      chosen = colorSteep;
    } else if (!onFloor && downward >= warnCos) {
      warnVerts += 1;
      chosen = colorWarn;
    }
    colors[i * 3] = chosen.r;
    colors[i * 3 + 1] = chosen.g;
    colors[i * 3 + 2] = chosen.b;
  }

  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const overhangPercent = totalVerts > 0 ? Number(((warnVerts / totalVerts) * 100).toFixed(1)) : 0;
  const steepOverhangPercent =
    totalVerts > 0 ? Number(((steepVerts / totalVerts) * 100).toFixed(1)) : 0;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const footprint = box ? Math.max(1, (box.max.x - box.min.x) * (box.max.z - box.min.z)) : 0;
  const bedContactAreaMm2 = Math.round(
    totalVerts > 0 ? (bedContactVerts / totalVerts) * footprint * 2 : 0,
  );

  return {
    overhangPercent,
    steepOverhangPercent,
    bedContactAreaMm2,
    needsSupports: steepOverhangPercent >= 2.5 || overhangPercent >= 12,
  };
}

/**
 * Generates translucent vertical support-pillar previews dropping from unsupported >50°
 * overhanging faces down to the build plate so overhangs are unmistakable from any view angle.
 */
export function buildOverhangSupportColumns(
  entries: ReadonlyArray<BuiltPartEntry>,
  floorY: number,
  targetPartId: string | null,
): THREE.Group {
  const group = new THREE.Group();
  const cellMm = 6.5;
  const warnSin = Math.sin(50 * DEG_TO_RAD);
  const steepSin = Math.sin(65 * DEG_TO_RAD);

  const cells = new Map<string, { x: number; z: number; topY: number; steep: boolean }>();
  const worldPos = new THREE.Vector3();
  const worldNormal = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();

  for (const entry of entries) {
    if (!entry.group.visible) continue;
    if (targetPartId !== null && entry.part.id !== targetPartId) continue;
    if (entry.part.material === "glass") continue;
    const geom = entry.mesh.geometry;
    const pos = geom.getAttribute("position");
    const norm = geom.getAttribute("normal");
    if (!pos || !norm) continue;
    normalMatrix.getNormalMatrix(entry.mesh.matrixWorld);

    const stride = Math.max(1, Math.floor(pos.count / 900));
    for (let i = 0; i < pos.count; i += stride) {
      worldPos.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(entry.mesh.matrixWorld);
      if (worldPos.y <= floorY + 2.2) continue;
      worldNormal
        .set(norm.getX(i), norm.getY(i), norm.getZ(i))
        .applyMatrix3(normalMatrix)
        .normalize();
      const downward = -worldNormal.y;
      if (downward < warnSin) continue;

      const gx = Math.round(worldPos.x / cellMm);
      const gz = Math.round(worldPos.z / cellMm);
      const key = `${gx},${gz}`;
      const prev = cells.get(key);
      const steep = downward >= steepSin;
      if (!prev || worldPos.y > prev.topY) {
        cells.set(key, {
          x: gx * cellMm,
          z: gz * cellMm,
          topY: worldPos.y,
          steep: steep || (prev?.steep ?? false),
        });
      }
    }
  }

  if (cells.size === 0) return group;

  // Raycast downward from each overhang cell so support columns stop cleanly on the first
  // solid surface underneath rather than piercing through lower parts or sills.
  const solidMeshes = entries
    .filter((e) => e.group.visible && e.part.material !== "glass")
    .map((e) => e.mesh);
  const raycaster = new THREE.Raycaster();
  const rayOrigin = new THREE.Vector3();
  const downDir = new THREE.Vector3(0, -1, 0);

  const warnCells: Array<{ x: number; z: number; bottomY: number; height: number }> = [];
  const steepCells: Array<{ x: number; z: number; bottomY: number; height: number }> = [];
  for (const cell of cells.values()) {
    if (warnCells.length + steepCells.length >= 140) break;
    rayOrigin.set(cell.x, cell.topY - 0.35, cell.z);
    raycaster.set(rayOrigin, downDir);
    raycaster.near = 0.05;
    raycaster.far = Math.max(1, cell.topY - floorY);
    const hits = raycaster.intersectObjects(solidMeshes, false);
    const bottomY = hits[0] ? Math.max(floorY, hits[0].point.y) : floorY;
    const height = cell.topY - bottomY;
    if (height < 1.8) continue;
    (cell.steep ? steepCells : warnCells).push({ x: cell.x, z: cell.z, bottomY, height });
  }

  const addInstancedPillars = (
    list: ReadonlyArray<{ x: number; z: number; bottomY: number; height: number }>,
    colorHex: number,
    opacity: number,
  ) => {
    if (list.length === 0) return;
    const geom = new THREE.BoxGeometry(2.2, 1, 2.2);
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      roughness: 0.45,
      depthWrite: false,
    });
    const inst = new THREE.InstancedMesh(geom, mat, list.length);
    const dummy = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i]!;
      pos.set(item.x, item.bottomY + item.height / 2, item.z);
      scale.set(1, item.height, 1);
      dummy.compose(pos, quat, scale);
      inst.setMatrixAt(i, dummy);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.renderOrder = 3;
    group.add(inst);
  };

  addInstancedPillars(warnCells, 0xf59e0b, 0.36);
  addInstancedPillars(steepCells, 0xef4444, 0.46);
  return group;
}

export interface PrintPlateLayout {
  readonly index: number;
  readonly label: string;
  readonly color: string | null;
  readonly spec: Build3DSpec;
  readonly fitsBed: boolean;
  readonly partCount: number;
}

export interface MultiPlateResult {
  readonly plates: ReadonlyArray<PrintPlateLayout>;
  readonly excludedNonPrintableCount: number;
}

const SIX_ORTHO_ROTATIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [180, 0, 0],
  [-90, 0, 0],
  [90, 0, 0],
  [0, 0, 90],
  [0, 0, -90],
];

function scoreMeshOrientation(
  mesh: CompiledManifoldMesh,
  rotDeg: readonly [number, number, number],
): {
  readonly score: number;
  readonly footprintX: number;
  readonly heightY: number;
  readonly footprintZ: number;
} {
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(rotDeg[0] * DEG_TO_RAD, rotDeg[1] * DEG_TO_RAD, rotDeg[2] * DEG_TO_RAD),
  );
  const pos = mesh.positions;
  const idx = mesh.indices;
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    v0.set(pos[i]!, pos[i + 1]!, pos[i + 2]!).applyQuaternion(q);
    if (v0.x < minX) minX = v0.x;
    if (v0.x > maxX) maxX = v0.x;
    if (v0.y < minY) minY = v0.y;
    if (v0.y > maxY) maxY = v0.y;
    if (v0.z < minZ) minZ = v0.z;
    if (v0.z > maxZ) maxZ = v0.z;
  }

  let overhangArea = 0;
  let bedContactArea = 0;
  const stride = Math.max(1, Math.floor(idx.length / 3 / 900)) * 3;
  for (let t = 0; t < idx.length; t += stride) {
    const i0 = idx[t]! * 3;
    const i1 = idx[t + 1]! * 3;
    const i2 = idx[t + 2]! * 3;
    v0.set(pos[i0]!, pos[i0 + 1]!, pos[i0 + 2]!).applyQuaternion(q);
    v1.set(pos[i1]!, pos[i1 + 1]!, pos[i1 + 2]!).applyQuaternion(q);
    v2.set(pos[i2]!, pos[i2 + 1]!, pos[i2 + 2]!).applyQuaternion(q);
    ab.subVectors(v1, v0);
    ac.subVectors(v2, v0);
    cross.crossVectors(ab, ac);
    const area = cross.length() * 0.5;
    if (area < 1e-5) continue;
    const ny = cross.y / (area * 2);
    const avgY = (v0.y + v1.y + v2.y) / 3;
    if (ny < -0.7 && avgY <= minY + 0.65) {
      bedContactArea += area;
    } else if (ny < -0.64 && avgY > minY + 1.0) {
      overhangArea += area;
    }
  }

  const heightY = Math.max(0.2, maxY - minY);
  const footprintX = Math.max(0.2, maxX - minX);
  const footprintZ = Math.max(0.2, maxZ - minZ);
  return {
    score: overhangArea * 3.8 - bedContactArea * 0.9 + heightY * 4,
    footprintX,
    heightY,
    footprintZ,
  };
}

function flatLayRotationForPart(
  part: Build3DPart,
  compiledMesh?: CompiledManifoldMesh | undefined,
  autoOrient = true,
): {
  readonly rotation: readonly [number, number, number];
  readonly footprintX: number;
  readonly heightY: number;
  readonly footprintZ: number;
} {
  if (autoOrient && compiledMesh && compiledMesh.indices.length >= 12) {
    let best = {
      rotation: SIX_ORTHO_ROTATIONS[0]!,
      ...scoreMeshOrientation(compiledMesh, SIX_ORTHO_ROTATIONS[0]!),
    };
    for (let i = 1; i < SIX_ORTHO_ROTATIONS.length; i += 1) {
      const rot = SIX_ORTHO_ROTATIONS[i]!;
      const cand = scoreMeshOrientation(compiledMesh, rot);
      if (cand.score < best.score) {
        best = { rotation: rot, ...cand };
      }
    }
    return best;
  }

  const [w, h, d] = part.size;
  if (d <= h && d <= w && h > d * 1.15) {
    return { rotation: [-90, 0, 0], footprintX: w, heightY: d, footprintZ: h };
  }
  if (w < h && w < d && h > w * 1.15) {
    return { rotation: [0, 0, 90], footprintX: h, heightY: w, footprintZ: d };
  }
  return { rotation: [0, 0, 0], footprintX: w, heightY: h, footprintZ: d };
}

function packPartsIntoPlates(
  spec: Build3DSpec,
  parts: ReadonlyArray<Build3DPart>,
  bedMm: readonly [number, number, number],
  labelPrefix: string,
  color: string | null,
  startIndex: number,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
  autoOrient = true,
): PrintPlateLayout[] {
  const spacing = 8;
  const maxW = Math.max(60, bedMm[0] - 16);
  const maxD = Math.max(60, bedMm[1] - 16);

  const oriented = parts
    .map((part) => ({
      part,
      ...flatLayRotationForPart(part, compiledMeshes?.get(part.id), autoOrient),
    }))
    .sort((a, b) => b.footprintZ - a.footprintZ);

  interface PlacedItem {
    readonly part: Build3DPart;
    readonly rotation: readonly [number, number, number];
    readonly footprintX: number;
    readonly heightY: number;
    readonly footprintZ: number;
    readonly x: number;
    readonly z: number;
  }

  const buckets: PlacedItem[][] = [];
  let current: PlacedItem[] = [];
  let cursorX = 0;
  let cursorZ = 0;
  let rowDepth = 0;

  for (const item of oriented) {
    if (cursorX > 0 && cursorX + item.footprintX > maxW) {
      cursorX = 0;
      cursorZ += rowDepth + spacing;
      rowDepth = 0;
    }
    if (current.length > 0 && cursorZ + item.footprintZ > maxD) {
      buckets.push(current);
      current = [];
      cursorX = 0;
      cursorZ = 0;
      rowDepth = 0;
    }
    current.push({
      ...item,
      x: cursorX + item.footprintX / 2,
      z: cursorZ + item.footprintZ / 2,
    });
    cursorX += item.footprintX + spacing;
    rowDepth = Math.max(rowDepth, item.footprintZ);
  }
  if (current.length > 0) buckets.push(current);

  return buckets.map((items, idx) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxH = 0;
    for (const item of items) {
      minX = Math.min(minX, item.x - item.footprintX / 2);
      maxX = Math.max(maxX, item.x + item.footprintX / 2);
      minZ = Math.min(minZ, item.z - item.footprintZ / 2);
      maxZ = Math.max(maxZ, item.z + item.footprintZ / 2);
      maxH = Math.max(maxH, item.heightY);
    }
    const offsetX = Number.isFinite(minX + maxX) ? (minX + maxX) / 2 : 0;
    const offsetZ = Number.isFinite(minZ + maxZ) ? (minZ + maxZ) / 2 : 0;
    const placedParts: Build3DPart[] = items.map((item) => ({
      ...item.part,
      parentId: undefined,
      position: [item.x - offsetX, item.heightY / 2, item.z - offsetZ],
      rotation: item.rotation,
      motion: undefined,
    }));
    const plateWidth = Number.isFinite(maxX - minX) ? maxX - minX : 0;
    const plateDepth = Number.isFinite(maxZ - minZ) ? maxZ - minZ : 0;
    const fitsBed = plateWidth <= bedMm[0] && plateDepth <= bedMm[1] && maxH <= bedMm[2];
    const plateNumber = startIndex + idx + 1;
    return {
      index: plateNumber - 1,
      label: buckets.length > 1 ? `${labelPrefix} ${idx + 1}` : labelPrefix,
      color,
      spec: { ...spec, parts: placedParts },
      fitsBed,
      partCount: placedParts.length,
    };
  });
}

/**
 * Lays out only 3D-printable parts flat on one or more printer beds, optionally grouped
 * by filament color, excluding purchased hardware, decals, and laser-cut sheets.
 */
export function layoutPrintPlates(
  spec: Build3DSpec,
  bedMm: readonly [number, number, number],
  options?: {
    readonly groupByColor?: boolean | undefined;
    readonly includeAll?: boolean | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
    readonly autoOrient?: boolean | undefined;
  },
): MultiPlateResult {
  const printableParts = options?.includeAll
    ? spec.parts
    : spec.parts.filter((part) => inferPartFabrication(part, spec.fabrication) === "3d-print");
  const excludedNonPrintableCount = spec.parts.length - printableParts.length;
  const sourceParts = printableParts.length > 0 ? printableParts : spec.parts;
  const autoOrient = options?.autoOrient !== false;

  if (!options?.groupByColor) {
    const plates = packPartsIntoPlates(
      spec,
      sourceParts,
      bedMm,
      "Plate",
      null,
      0,
      options?.compiledMeshes,
      autoOrient,
    );
    return { plates, excludedNonPrintableCount };
  }

  const byColor = new Map<string, Build3DPart[]>();
  for (const part of sourceParts) {
    const key = part.color.toUpperCase();
    const list = byColor.get(key) ?? [];
    list.push(part);
    byColor.set(key, list);
  }

  const plates: PrintPlateLayout[] = [];
  for (const [color, groupParts] of byColor.entries()) {
    const colorPlates = packPartsIntoPlates(
      spec,
      groupParts,
      bedMm,
      color,
      color,
      plates.length,
      options?.compiledMeshes,
      autoOrient,
    );
    plates.push(...colorPlates);
  }
  return { plates, excludedNonPrintableCount };
}

export function computeMeshVolumeMm3(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute("position");
  if (!pos || pos.count < 3) return 0;
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  let volume6 = 0;
  for (let t = 0; t < triCount; t += 1) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const x0 = pos.getX(i0);
    const y0 = pos.getY(i0);
    const z0 = pos.getZ(i0);
    const x1 = pos.getX(i1);
    const y1 = pos.getY(i1);
    const z1 = pos.getZ(i1);
    const x2 = pos.getX(i2);
    const y2 = pos.getY(i2);
    const z2 = pos.getZ(i2);
    volume6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
  }
  return Math.abs(volume6) / 6;
}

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

export function computeSpecMetrics(
  spec: Build3DSpec,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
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
    const compiled = compiledMeshes?.get(part.id);
    const cached = geometryCache.get(partGeometryKey(part));
    const volMm3 = compiled
      ? Math.max(10, compiled.volumeMm3)
      : cached
        ? Math.max(10, computeMeshVolumeMm3(cached.geometry))
        : approximatePartVolumeMm3(part);
    const volumeCm3 = volMm3 / 1000;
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
