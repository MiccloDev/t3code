import * as THREE from "three";
import type { Build3DMaterialKind, Build3DPart, Build3DSpec } from "./build3dSchema";

const DEG_TO_RAD = Math.PI / 180;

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

function createPartGeometry(part: Build3DPart): THREE.BufferGeometry {
  const [w, h, d] = part.size;
  switch (part.shape) {
    case "box":
      return createRoundedBoxGeometry(w, h, d, part.bevel ?? 0);
    case "cylinder":
      return new THREE.CylinderGeometry(w / 2, w / 2, h, 32);
    case "tube":
      return createTubeGeometry(w, part.innerRadius ?? w * 0.25, d);
    case "sphere":
      return new THREE.SphereGeometry(Math.max(w, h, d) / 2, 32, 24);
    case "cone":
      return new THREE.ConeGeometry(w / 2, h, 32);
    case "torus": {
      const tubeR = Math.max(0.5, Math.min(w, h, d) * 0.22);
      const majorR = Math.max(tubeR + 0.5, w / 2 - tubeR);
      return new THREE.TorusGeometry(majorR, tubeR, 18, 36);
    }
    case "capsule": {
      const r = Math.min(w, d) / 2;
      const length = Math.max(0.5, h - r * 2);
      return new THREE.CapsuleGeometry(r, length, 10, 24);
    }
    case "extrude":
      return createExtrudeGeometry(part);
  }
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

/**
 * Analytical early stress estimate (0..1) combining thinness/slenderness,
 * part stress hints, and applied load in Newtons.
 */
export function computePartStressScore(part: Build3DPart, loadNewtons: number): number {
  const [w, h, d] = part.size;
  const minDim = Math.min(w, h, d);
  const maxDim = Math.max(w, h, d);
  const slenderness = Math.min(1, maxDim / Math.max(minDim, 1) / 14);
  const thinWallPenalty = minDim < 3 ? 0.35 : minDim < 5 ? 0.18 : 0.04;
  const hint = part.stress?.loadFactor ?? (part.motion ? 0.35 : 0.12);
  const loadScale = Math.min(1.4, Math.max(0.2, loadNewtons / 50));
  return Math.min(
    1,
    Math.max(0.05, (hint * 0.55 + slenderness * 0.25 + thinWallPenalty) * loadScale),
  );
}

export function stressScoreToColor(score: number): THREE.Color {
  const clamped = Math.min(1, Math.max(0, score));
  if (clamped < 0.5) {
    const t = clamped * 2;
    return new THREE.Color().setRGB(0.15 + t * 0.8, 0.78 - t * 0.08, 0.35 * (1 - t));
  }
  const t = (clamped - 0.5) * 2;
  return new THREE.Color().setRGB(0.95, 0.7 * (1 - t) + 0.14 * t, 0.12);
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
  switch (part.shape) {
    case "cylinder":
    case "capsule":
      return Math.PI * (w / 2) ** 2 * h;
    case "tube": {
      const outer = Math.PI * (w / 2) ** 2;
      const inner = Math.PI * (part.innerRadius ?? w * 0.25) ** 2;
      return Math.max(1, outer - inner) * d;
    }
    case "sphere":
      return (4 / 3) * Math.PI * (Math.max(w, h, d) / 2) ** 3;
    case "cone":
      return (1 / 3) * Math.PI * (w / 2) ** 2 * h;
    case "torus": {
      const r = Math.min(w, h, d) * 0.22;
      const R = Math.max(r, w / 2 - r);
      return 2 * Math.PI ** 2 * R * r ** 2;
    }
    case "box":
    case "extrude":
    default:
      return w * h * d * 0.92;
  }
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
  // Typical FDM PLA part with 3 walls + 15-20% infill averages ~32% of solid bounding volume.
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
