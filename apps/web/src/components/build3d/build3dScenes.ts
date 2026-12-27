import { msg } from "gt-react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { m } from "~/i18n/messages";
import type { BuiltPartEntry } from "./build3dGeometry";
import { getMaterialTextures } from "./build3dMaterials";
import { inferPartFabrication, type Build3DSpec } from "./build3dSchema";

export type Build3DTryScene = "studio" | "workbench";

function solid(
  parent: THREE.Group,
  geometry: THREE.BufferGeometry,
  color: number,
  x: number,
  y: number,
  z: number,
  options?: { readonly roughness?: number; readonly metalness?: number },
) {
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      color,
      roughness: options?.roughness ?? 0.62,
      metalness: options?.metalness ?? 0.04,
    }),
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

let cachedWoodCanvas: HTMLCanvasElement | null = null;
let cachedCuttingMatCanvas: HTMLCanvasElement | null = null;
let cachedRulerCanvas: HTMLCanvasElement | null = null;
let cachedSoftShadowCanvas: HTMLCanvasElement | null = null;

function getDeterministicWoodCanvas(): HTMLCanvasElement {
  if (cachedWoodCanvas) return cachedWoodCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  const rand = seededRandom(42073);

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, "#c8a47c");
  grad.addColorStop(0.5, "#bd966c");
  grad.addColorStop(1, "#c49e76");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  for (let p = 0; p < 4; p += 1) {
    const py = p * 128;
    ctx.fillStyle = p % 2 === 0 ? "rgba(255, 246, 232, 0.05)" : "rgba(84, 50, 22, 0.05)";
    ctx.fillRect(0, py, 1024, 128);
    ctx.strokeStyle = "rgba(72, 42, 18, 0.16)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(1024, py);
    ctx.stroke();
  }

  for (let i = 0; i < 1600; i += 1) {
    const y = rand() * 512;
    const wave1 = (rand() - 0.5) * 9;
    const wave2 = (rand() - 0.5) * 9;
    ctx.strokeStyle = i % 3 === 0 ? "rgba(255, 245, 224, 0.09)" : "rgba(96, 56, 24, 0.11)";
    ctx.lineWidth = 0.6 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(340, y + wave1, 680, y + wave2, 1024, y);
    ctx.stroke();
  }
  cachedWoodCanvas = canvas;
  return canvas;
}

function getCuttingMatCanvas(): HTMLCanvasElement {
  if (cachedCuttingMatCanvas) return cachedCuttingMatCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 768;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = "#222930";
  ctx.fillRect(0, 0, 1024, 768);

  // Subtle matte surface grain
  const rand = seededRandom(8191);
  for (let i = 0; i < 14_000; i += 1) {
    const x = Math.floor(rand() * 1024);
    const y = Math.floor(rand() * 768);
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.022)" : "rgba(0,0,0,0.035)";
    ctx.fillRect(x, y, 2, 2);
  }

  const pad = 48;
  const step = 32;
  ctx.strokeStyle = "rgba(186, 212, 228, 0.14)";
  ctx.lineWidth = 1;
  for (let x = pad; x <= 1024 - pad; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, pad);
    ctx.lineTo(x, 768 - pad);
    ctx.stroke();
  }
  for (let y = pad; y <= 768 - pad; y += step) {
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(1024 - pad, y);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(210, 232, 245, 0.34)";
  ctx.lineWidth = 1.6;
  ctx.strokeRect(pad, pad, 1024 - pad * 2, 768 - pad * 2);

  // Corner registration ticks & metric caption
  ctx.fillStyle = "rgba(210, 232, 245, 0.48)";
  ctx.font = "600 18px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.fillText("METRIC 10MM", pad + 14, 768 - pad - 14);
  ctx.textAlign = "right";
  ctx.fillText("T3 LAB", 1024 - pad - 14, 768 - pad - 14);

  cachedCuttingMatCanvas = canvas;
  return canvas;
}

