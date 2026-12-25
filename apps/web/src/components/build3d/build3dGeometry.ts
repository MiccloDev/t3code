import * as THREE from "three";
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from "three-bvh-csg";
import type { Build3DCutout, Build3DMaterialKind, Build3DPart, Build3DSpec } from "./build3dSchema";

const DEG_TO_RAD = Math.PI / 180;
const csgEvaluator = new Evaluator();
csgEvaluator.useGroups = false;

export type StressLoadDirection = "down" | "side" | "pull" | "twist";

function ensureCsgReady(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  if (!geom.getAttribute("normal")) {
    geom.computeVertexNormals();
  }
  if (!geom.getAttribute("uv")) {
    const count = geom.getAttribute("position").count;
    geom.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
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
  const innerW = Math.max(0.2, width - r * 2);
  const innerH = Math.max(0.2, height - r * 2);
  const innerD = Math.max(0.2, depth - r * 2);
  const hw = innerW / 2;
  const hh = innerH / 2;

  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh);
  shape.lineTo(hw, -hh);
  shape.lineTo(hw, hh);
  shape.lineTo(-hw, hh);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: innerD,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: r,
    bevelThickness: r,
    curveSegments: 8,
  });
  geom.center();
  return geom;
}

function createTubeGeometry(
  outerDiameter: number,
  innerRadius: number,
  depth: number,
): THREE.BufferGeometry {
  const outerR = Math.max(0.5, outerDiameter / 2);
  const innerR = Math.min(outerR * 0.85, Math.max(0.1, innerRadius));
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.5, depth),
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: Math.min(0.4, (outerR - innerR) * 0.2),
    bevelThickness: Math.min(0.4, depth * 0.15),
    curveSegments: 28,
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
    depth: Math.max(0.5, part.size[2]),
    bevelEnabled: bevel > 0.05,
    bevelSegments: 3,
    bevelSize: bevel,
    bevelThickness: bevel,
  });
  geom.center();
  return geom;
}

function createCutoutGeometry(cutout: Build3DCutout): THREE.BufferGeometry {
  const [w, h, d] = cutout.size;
  switch (cutout.shape) {
    case "cylinder":
      return new THREE.CylinderGeometry(w / 2, w / 2, h, 28);
    case "sphere":
      return new THREE.SphereGeometry(Math.max(w, h, d) / 2, 24, 18);
    case "capsule": {
      const r = Math.min(w, d) / 2;
      return new THREE.CapsuleGeometry(r, Math.max(0.5, h - r * 2), 8, 20);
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
    const cutGeom = ensureCsgReady(createCutoutGeometry(cutout));
    const cutBrush = new Brush(cutGeom);
    cutBrush.position.set(cutout.position[0], cutout.position[1], cutout.position[2]);
    const rot = cutout.rotation ?? [0, 0, 0];
    cutBrush.rotation.set(rot[0] * DEG_TO_RAD, rot[1] * DEG_TO_RAD, rot[2] * DEG_TO_RAD);
    cutBrush.updateMatrixWorld();

    const op =
      cutout.op === "union" ? ADDITION : cutout.op === "intersect" ? INTERSECTION : SUBTRACTION;

    const resultBrush = csgEvaluator.evaluate(currentBrush, cutBrush, op);
    currentBrush.geometry.dispose();
    cutBrush.geometry.dispose();
    currentBrush = resultBrush;
  }

  const finalGeom = currentBrush.geometry;
  finalGeom.computeVertexNormals();
  return finalGeom;
}

function createPartGeometry(part: Build3DPart): THREE.BufferGeometry {
  const [w, h, d] = part.size;
  let base: THREE.BufferGeometry;
  switch (part.shape) {
    case "box":
      base = createRoundedBoxGeometry(w, h, d, part.bevel ?? 0);
      break;
    case "cylinder":
      base = new THREE.CylinderGeometry(w / 2, w / 2, h, 32);
      break;
    case "tube":
      base = createTubeGeometry(w, part.innerRadius ?? w * 0.25, d);
      break;
    case "sphere":
      base = new THREE.SphereGeometry(Math.max(w, h, d) / 2, 32, 24);
      break;
    case "cone":
      base = new THREE.ConeGeometry(w / 2, h, 32);
      break;
    case "torus": {
      const tubeR = Math.max(0.5, Math.min(w, h, d) * 0.22);
      const majorR = Math.max(tubeR + 0.5, w / 2 - tubeR);
      base = new THREE.TorusGeometry(majorR, tubeR, 18, 36);
      break;
    }
    case "capsule": {
      const r = Math.min(w, d) / 2;
      const length = Math.max(0.5, h - r * 2);
      base = new THREE.CapsuleGeometry(r, length, 10, 24);
      break;
    }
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

function createPartMaterial(
  color: string,
  kind: Build3DMaterialKind = "pla",
  opacity = 1,
): THREE.MeshStandardMaterial {
  const base = {
    color: new THREE.Color(color),
    transparent: opacity < 0.99 || kind === "glass",
    opacity: kind === "glass" ? Math.min(opacity, 0.58) : opacity,
  };
  switch (kind) {
    case "glossy":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.16, metalness: 0.08 });
    case "metal":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.28, metalness: 0.85 });
    case "brass":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.24, metalness: 0.9 });
    case "glass":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.08, metalness: 0.12 });
    case "rubber":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.88, metalness: 0.02 });
    case "wood":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.72, metalness: 0.02 });
    case "matte":
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.68, metalness: 0.04 });
    case "pla":
    default:
      return new THREE.MeshStandardMaterial({ ...base, roughness: 0.44, metalness: 0.05 });
  }
}

