import * as THREE from "three";
import type { Build3DDisplaySpec, Build3DMaterialKind } from "./build3dSchema";

export type Build3DStudioPreset = "studio" | "daylight" | "editorial" | "clay";

interface MaterialTextureBundle {
  readonly bumpMap: THREE.CanvasTexture;
  readonly roughnessMap: THREE.CanvasTexture;
  readonly bumpScale: number;
}

const textureCache = new Map<string, MaterialTextureBundle>();

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeCanvas(size = 512): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext("2d")! };
}

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function buildPlaTextures(): MaterialTextureBundle {
  const size = 512;
  const bump = makeCanvas(size);
  const rough = makeCanvas(size);
  const rand = seededRand(1013);

  // Subtle horizontal FDM layer-line micro-texture (0.2mm pitch aesthetic)
  bump.ctx.fillStyle = "#808080";
  bump.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = "#969696";
  rough.ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 4) {
    const wave = Math.sin((y / 4) * Math.PI * 0.5) * 10;
    const jitter = (rand() - 0.5) * 8;
    const bVal = Math.max(96, Math.min(164, Math.round(128 + wave + jitter)));
    bump.ctx.fillStyle = `rgb(${bVal},${bVal},${bVal})`;
    bump.ctx.fillRect(0, y, size, 2);

    const rVal = Math.max(118, Math.min(174, Math.round(146 - wave * 0.6 + jitter)));
    rough.ctx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    rough.ctx.fillRect(0, y, size, 4);
  }
  // Faint satin micro-speckle
  for (let i = 0; i < 4500; i += 1) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const v = 122 + Math.floor(rand() * 14);
    bump.ctx.fillStyle = `rgba(${v},${v},${v},0.25)`;
    bump.ctx.fillRect(x, y, 2, 1);
  }

  return {
    bumpMap: finalizeTexture(bump.canvas),
    roughnessMap: finalizeTexture(rough.canvas),
    bumpScale: 0.085,
  };
}

function buildMatteTextures(): MaterialTextureBundle {
  const size = 512;
  const bump = makeCanvas(size);
  const rough = makeCanvas(size);
  const rand = seededRand(2027);

  bump.ctx.fillStyle = "#808080";
  bump.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = "#c2c2c2";
  rough.ctx.fillRect(0, 0, size, size);

  // Fine bead-blasted anodized / matte ABS micro-grain
  for (let i = 0; i < 24_000; i += 1) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const b = 108 + Math.floor(rand() * 40);
    bump.ctx.fillStyle = `rgba(${b},${b},${b},0.35)`;
    bump.ctx.fillRect(x, y, 2, 2);

    const r = 176 + Math.floor(rand() * 34);
    rough.ctx.fillStyle = `rgba(${r},${r},${r},0.3)`;
    rough.ctx.fillRect(x, y, 3, 3);
  }

  return {
    bumpMap: finalizeTexture(bump.canvas),
    roughnessMap: finalizeTexture(rough.canvas),
    bumpScale: 0.06,
  };
}

function buildBrushedMetalTextures(): MaterialTextureBundle {
  const size = 512;
  const bump = makeCanvas(size);
  const rough = makeCanvas(size);
  const rand = seededRand(3079);

  bump.ctx.fillStyle = "#808080";
  bump.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = "#484848";
  rough.ctx.fillRect(0, 0, size, size);

  // Crisp brushed hairline streaks
  for (let i = 0; i < 1600; i += 1) {
    const y = Math.floor(rand() * size);
    const b = 104 + Math.floor(rand() * 48);
    bump.ctx.fillStyle = `rgba(${b},${b},${b},0.32)`;
    bump.ctx.fillRect(0, y, size, 1);

    const r = 46 + Math.floor(rand() * 44);
    rough.ctx.fillStyle = `rgba(${r},${r},${r},0.36)`;
    rough.ctx.fillRect(0, y, size, 1 + (i % 2));
  }

  return {
    bumpMap: finalizeTexture(bump.canvas),
    roughnessMap: finalizeTexture(rough.canvas),
    bumpScale: 0.055,
  };
}