function getRulerCanvas(): HTMLCanvasElement {
  if (cachedRulerCanvas) return cachedRulerCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, 1024, 160);
  const padX = 42;
  const spanX = 1024 - padX * 2;
  const mmPx = spanX / 100;

  ctx.strokeStyle = "rgba(22, 26, 31, 0.85)";
  ctx.fillStyle = "rgba(22, 26, 31, 0.86)";
  ctx.font = "700 26px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  for (let mm = 0; mm <= 100; mm += 1) {
    const x = padX + mm * mmPx;
    const isMajor = mm % 10 === 0;
    const isMid = mm % 5 === 0 && !isMajor;
    const tickH = isMajor ? 56 : isMid ? 38 : 22;
    ctx.lineWidth = isMajor ? 3 : isMid ? 2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, tickH);
    ctx.stroke();
    if (mm % 20 === 0) {
      ctx.fillText(mm === 100 ? "100mm" : String(mm), x, 66);
    }
  }
  cachedRulerCanvas = canvas;
  return canvas;
}

function getSoftShadowCanvas(): HTMLCanvasElement {
  if (cachedSoftShadowCanvas) return cachedSoftShadowCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(128, 128, 12, 128, 128, 122);
  grad.addColorStop(0, "rgba(15, 20, 28, 0.32)");
  grad.addColorStop(0.55, "rgba(15, 20, 28, 0.14)");
  grad.addColorStop(1, "rgba(15, 20, 28, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  cachedSoftShadowCanvas = canvas;
  return canvas;
}

function addMachinedScaleBar(parent: THREE.Group, box: THREE.Box3): void {
  const metalTex = getMaterialTextures("metal");
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const barLen = 100;
  const barW = 14;
  const barH = 2.6;

  const barGroup = new THREE.Group();
  const zPos = box.max.z + Math.max(24, Math.min(48, size.z * 0.45));
  barGroup.position.set(center.x, box.min.y + barH / 2, zPos);

  const barMat = new THREE.MeshStandardMaterial({
    color: 0xe2e6ec,
    roughness: 0.28,
    metalness: 0.72,
    ...(metalTex
      ? {
          bumpMap: metalTex.bumpMap,
          bumpScale: metalTex.bumpScale,
          roughnessMap: metalTex.roughnessMap,
        }
      : {}),
    envMapIntensity: 1.25,
  });
  const bar = new THREE.Mesh(new RoundedBoxGeometry(barLen, barH, barW, 3, 0.65), barMat);
  bar.castShadow = true;
  bar.receiveShadow = true;
  barGroup.add(bar);

  const rulerTex = new THREE.CanvasTexture(getRulerCanvas());
  rulerTex.colorSpace = THREE.SRGBColorSpace;
  rulerTex.anisotropy = 8;
  rulerTex.needsUpdate = true;
  const markings = new THREE.Mesh(
    new THREE.PlaneGeometry(barLen - 2, barW - 1.5),
    new THREE.MeshBasicMaterial({
      map: rulerTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  markings.rotation.x = -Math.PI / 2;
  markings.position.y = barH / 2 + 0.06;
  barGroup.add(markings);

  parent.add(barGroup);
}

function addContactShadow(parent: THREE.Group, box: THREE.Box3): void {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const tex = new THREE.CanvasTexture(getSoftShadowCanvas());
  tex.needsUpdate = true;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(Math.max(size.x * 1.65, 60), Math.max(size.z * 1.65, 60)),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
    }),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.set(center.x, box.min.y + 0.08, center.z);
  parent.add(plane);
}

function createCycloramaGeometry(
  width: number,
  flatFront: number,
  flatBack: number,
  curveR: number,
  wallH: number,
): THREE.BufferGeometry {
  const profile: Array<[number, number]> = [];
  profile.push([flatFront, 0]);
  profile.push([-flatBack, 0]);
  const curveSteps = 22;
  for (let i = 1; i <= curveSteps; i += 1) {
    const a = (i / curveSteps) * (Math.PI / 2);
    const z = -flatBack - Math.sin(a) * curveR;
    const y = curveR - Math.cos(a) * curveR;
    profile.push([z, y]);
  }
  profile.push([-flatBack - curveR, curveR + wallH]);

  const hw = width / 2;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < profile.length; i += 1) {
    const [z, y] = profile[i]!;
    positions.push(-hw, y, z, hw, y, z);
    if (i < profile.length - 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, d, a, d, c);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function trayCategoryLabel(entry: BuiltPartEntry, spec: Build3DSpec, fallback: string): string {
  const customGroup = entry.part.group?.trim();
  if (customGroup) return customGroup;
  const fab = inferPartFabrication(entry.part, spec.fabrication);
  switch (fab) {
    case "3d-print":
      return m(msg("3D Print"));
    case "laser-cut":
      return m(msg("Laser Cut"));
    case "cnc":
      return "CNC";
    case "hardware":
      return m(msg("Buy / Hardware"));
    case "decal":
      return m(msg("Decals"));
    default:
      return fallback;
  }
}

export function addTrays(
  root: THREE.Group,
  entries: readonly BuiltPartEntry[],
  spec: Build3DSpec,
  fallback: string,
) {
  for (const entry of entries) {
    if (entry.group.parent !== root) {
      root.add(entry.group);
    }
  }

  const groups = new Map<string, BuiltPartEntry[]>();
  for (const entry of entries) {
    const key = trayCategoryLabel(entry, spec, fallback);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }

  const trays = Array.from(groups, ([name, items]) => {
    const parts = items
      .map((entry) => {
        const { group, baseRotation } = entry;
        group.position.set(0, 0, 0);
        group.rotation.set(0, 0, 0);
        group.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(group);
        const size = bounds.getSize(new THREE.Vector3());
        if (size.y > size.z && size.z <= size.x) group.rotation.x = -Math.PI / 2;
        else if (size.y > size.x) group.rotation.z = Math.PI / 2;
        baseRotation.copy(group.rotation);
        group.updateMatrixWorld(true);
        bounds.setFromObject(group);
        return { entry, bounds, size: bounds.getSize(size) };
      })
      .sort((a, b) => b.size.z - a.size.z);

    const limit = Math.max(
      76,
      Math.sqrt(parts.reduce((area, { size }) => area + (size.x + 8) * (size.z + 8), 0)) * 1.45,
    );
    let x = 8;
    let z = 8;
    let width = 0;
    let row = 0;
    for (const { entry, bounds, size } of parts) {
      if (x > 8 && x + size.x > limit) {
        z += row + 8;
        row = 0;
        x = 8;
      }
      entry.basePosition.set(x, 0.2, z).sub(bounds.min);
      entry.basePosition.y = -bounds.min.y + 0.1;
      x += size.x + 8;
      width = Math.max(width, x);
      row = Math.max(row, size.z);
    }
    const depth = z + row + 12;
    const inset = new THREE.Vector3(Math.max(0, 108 - width) / 2, 0, Math.max(0, 56 - depth) / 2);
    for (const entry of items) entry.basePosition.add(inset);
    return { name, items, width: Math.max(width, 108), depth: Math.max(56, depth) };
  });

  const columns = Math.max(2, Math.round(Math.sqrt(trays.length)));
  let x = 0;
  let z = 0;
  let row = 0;
  return trays.map(({ name, items, width, depth }, index) => {
    if (index && index % columns === 0) {
      x = 0;
      z += row + 36;
      row = 0;
    }
    for (const entry of items) {
      entry.basePosition.add(new THREE.Vector3(x, 0, z));
      entry.group.position.copy(entry.basePosition);
    }
    const tray = solid(
      root,
      new RoundedBoxGeometry(width, 2.6, depth, 3, 1.15),
      0xdce1e7,
      x + width / 2,
      -1.3,
      z + depth / 2,
      { roughness: 0.68, metalness: 0.04 },
    );
    tray.castShadow = false;
    const anchor = new THREE.Vector3(x + width / 2, 0, z + depth);
    x += width + 26;
    row = Math.max(row, depth);
    return { name, anchor };
  });
}

/**
 * Adds a clean photographic studio cyclorama sweep + grounded contact shadow + machined
 * brushed-aluminum 100mm millimeter scale bar so industrial prototypes read at true scale.
 */
function addStudioSweep(root: THREE.Group, box: THREE.Box3, radius: number): void {
  const stage = new THREE.Group();
  stage.name = "__studio_sweep__";
  const center = box.getCenter(new THREE.Vector3());

  const sweepGeom = createCycloramaGeometry(
    Math.max(radius * 26, 2200),
    Math.max(radius * 12, 900),
    Math.max(radius * 2.1, 170),
    Math.max(radius * 2.8, 220),
    Math.max(radius * 12, 900),
  );
  const sweepMat = new THREE.MeshStandardMaterial({
    color: 0xeae8e3,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.35,
  });
  const sweep = new THREE.Mesh(sweepGeom, sweepMat);
  sweep.position.set(center.x, box.min.y - 0.05, center.z);
  sweep.receiveShadow = true;
  sweep.castShadow = false;
  stage.add(sweep);

  addContactShadow(stage, box);
  addMachinedScaleBar(stage, box);
  root.add(stage);
}

/**
 * Adds a realistic oak hardware-lab workbench with a dark-slate metric cutting mat,
 * machined 100mm reference scale bar, and neutral studio wall backdrop.
 */
function addWorkbench(root: THREE.Group, box: THREE.Box3, radius: number): void {
  const room = new THREE.Group();
  room.name = "__studio_workbench__";
  const center = box.getCenter(new THREE.Vector3());
  const woodTex = getMaterialTextures("wood");

  const tableW = Math.max(radius * 22, 1800);
  const tableD = Math.max(radius * 14, 1100);
  const tableH = Math.max(12, radius * 0.18);

  const grain = new THREE.CanvasTexture(getDeterministicWoodCanvas());
  grain.colorSpace = THREE.SRGBColorSpace;
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.repeat.set(4, 3);
  grain.anisotropy = 8;
  grain.needsUpdate = true;

  const tableMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: grain,
    roughness: 0.64,
    metalness: 0.02,
    ...(woodTex
      ? {
          bumpMap: woodTex.bumpMap,
          bumpScale: woodTex.bumpScale * 1.4,
          roughnessMap: woodTex.roughnessMap,
        }
      : {}),
    envMapIntensity: 0.52,
  });
  const table = new THREE.Mesh(new THREE.BoxGeometry(tableW, tableH, tableD), tableMat);
  table.position.set(center.x, box.min.y - tableH / 2 - 0.85, center.z);
  table.receiveShadow = true;
  table.castShadow = false;
  room.add(table);

  // Anodized dark-slate metric cutting mat resting flush under the build
  const size = box.getSize(new THREE.Vector3());
  const matW = Math.max(320, size.x * 3.0);
  const matD = Math.max(240, size.z * 3.0 + 90);
  const matTex = new THREE.CanvasTexture(getCuttingMatCanvas());
  matTex.colorSpace = THREE.SRGBColorSpace;
  matTex.anisotropy = 8;
  matTex.needsUpdate = true;

  const matMesh = new THREE.Mesh(
    new RoundedBoxGeometry(matW, 0.85, matD, 2, 0.25),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: matTex,
      roughness: 0.86,
      metalness: 0.04,
      envMapIntensity: 0.4,
    }),
  );
  matMesh.position.set(center.x, box.min.y - 0.425, center.z + 12);
  matMesh.receiveShadow = true;
  matMesh.castShadow = false;
  room.add(matMesh);

  // Neutral warm plaster studio backdrop wall
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(tableW * 1.2, Math.max(radius * 16, 1200)),
    new THREE.MeshStandardMaterial({
      color: 0xe6e2da,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.25,
    }),
  );
  wall.position.set(center.x, box.min.y + Math.max(radius * 7, 500), center.z - tableD * 0.36);
  wall.receiveShadow = true;
  room.add(wall);

  addContactShadow(room, box);
  addMachinedScaleBar(room, box);
  root.add(room);
}

export function addTryScene(
  root: THREE.Group,
  box: THREE.Box3,
  radius: number,
  sceneKind: Build3DTryScene = "studio",
): void {
  if (sceneKind === "workbench") {
    addWorkbench(root, box, radius);
  } else {
    addStudioSweep(root, box, radius);
  }
}