function createLabelDecal(part: Build3DPart): THREE.Mesh | null {
  if (!part.label || typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "rgba(18, 22, 26, 0.78)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontSize = part.label.length <= 2 ? 96 : part.label.length <= 8 ? 64 : 46;
  ctx.font = `700 ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.fillText(part.label, canvas.width / 2, canvas.height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const decalW = Math.min(part.size[0] * 0.72, 48);
  const decalH = Math.min(part.size[1] * 0.26, decalW * (160 / 512));
  const geom = new THREE.PlaneGeometry(decalW, decalH);
  const mat = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geom, mat);
  const yOffset = part.size[1] > 40 ? -part.size[1] * 0.36 : 0;
  mesh.position.set(0, yOffset, part.size[2] / 2 + 0.15);
  mesh.userData = { partId: part.id, isLabel: true };
  return mesh;
}

export interface BuiltPartEntry {
  readonly part: Build3DPart;
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh;
  readonly edges: THREE.LineSegments;
  readonly baseMaterial: THREE.MeshStandardMaterial;
  readonly basePosition: THREE.Vector3;
  readonly baseRotation: THREE.Euler;
}

export function buildAssemblyScene(spec: Build3DSpec): {
  readonly root: THREE.Group;
  readonly entries: ReadonlyArray<BuiltPartEntry>;
} {
  const root = new THREE.Group();
  root.name = spec.title;
  const entries: BuiltPartEntry[] = [];

  for (const part of spec.parts) {
    const group = new THREE.Group();
    group.name = part.id;
    group.position.set(part.position[0], part.position[1], part.position[2]);
    const rot = part.rotation ?? [0, 0, 0];
    group.rotation.set(rot[0] * DEG_TO_RAD, rot[1] * DEG_TO_RAD, rot[2] * DEG_TO_RAD);

    const geometry = createPartGeometry(part);
    const baseMaterial = createPartMaterial(part.color, part.material, part.opacity ?? 1);
    const mesh = new THREE.Mesh(geometry, baseMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = part.id;
    mesh.userData = { partId: part.id };
    group.add(mesh);

    const edgeGeometry = new THREE.EdgesGeometry(geometry, 28);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: 0x111316,
      transparent: true,
      opacity: 0.42,
    });
    const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edges.userData = { partId: part.id, isEdge: true };
    group.add(edges);

    const decal = createLabelDecal(part);
    if (decal) {
      group.add(decal);
    }

    root.add(group);
    entries.push({
      part,
      group,
      mesh,
      edges,
      baseMaterial,
      basePosition: group.position.clone(),
      baseRotation: group.rotation.clone(),
    });
  }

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
  if (v < 0.25) {
    const k = v / 0.25;
    return [0.12, 0.38 + k * 0.45, 0.92 - k * 0.12];
  }
  if (v < 0.5) {
    const k = (v - 0.25) / 0.25;
    return [0.12 + k * 0.45, 0.83, 0.8 - k * 0.62];
  }
  if (v < 0.75) {
    const k = (v - 0.5) / 0.25;
    return [0.57 + k * 0.4, 0.83 - k * 0.2, 0.18 - k * 0.08];
  }
  const k = (v - 0.75) / 0.25;
  return [0.97, 0.63 - k * 0.48, 0.1];
}

export interface PartStressSummary {
  readonly maxStressMpa: number;
  readonly maxDeflectionMm: number;
  readonly safetyFactor: number;
}

/**
 * Paints a smooth per-vertex FEA-style stress gradient onto the mesh geometry
 * (blue -> cyan -> green -> yellow -> red) based on load direction, bending arm,
 * thin-section proximity, and cutout concentration.
 */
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

    // Stress concentrates at the fixed root / bending arm depending on load direction
    let spatial = 0.35;
    if (direction === "down") {
      spatial = 0.25 + (1 - Math.abs(ny)) * 0.35 + (1 - (ny + 1) * 0.5) * 0.4;
    } else if (direction === "side") {
      spatial = 0.25 + Math.abs(nx) * 0.55 + Math.abs(nz) * 0.2;
    } else if (direction === "pull") {
      spatial = 0.3 + Math.abs(nz) * 0.5 + (1 - Math.abs(nx)) * 0.2;
    } else {
      // twist: highest at outer torsional radius
      spatial = 0.2 + Math.min(1, Math.hypot(nx, nz) * 0.72) * 0.8;
    }

    // Stress riser near cutout boundaries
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
  // PLA typical yield ~50 MPa; scale estimate monotonically with load and peak field
  const maxStressMpa = Number((peakField * 58).toFixed(1));
  const minSection = Math.max(1, Math.min(w, h, d));
  const span = Math.max(w, h, d);
  const maxDeflectionMm = Number(
    Math.min(15, (loadNewtons * span * 0.00045) / (minSection * minSection * 0.08 + 1)).toFixed(2),
  );
  const safetyFactor = Number(Math.max(0.2, 50 / Math.max(maxStressMpa, 0.5)).toFixed(2));
  return { maxStressMpa, maxDeflectionMm, safetyFactor };
}

/**
 * Lays out all parts flat in rows on the build plate (y = h/2) for the Build It plate preview.
 */
export function layoutPartsOnBuildPlate(
  spec: Build3DSpec,
  bedMm: readonly [number, number, number],
): Build3DSpec {
  const spacing = 8;
  const maxRowWidth = Math.max(80, bedMm[0] - 16);
  const placed: Build3DPart[] = [];
  let cursorX = 0;
  let cursorZ = 0;
  let rowDepth = 0;
  const rows: Array<{ part: Build3DPart; x: number; z: number }> = [];

  for (const part of spec.parts) {
    const [w, h, d] = part.size;
    if (cursorX > 0 && cursorX + w > maxRowWidth) {
      cursorX = 0;
      cursorZ += rowDepth + spacing;
      rowDepth = 0;
    }
    rows.push({ part, x: cursorX + w / 2, z: cursorZ + d / 2 });
    cursorX += w + spacing;
    rowDepth = Math.max(rowDepth, d);
    void h;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const item of rows) {
    minX = Math.min(minX, item.x - item.part.size[0] / 2);
    maxX = Math.max(maxX, item.x + item.part.size[0] / 2);
    minZ = Math.min(minZ, item.z - item.part.size[2] / 2);
    maxZ = Math.max(maxZ, item.z + item.part.size[2] / 2);
  }
  const offsetX = Number.isFinite(minX + maxX) ? (minX + maxX) / 2 : 0;
  const offsetZ = Number.isFinite(minZ + maxZ) ? (minZ + maxZ) / 2 : 0;

  for (const item of rows) {
    placed.push({
      ...item.part,
      position: [item.x - offsetX, item.part.size[1] / 2, item.z - offsetZ],
      rotation: [0, 0, 0],
      motion: undefined,
    });
  }

  return {
    ...spec,
    parts: placed,
  };
}

export interface PartMetric {
  readonly id: string;
  readonly name: string;
  readonly group: string;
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
  readonly estimatedFilamentGrams: number;
  readonly estimatedPrintMinutes: number;
  readonly parts: ReadonlyArray<PartMetric>;
}

function approximatePartVolumeMm3(part: Build3DPart): number {
  const [w, h, d] = part.size;
  let vol: number;
  switch (part.shape) {
    case "cylinder":
    case "capsule":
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
    case "torus": {
      const r = Math.min(w, h, d) * 0.22;
      const R = Math.max(r, w / 2 - r);
      vol = 2 * Math.PI ** 2 * R * r ** 2;
      break;
    }
    case "box":
    case "extrude":
    default:
      vol = w * h * d * 0.92;
      break;
  }
  if (part.cutouts) {
    for (const c of part.cutouts) {
      if (c.op === "subtract" || c.op === undefined) {
        vol -= c.size[0] * c.size[1] * c.size[2] * 0.6;
      }
    }
  }
  return Math.max(10, vol);
}

export function computeSpecMetrics(spec: Build3DSpec): SpecMetrics {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  let totalVolumeCm3 = 0;
  const parts: PartMetric[] = [];

  for (const part of spec.parts) {
    const [w, h, d] = part.size;
    const [px, py, pz] = part.position;
    minX = Math.min(minX, px - w / 2);
    maxX = Math.max(maxX, px + w / 2);
    minY = Math.min(minY, py - h / 2);
    maxY = Math.max(maxY, py + h / 2);
    minZ = Math.min(minZ, pz - d / 2);
    maxZ = Math.max(maxZ, pz + d / 2);

    const volumeCm3 = approximatePartVolumeMm3(part) / 1000;
    totalVolumeCm3 += volumeCm3;
    parts.push({
      id: part.id,
      name: part.name,
      group: part.group ?? "Assembly",
      shape: part.shape,
      color: part.color,
      size: part.size,
      volumeCm3,
    });
  }

  const widthMm = Number.isFinite(maxX - minX) ? Math.max(0, maxX - minX) : 0;
  const heightMm = Number.isFinite(maxY - minY) ? Math.max(0, maxY - minY) : 0;
  const depthMm = Number.isFinite(maxZ - minZ) ? Math.max(0, maxZ - minZ) : 0;
  const estimatedFilamentGrams = Math.max(1, Math.round(totalVolumeCm3 * 0.32 * 1.24));
  const estimatedPrintMinutes = Math.max(10, Math.round(estimatedFilamentGrams * 2.4));

  return {
    widthMm,
    heightMm,
    depthMm,
    totalVolumeCm3,
    estimatedFilamentGrams,
    estimatedPrintMinutes,
    parts,
  };
}