function buildRubberTextures(): MaterialTextureBundle {
  const size = 512;
  const bump = makeCanvas(size);
  const rough = makeCanvas(size);
  const rand = seededRand(4093);

  bump.ctx.fillStyle = "#808080";
  bump.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = "#dfdfdf";
  rough.ctx.fillRect(0, 0, size, size);

  // Tactile elastomer micro-stipple
  for (let i = 0; i < 18_000; i += 1) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const rad = 1 + rand() * 1.4;
    const b = 88 + Math.floor(rand() * 80);
    bump.ctx.fillStyle = `rgba(${b},${b},${b},0.45)`;
    bump.ctx.beginPath();
    bump.ctx.arc(x, y, rad, 0, Math.PI * 2);
    bump.ctx.fill();

    const r = 205 + Math.floor(rand() * 35);
    rough.ctx.fillStyle = `rgba(${r},${r},${r},0.35)`;
    rough.ctx.fillRect(x, y, 2, 2);
  }

  return {
    bumpMap: finalizeTexture(bump.canvas),
    roughnessMap: finalizeTexture(rough.canvas),
    bumpScale: 0.14,
  };
}

function buildWoodTextures(): MaterialTextureBundle {
  const size = 512;
  const bump = makeCanvas(size);
  const rough = makeCanvas(size);
  const rand = seededRand(5119);

  bump.ctx.fillStyle = "#808080";
  bump.ctx.fillRect(0, 0, size, size);
  rough.ctx.fillStyle = "#b8b8b8";
  rough.ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 900; i += 1) {
    const y = rand() * size;
    const wave1 = (rand() - 0.5) * 14;
    const wave2 = (rand() - 0.5) * 14;
    const b = 96 + Math.floor(rand() * 64);
    bump.ctx.strokeStyle = `rgba(${b},${b},${b},0.38)`;
    bump.ctx.lineWidth = 0.8 + rand() * 1.8;
    bump.ctx.beginPath();
    bump.ctx.moveTo(0, y);
    bump.ctx.bezierCurveTo(170, y + wave1, 340, y + wave2, size, y);
    bump.ctx.stroke();

    const r = 152 + Math.floor(rand() * 54);
    rough.ctx.strokeStyle = `rgba(${r},${r},${r},0.34)`;
    rough.ctx.lineWidth = 1.2 + rand() * 1.6;
    rough.ctx.beginPath();
    rough.ctx.moveTo(0, y);
    rough.ctx.bezierCurveTo(170, y + wave1, 340, y + wave2, size, y);
    rough.ctx.stroke();
  }

  return {
    bumpMap: finalizeTexture(bump.canvas),
    roughnessMap: finalizeTexture(rough.canvas),
    bumpScale: 0.12,
  };
}

export function getMaterialTextures(kind: Build3DMaterialKind): MaterialTextureBundle | null {
  if (typeof document === "undefined") return null;
  if (kind === "glass" || kind === "glossy") return null;
  const cacheKey = kind === "brass" ? "metal" : kind;
  const existing = textureCache.get(cacheKey);
  if (existing) return existing;

  let bundle: MaterialTextureBundle;
  switch (cacheKey) {
    case "metal":
      bundle = buildBrushedMetalTextures();
      break;
    case "matte":
      bundle = buildMatteTextures();
      break;
    case "rubber":
      bundle = buildRubberTextures();
      break;
    case "wood":
      bundle = buildWoodTextures();
      break;
    case "pla":
    default:
      bundle = buildPlaTextures();
      break;
  }
  textureCache.set(cacheKey, bundle);
  return bundle;
}

/**
 * Generates a high-contrast photographic studio softbox HDRI environment map via PMREM
 * so brushed metals, beveled plastics, and clear acrylic catch crisp studio highlights
 * instead of flat gray reflections.
 */
