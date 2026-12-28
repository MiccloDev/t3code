import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { getMaterialTextures } from "./build3dMaterials";

export type Build3DTryScene = "desk" | "studio";

let cachedRulerCanvas: HTMLCanvasElement | null = null;
let cachedSoftShadowCanvas: HTMLCanvasElement | null = null;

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

/**
 * Adds a clean photographic studio cyclorama sweep + grounded contact shadow + machined
 * brushed-aluminum 100mm millimeter scale bar so industrial prototypes read at true scale.
 */
export function addStudioSweep(root: THREE.Group, box: THREE.Box3, radius: number): THREE.Group {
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
  return stage;
}