export function createStudioSoftboxEnv(
  renderer: THREE.WebGLRenderer,
  preset: Build3DStudioPreset = "studio",
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const surroundHex =
    preset === "daylight"
      ? 0xa4adb8
      : preset === "editorial"
        ? 0x4c443c
        : preset === "clay"
          ? 0x7d828a
          : 0x58606b;
  envScene.background = new THREE.Color(surroundHex);

  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(40, 26, 40),
    new THREE.MeshBasicMaterial({
      color: surroundHex,
      side: THREE.BackSide,
    }),
  );
  shell.position.set(0, 6, 0);
  envScene.add(shell);

  // Studio floor bounce card
  const floorBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(38, 38),
    new THREE.MeshBasicMaterial({
      color: preset === "daylight" ? 0xc8cdd4 : preset === "editorial" ? 0x7a6856 : 0x8a8f98,
    }),
  );
  floorBounce.rotation.x = -Math.PI / 2;
  floorBounce.position.set(0, -6.9, 0);
  envScene.add(floorBounce);

  // Dark negative-fill flags to carve crisp KeyShot reflection bands across brushed metal & acrylic
  const negFill = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 19),
    new THREE.MeshBasicMaterial({
      color: preset === "daylight" ? 0x3b424d : 0x14171d,
      side: THREE.DoubleSide,
    }),
  );
  negFill.position.set(16, 4, 5);
  negFill.lookAt(0, 0, 0);
  envScene.add(negFill);

  const addSoftbox = (
    w: number,
    h: number,
    colorHex: number,
    intensity: number,
    pos: readonly [number, number, number],
    target: readonly [number, number, number] = [0, 0, 0],
  ) => {
    const color = new THREE.Color(colorHex).multiplyScalar(intensity);
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    panel.position.set(pos[0], pos[1], pos[2]);
    panel.lookAt(target[0], target[1], target[2]);
    envScene.add(panel);
  };

  if (preset === "daylight") {
    addSoftbox(22, 16, 0xffffff, 2.4, [6, 16, 12]);
    addSoftbox(14, 18, 0xe8f3ff, 2.0, [-16, 8, 2]);
    addSoftbox(14, 12, 0xfff7ea, 1.8, [15, 7, -8]);
    addSoftbox(20, 3.2, 0xffffff, 2.6, [0, 16.5, -8]);
    addSoftbox(18, 10, 0xf8fafc, 1.5, [0, 5, 16]);
  } else if (preset === "editorial") {
    // Teenage Engineering / Braun warm tungsten key + cool slate rim
    addSoftbox(15, 11, 0xffdfb8, 2.5, [10, 14, 11]);
    addSoftbox(5, 18, 0xa8d8ff, 2.2, [-15, 7, -4]);
    addSoftbox(12, 9, 0xffcfa0, 1.9, [14, 4, -10]);
    addSoftbox(18, 2.4, 0xfff4e0, 2.6, [0, 16.5, -9]);
    addSoftbox(14, 7, 0xffe8d0, 1.3, [-2, 4, 16]);
  } else if (preset === "clay") {
    addSoftbox(20, 16, 0xffffff, 2.2, [8, 15, 12]);
    addSoftbox(14, 16, 0xe6ecf2, 1.6, [-15, 7, 2]);
    addSoftbox(14, 10, 0xf2f4f7, 1.2, [12, 5, -10]);
  } else {
    // High-contrast Dark Studio softboxes with crisp non-blooming specular strip
    addSoftbox(16, 12, 0xfffaf0, 2.4, [8, 15, 10]);
    addSoftbox(5.5, 18, 0xeaf3ff, 2.2, [-15, 7, -2]);
    addSoftbox(12, 10, 0xfff0d8, 1.7, [14, 5, -9]);
    addSoftbox(19, 2.4, 0xffffff, 2.7, [0, 16.5, -9]);
    addSoftbox(16, 8, 0xf6f8fb, 1.4, [-2, 5, 16]);
  }

  const rt = pmrem.fromScene(envScene, 0.032);
  envScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) m.dispose();
      } else {
        obj.material.dispose();
      }
    }
  });
  pmrem.dispose();
  return rt;
}

/**
 * Generates clean triplanar box-projected millimeter UVs on any BufferGeometry (including
 * boolean/loft/sweep Manifold meshes) so procedural bump & roughness textures never stretch.
 */
export function applyTriplanarBoxUVs(geometry: THREE.BufferGeometry, tileMm = 30): void {
  const pos = geometry.getAttribute("position");
  let norm = geometry.getAttribute("normal");
  if (!pos) return;
  if (!norm) {
    geometry.computeVertexNormals();
    norm = geometry.getAttribute("normal");
  }
  const uvs = new Float32Array(pos.count * 2);
  const invTile = 1 / Math.max(1, tileMm);
  const places = pos.array;
  const normals = norm.array;
  for (let i = 0; i < pos.count; i += 1) {
    const x = places[i * 3]!;
    const y = places[i * 3 + 1]!;
    const z = places[i * 3 + 2]!;
    const ax = Math.abs(normals[i * 3]!);
    const ay = Math.abs(normals[i * 3 + 1]!);
    const az = Math.abs(normals[i * 3 + 2]!);
    if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * invTile;
      uvs[i * 2 + 1] = z * invTile;
    } else if (ax >= ay && ax >= az) {
      uvs[i * 2] = z * invTile;
      uvs[i * 2 + 1] = y * invTile;
    } else {
      uvs[i * 2] = x * invTile;
      uvs[i * 2 + 1] = y * invTile;
    }
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
}

const cachedStudioBackdrops = new Map<Build3DStudioPreset, THREE.CanvasTexture>();
let cachedCutHatchTexture: THREE.CanvasTexture | null = null;

/**
 * Radial studio vignette backdrop tailored to each Editor lighting preset. The renderer's tone curve
 * darkens and saturates near-black, so the dark stops are lighter and greyer than they appear.
 */
export function getEditorStudioBackdrop(
  preset: Build3DStudioPreset = "studio",
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const existing = cachedStudioBackdrops.get(preset);
  if (existing) return existing;
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(256, 224, 24, 256, 256, 365);
  if (preset === "daylight") {
    grad.addColorStop(0, "#eef1f5");
    grad.addColorStop(0.58, "#dce2ea");
    grad.addColorStop(1, "#c5cdd8");
  } else if (preset === "editorial") {
    grad.addColorStop(0, "#2b2928");
    grad.addColorStop(0.56, "#252423");
    grad.addColorStop(1, "#201f1f");
  } else if (preset === "clay") {
    grad.addColorStop(0, "#3c3e41");
    grad.addColorStop(0.58, "#333437");
    grad.addColorStop(1, "#2a2b2c");
  } else {
    grad.addColorStop(0, "#2b2b2d");
    grad.addColorStop(0.55, "#252526");
    grad.addColorStop(1, "#1f1f20");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  cachedStudioBackdrops.set(preset, tex);
  return tex;
}

/**
 * Renders a crisp high-resolution backlit OLED / dial-scale / VU-meter graphic display onto a canvas
 * (supports dynamic live frequency/needle shifts and power-off unlit obsidian glass state).
 */
export function drawDisplayCanvas(
  canvas: HTMLCanvasElement,
  display: Build3DDisplaySpec,
  options?: { readonly powered?: boolean; readonly dialDelta?: number },
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const powered = options?.powered !== false;
  const accent = display.accentColor ?? "#38f5b8";

  // Deep obsidian OLED substrate + subtle recessed inner frame
  ctx.fillStyle = "#070a0f";
  ctx.fillRect(0, 0, W, H);

  if (!powered) {
    // Realistic unlit dark glass with ultra-subtle matrix reflection
    const offGrad = ctx.createLinearGradient(0, 0, W, H);
    offGrad.addColorStop(0, "rgba(255,255,255,0.05)");
    offGrad.addColorStop(0.45, "rgba(255,255,255,0.0)");
    offGrad.addColorStop(1, "rgba(255,255,255,0.03)");
    ctx.fillStyle = offGrad;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(148,163,184,0.14)";
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, W - 36, H - 36);
    return;
  }

  // Subtle CRT/OLED pixel scanline sheen
  ctx.fillStyle = "rgba(56, 245, 184, 0.03)";
  for (let y = 0; y < H; y += 8) {
    ctx.fillRect(0, y, W, 2);
  }

  // Hairline precision screen border
  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.lineWidth = 3;
  ctx.strokeRect(20, 20, W - 40, H - 40);

  // Top telemetry status header
  const padX = 48;
  ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
  ctx.font = "700 34px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText((display.title ?? "T3 AUDIO").toUpperCase(), padX, 74);

  // Signal strength bars (top-right)
  const bars = display.bars ?? [0.35, 0.55, 0.75, 0.9, 1.0];
  const barBaseX = W - padX - bars.length * 22 - 74;
  for (let i = 0; i < bars.length; i += 1) {
    const bh = Math.round(12 + bars[i]! * 32);
    ctx.fillStyle = i < bars.length - 1 ? accent : "rgba(148,163,184,0.35)";
    ctx.fillRect(barBaseX + i * 20, 92 - bh, 12, bh);
  }
  // Battery icon
  const bx = W - padX - 58;
  ctx.strokeStyle = "rgba(226, 232, 240, 0.75)";
  ctx.lineWidth = 3;
  ctx.strokeRect(bx, 58, 50, 28);
  ctx.fillStyle = "rgba(226, 232, 240, 0.75)";
  ctx.fillRect(bx + 50, 66, 6, 12);
  ctx.fillStyle = accent;
  ctx.fillRect(bx + 5, 63, 34, 18);

  // Separator line
  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padX, 114);
  ctx.lineTo(W - padX, 114);
  ctx.stroke();

  // Dynamic numeric readout if value starts with a number & dialDelta shifts it
  let displayVal = display.value ?? "98.5";
  const dialDelta = options?.dialDelta ?? 0;
  const numMatch = /^(\d+(?:\.\d+)?)(.*)$/.exec(displayVal.trim());
  let normalizedPos = 0.48;
  if (numMatch && Math.abs(dialDelta) > 0.001) {
    const baseNum = Number(numMatch[1]);
    const shifted = Math.max(87.5, Math.min(108.0, baseNum + dialDelta * 6.4));
    displayVal = `${shifted.toFixed(1)}${numMatch[2] ?? ""}`;
    normalizedPos = (shifted - 87.5) / (108.0 - 87.5);
  } else if (numMatch) {
    const baseNum = Number(numMatch[1]);
    if (baseNum >= 87 && baseNum <= 108) {
      normalizedPos = (baseNum - 87.5) / (108.0 - 87.5);
    }
  }

  // Hero glowing numeric readout
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 18;
  ctx.fillStyle = "#f8fafc";
  ctx.font = "700 176px Inter, ui-monospace, SFMono-Regular, system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(displayVal, padX, 244);
  ctx.restore();

  // Right-side unit & STEREO badge
  ctx.fillStyle = accent;
  ctx.font = "700 44px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "right";
  ctx.fillText(display.subtitle ?? "MHz", W - padX, 214);
  ctx.fillStyle = "rgba(56, 245, 184, 0.16)";
  ctx.fillRect(W - padX - 186, 254, 186, 46);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(W - padX - 186, 254, 186, 46);
  ctx.fillStyle = accent;
  ctx.font = "700 28px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.fillText("STEREO", W - padX - 93, 278);

  // Bottom analog tuning frequency ruler + glowing orange indicator needle
  const scaleY = 408;
  const scaleW = W - padX * 2;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.36)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(padX, scaleY);
  ctx.lineTo(W - padX, scaleY);
  ctx.stroke();

  const ticks = 28;
  for (let i = 0; i <= ticks; i += 1) {
    const tx = padX + (i / ticks) * scaleW;
    const major = i % 7 === 0;
    ctx.strokeStyle = major ? "rgba(226, 232, 240, 0.8)" : "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = major ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(tx, scaleY - (major ? 22 : 12));
    ctx.lineTo(tx, scaleY + (major ? 10 : 5));
    ctx.stroke();
  }

  // Glowing orange frequency needle
  const nx = padX + Math.max(0.03, Math.min(0.97, normalizedPos)) * scaleW;
  ctx.save();
  ctx.shadowColor = "#f97316";
  ctx.shadowBlur = 14;
  ctx.fillStyle = "#f97316";
  ctx.fillRect(nx - 4, scaleY - 34, 8, 56);
  ctx.restore();
}

/**
 * Subtle 45-degree technical CAD hatch texture applied to Manifold section cut faces
 * so sliced solid walls stand out crisply against hollow interiors.
 */
export function getSectionCutHatchTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  if (cachedCutHatchTexture) return cachedCutHatchTexture;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#c8ccd2";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "rgba(24, 30, 38, 0.34)";
  ctx.lineWidth = 4;
  for (let offset = -size; offset < size * 2; offset += 24) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + size, size);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  cachedCutHatchTexture = tex;
  return tex;
}
