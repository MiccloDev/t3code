import { resolveSpecWorldTransforms, type Aabb3, type Build3DPart } from "./build3d.ts";
import {
  DISPLAY_BACKGROUND,
  DISPLAY_FONT,
  layOutBuild3DDisplay,
  placeBuild3DDecal,
  type DisplayMark,
} from "./build3dDecals.ts";
import type { CompiledBuild3DResult, CompiledBuild3DValidation } from "./build3dManifold.ts";

type Vec3 = readonly [number, number, number];

const DECAL_PIXELS_PER_MM = 12;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const encodeBase64 = ({ buffer, byteOffset, byteLength }: ArrayBufferView<ArrayBuffer>) =>
  Buffer.from(buffer, byteOffset, byteLength).toString("base64");

const isDark = (hex: string) => {
  const digits = hex.length < 7 ? hex.slice(1, 4).replaceAll(/./g, "$&$&") : hex.slice(1, 7);
  const value = Number.parseInt(digits, 16);
  return ((value >> 16) & 255) * 0.3 + ((value >> 8) & 255) * 0.59 + (value & 255) * 0.11 < 140;
};

/** What is painted on a part: its screen, or the label that stands in for one. */
function describeDecal(part: Build3DPart, bounds: Aabb3, turned: (direction: Vec3) => Vec3) {
  const { display, label } = part;
  if (!display && !label) return null;
  const letters = label?.length ?? 0;
  const area = placeBuild3DDecal(part, bounds, display ? undefined : 0.51 + letters * 0.41);
  const width = area.width * DECAL_PIXELS_PER_MM;
  const height = area.height * DECAL_PIXELS_PER_MM;
  const marks: ReadonlyArray<DisplayMark> = display
    ? layOutBuild3DDisplay(display, { width, height })
    : [
        {
          type: "text",
          text: label!,
          x: 0,
          y: height / 2,
          size: height * 0.68,
          maxWidth: width,
          color: isDark(part.color) ? "#ffffff" : "#12181e",
          glow: false,
        },
      ];
  return {
    width,
    height,
    marks,
    background: display ? DISPLAY_BACKGROUND : null,
    centered: !display,
    center: area.center,
    right: turned(area.right),
    up: turned(area.up),
  };
}

/**
 * The page agents are shown of a build: from the front right, from the front, from the back and cut
 * open, drawn from the exact meshes without WebGL, which the browser that opens it may lack.
 */
export function renderCompiledBuild3DPreviewHtml(
  compiled: CompiledBuild3DResult,
  validation: CompiledBuild3DValidation,
  appearance: "light" | "dark" = "light",
  extraMeta?: string,
): string {
  const spec = compiled.spec!;
  const placed = resolveSpecWorldTransforms(
    spec,
    new Map(compiled.parts.map(({ part, mesh }) => [part.id, mesh.localBounds])),
  );

  const parts = compiled.parts.map(({ part, mesh }) => {
    const m = placed.get(part.id)!.matrix;
    const turned = ([x, y, z]: Vec3): Vec3 => [
      m[0]! * x + m[4]! * y + m[8]! * z,
      m[1]! * x + m[5]! * y + m[9]! * z,
      m[2]! * x + m[6]! * y + m[10]! * z,
    ];
    const positions = new Float32Array(mesh.positions.length);
    for (let index = 0; index < positions.length; index += 3) {
      const [x, y, z] = turned([
        mesh.positions[index]!,
        mesh.positions[index + 1]!,
        mesh.positions[index + 2]!,
      ]);
      positions[index] = x + m[12]!;
      positions[index + 1] = y + m[13]!;
      positions[index + 2] = z + m[14]!;
    }
    const decal = describeDecal(part, mesh.localBounds, turned);
    const center = decal && turned(decal.center);
    return {
      color: part.color,
      glow: part.emissive ?? null,
      isShiny: part.material === "metal" || part.material === "brass",
      opacity:
        part.material === "glass" ? Math.min(part.opacity ?? 0.34, 0.34) : (part.opacity ?? 1),
      positions: encodeBase64(positions),
      indices: encodeBase64(new Uint32Array(mesh.indices)),
      decal: center && {
        ...decal,
        center: [center[0] + m[12]!, center[1] + m[13]!, center[2] + m[14]!],
      },
    };
  });

  const isDarkPage = appearance === "dark";
  const page = isDarkPage
    ? { back: "#0f1115", card: "#1b2029", text: "#eef2f6", dim: "#94a3b8", line: "#2b323d" }
    : { back: "#ffffff", card: "#eef1f4", text: "#111827", dim: "#4b5563", line: "#d8dee6" };
  const { report } = validation;
  const count = (severity: string) =>
    report.diagnostics.filter((diagnostic) => diagnostic.severity === severity).length;
  const problems = [
    `${count("error")} errors`,
    `${count("warning")} warnings`,
    ...(extraMeta ? [extraMeta] : []),
  ];
  const { summary } = report;
  const facts = summary
    ? `${summary.partCount} parts · ${summary.widthMm} wide × ${summary.heightMm} high × ${summary.depthMm} deep mm · ${problems.join(" · ")}`
    : problems.join(" · ");
  const payload = JSON.stringify({ parts, overlaps: validation.overlaps }).replaceAll(
    "<",
    "\\u003c",
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; }
  body { background: ${page.back}; color: ${page.text}; font: 13px Inter, system-ui, sans-serif; padding: 12px; }
  h1 { font-size: 15px; }
  p { color: ${page.dim}; margin: 2px 0 10px; }
  .views { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  figure { background: ${page.card}; border: 1px solid ${page.line}; border-radius: 8px; overflow: hidden; position: relative; }
  figcaption { color: ${page.dim}; font-weight: 600; left: 10px; position: absolute; top: 8px; }
  canvas { display: block; height: auto; width: 100%; }
</style>
</head>
<body>
<h1>${escapeHtml(spec.title)}</h1>
<p>${escapeHtml(facts)}</p>
<div class="views"></div>
<script>
const { parts, overlaps } = ${payload};
const WIDTH = 1200, HEIGHT = 860, RAD = Math.PI / 180;
const NOTHING = -1e9, SEE_THROUGH = 0.96;
const bytes = (text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)).buffer;
const rgb = (hex) => {
  const digits = hex.length < 7 ? [...hex.slice(1, 4)].map((digit) => digit + digit).join("") : hex.slice(1, 7);
  const value = parseInt(digits, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
for (const part of parts) {
  part.positions = new Float32Array(bytes(part.positions));
  part.indices = new Uint32Array(bytes(part.indices));
  part.rgb = rgb(part.glow ?? part.color);
  for (let i = 0; i < part.positions.length; i += 1) {
    const axis = i % 3, at = part.positions[i];
    if (at < low[axis]) low[axis] = at;
    if (at > high[axis]) high[axis] = at;
  }
}
// The cut that shows most of the inside goes across the thinner way through.
const cutAxis = high[0] - low[0] >= high[2] - low[2] ? 2 : 0;
const cutAt = (low[cutAxis] + high[cutAxis]) / 2;
const views = [
  { name: "Front right", yaw: 32, pitch: 22 },
  { name: "Front", yaw: 0, pitch: 0 },
  { name: "Back left", yaw: 212, pitch: 26 },
  { name: cutAxis === 2 ? "Front half cut away" : "Right half cut away", yaw: cutAxis === 2 ? 20 : 70, pitch: 16, cut: true },
];

function draw(canvas, view) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const [sy, cy, sp, cp] = [Math.sin(view.yaw * RAD), Math.cos(view.yaw * RAD), Math.sin(view.pitch * RAD), Math.cos(view.pitch * RAD)];
  const right = [cy, 0, -sy], up = [-sy * sp, cp, -cy * sp], toward = [sy * cp, sp, cy * cp];
  let west = 1e9, east = -1e9, south = 1e9, north = -1e9;
  for (const { positions } of parts) {
    for (let i = 0; i < positions.length; i += 3) {
      const point = [positions[i], positions[i + 1], positions[i + 2]];
      if (view.cut) point[cutAxis] = Math.min(point[cutAxis], cutAt);
      const across = dot(point, right), above = dot(point, up);
      if (across < west) west = across; if (across > east) east = across; if (above < south) south = above; if (above > north) north = above;
    }
  }
  const scale = Math.min((WIDTH - 80) / Math.max(1, east - west), (HEIGHT - 100) / Math.max(1, north - south));
  const originX = WIDTH / 2 - ((west + east) / 2) * scale, originY = HEIGHT / 2 + 18 + ((south + north) / 2) * scale;

  const image = ctx.createImageData(WIDTH, HEIGHT), out = image.data;
  const depth = new Float32Array(WIDTH * HEIGHT).fill(NOTHING), owner = new Uint16Array(WIDTH * HEIGHT);
  const facing = new Int8Array(WIDTH * HEIGHT * 3);
  const ownDepth = new Float32Array(WIDTH * HEIGHT), ownColor = new Uint32Array(WIDTH * HEIGHT), ownFacing = new Int8Array(WIDTH * HEIGHT * 3);

  const drawPart = (part, number) => {
    const { positions, indices } = part, count = positions.length / 3;
    const seen = new Float32Array(count * 3);
    let left = WIDTH, top = HEIGHT, rightmost = -1, bottom = -1;
    for (let i = 0; i < count; i += 1) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      const px = originX + (x * right[0] + z * right[2]) * scale, py = originY - (x * up[0] + y * up[1] + z * up[2]) * scale;
      seen[i * 3] = px; seen[i * 3 + 1] = py; seen[i * 3 + 2] = x * toward[0] + y * toward[1] + z * toward[2];
      if (px < left) left = px; if (px > rightmost) rightmost = px; if (py < top) top = py; if (py > bottom) bottom = py;
    }
    left = Math.max(0, Math.floor(left)); top = Math.max(0, Math.floor(top));
    rightmost = Math.min(WIDTH - 1, Math.ceil(rightmost)); bottom = Math.min(HEIGHT - 1, Math.ceil(bottom));
    for (let y = top; y <= bottom; y += 1) ownDepth.fill(NOTHING, y * WIDTH + left, y * WIDTH + rightmost + 1);

    const [r, g, b] = part.rgb;
    for (let t = 0; t < indices.length; t += 3) {
      const i = indices[t] * 3, j = indices[t + 1] * 3, k = indices[t + 2] * 3;
      const ax = seen[i], ay = seen[i + 1], bx = seen[j], by = seen[j + 1], qx = seen[k], qy = seen[k + 1];
      const area = (bx - ax) * (qy - ay) - (qx - ax) * (by - ay);
      if (Math.abs(area) < 1e-4) continue;
      const isBack = area > 0;
      // Only a cut shows the far side of a surface, where it looks into solid material.
      if (isBack && !view.cut) continue;
      const u = [positions[j] - positions[i], positions[j + 1] - positions[i + 1], positions[j + 2] - positions[i + 2]];
      const v = [positions[k] - positions[i], positions[k + 1] - positions[i + 1], positions[k + 2] - positions[i + 2]];
      const n = cross(u, v), size = Math.hypot(...n) || 1;
      const nx = n[0] / size, ny = n[1] / size, nz = n[2] / size;
      const side = nx * right[0] + nz * right[2], rise = nx * up[0] + ny * up[1] + nz * up[2], front = nx * toward[0] + ny * toward[1] + nz * toward[2];
      let light = 0.42 + 0.34 * Math.max(0, side * -0.38 + rise * 0.62 + front * 0.68) + 0.2 * Math.max(0, front) + 0.08 * ny;
      let shine = 0;
      if (part.isShiny) { light = light * 0.72 + 0.34 * Math.abs(rise); shine = 90 * Math.pow(Math.max(0, side * -0.2 + rise * 0.42 + front * 0.88), 18); }
      if (part.glow) light = 1;
      const color = (255 << 24) | (Math.min(255, b * light + shine) << 16) | (Math.min(255, g * light + shine) << 8) | Math.min(255, r * light + shine);

      const x0 = Math.max(left, Math.ceil(Math.min(ax, bx, qx) - 0.5)), x1 = Math.min(rightmost, Math.floor(Math.max(ax, bx, qx) - 0.5));
      const y0 = Math.max(top, Math.ceil(Math.min(ay, by, qy) - 0.5)), y1 = Math.min(bottom, Math.floor(Math.max(ay, by, qy) - 0.5));
      const stepA = (by - qy) / area, stepB = (qy - ay) / area;
      const [az, bz, qz] = [seen[i + 2], seen[j + 2], seen[k + 2]];
      const [ac, bc, qc] = [positions[i + cutAxis], positions[j + cutAxis], positions[k + cutAxis]];
      for (let y = y0; y <= y1; y += 1) {
        let wa = ((bx - x0 - 0.5) * (qy - y - 0.5) - (qx - x0 - 0.5) * (by - y - 0.5)) / area;
        let wb = ((qx - x0 - 0.5) * (ay - y - 0.5) - (ax - x0 - 0.5) * (qy - y - 0.5)) / area;
        for (let x = x0, at = y * WIDTH + x0; x <= x1; x += 1, at += 1, wa += stepA, wb += stepB) {
          const wc = 1 - wa - wb;
          if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
          if (view.cut && wa * ac + wb * bc + wc * qc > cutAt) continue;
          const z = wa * az + wb * bz + wc * qz;
          if (z <= ownDepth[at]) continue;
          ownDepth[at] = z; ownColor[at] = isBack ? 0 : color;
          ownFacing[at * 3] = side * 127; ownFacing[at * 3 + 1] = rise * 127; ownFacing[at * 3 + 2] = front * 127;
        }
      }
    }

    const alpha = part.opacity;
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left, at = y * WIDTH + left; x <= rightmost; x += 1, at += 1) {
        let z = ownDepth[at];
        if (z === NOTHING) continue;
        let color = ownColor[at];
        const isCutFace = color === 0;
        if (isCutFace) {
          const across = (x + 0.5 - originX) / scale, above = (originY - y - 0.5) / scale;
          z = (cutAt - across * right[cutAxis] - above * up[cutAxis]) / toward[cutAxis];
          color = (255 << 24) | ((b * 0.8 + 45) << 16) | ((g * 0.8 + 45) << 8) | (r * 0.8 + 45);
        }
        if (z <= depth[at]) continue;
        const pixel = at * 4, hidden = alpha < SEE_THROUGH ? 1 - alpha : 0;
        out[pixel] = (color & 255) * (1 - hidden) + out[pixel] * hidden;
        out[pixel + 1] = ((color >> 8) & 255) * (1 - hidden) + out[pixel + 1] * hidden;
        out[pixel + 2] = ((color >> 16) & 255) * (1 - hidden) + out[pixel + 2] * hidden;
        out[pixel + 3] = Math.max(out[pixel + 3], hidden ? 90 : 255);
        if (hidden) continue;
        depth[at] = z; owner[at] = number * 2 + (isCutFace ? 1 : 0) + 1;
        facing[at * 3] = isCutFace ? 0 : ownFacing[at * 3]; facing[at * 3 + 1] = isCutFace ? 0 : ownFacing[at * 3 + 1]; facing[at * 3 + 2] = isCutFace ? 127 : ownFacing[at * 3 + 2];
      }
    }
  };

  parts.forEach((part, number) => { if (part.opacity >= SEE_THROUGH) drawPart(part, number); });

  // Lines where one part meets another, and thinner ones along the edges of a part.
  const darken = (at, by) => { const pixel = at * 4; for (let c = 0; c < 3; c += 1) out[pixel + c] *= 1 - by; out[pixel + 3] = 255; };
  for (let y = 1; y < HEIGHT; y += 1) {
    for (let x = 1, at = y * WIDTH + 1; x < WIDTH; x += 1, at += 1) {
      let line = 0;
      for (const other of [at - 1, at - WIDTH]) {
        if (owner[at] !== owner[other]) { line = 0.75; continue; }
        if (!owner[at]) continue;
        const bend = facing[at * 3] * facing[other * 3] + facing[at * 3 + 1] * facing[other * 3 + 1] + facing[at * 3 + 2] * facing[other * 3 + 2];
        if (bend < 0.8 * 16129 || Math.abs(depth[at] - depth[other]) * scale > 14) line = Math.max(line, 0.34);
      }
      if (line) darken(at, line);
    }
  }
  parts.forEach((part, number) => { if (part.opacity < SEE_THROUGH) drawPart(part, number); });

  for (const { decal } of view.cut ? [] : parts) {
    if (!decal) continue;
    const outward = cross(decal.right, decal.up), slant = dot(outward, toward);
    if (slant < 0.08) continue;
    const mm = 1 / ${DECAL_PIXELS_PER_MM};
    const [rx, ry, ux, uy] = [dot(decal.right, right), -dot(decal.right, up), dot(decal.up, right), -dot(decal.up, up)].map((n) => n * scale * mm);
    const centerX = originX + dot(decal.center, right) * scale, centerY = originY - dot(decal.center, up) * scale;
    const layer = new OffscreenCanvas(WIDTH, HEIGHT).getContext("2d", { willReadFrequently: true });
    layer.setTransform(rx, ry, -ux, -uy, centerX - (rx * decal.width) / 2 + (ux * decal.height) / 2, centerY - (ry * decal.width) / 2 + (uy * decal.height) / 2);
    if (decal.background) { layer.fillStyle = decal.background; layer.fillRect(0, 0, decal.width, decal.height); }
    layer.textBaseline = "middle"; layer.textAlign = decal.centered ? "center" : "left";
    for (const mark of decal.marks) {
      layer.fillStyle = mark.color;
      if (mark.type === "bar") { layer.fillRect(mark.x, mark.y, mark.width, mark.height); continue; }
      layer.font = "700 " + mark.size + "px " + ${JSON.stringify(DISPLAY_FONT)};
      layer.fillText(mark.text, decal.centered ? decal.width / 2 : mark.x, mark.y, mark.maxWidth);
    }
    const reachX = (Math.abs(rx) * decal.width + Math.abs(ux) * decal.height) / 2 + 2, reachY = (Math.abs(ry) * decal.width + Math.abs(uy) * decal.height) / 2 + 2;
    const x0 = Math.max(0, Math.floor(centerX - reachX)), y0 = Math.max(0, Math.floor(centerY - reachY));
    const x1 = Math.min(WIDTH, Math.ceil(centerX + reachX)), y1 = Math.min(HEIGHT, Math.ceil(centerY + reachY));
    if (x1 <= x0 || y1 <= y0) continue;
    const paint = layer.getImageData(x0, y0, x1 - x0, y1 - y0).data, plane = dot(outward, decal.center);
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const from = ((y - y0) * (x1 - x0) + x - x0) * 4, alpha = paint[from + 3] / 255;
        if (!alpha) continue;
        const across = (x + 0.5 - originX) / scale, above = (originY - y - 0.5) / scale;
        const z = (plane - across * dot(outward, right) - above * dot(outward, up)) / slant;
        const at = y * WIDTH + x, pixel = at * 4;
        if (z < depth[at] - 0.4) continue;
        for (let c = 0; c < 3; c += 1) out[pixel + c] = paint[from + c] * alpha + out[pixel + c] * (1 - alpha);
        out[pixel + 3] = Math.max(out[pixel + 3], paint[from + 3]);
      }
    }
  }
  ctx.putImageData(image, 0, 0);

  // Where two parts are in the same place.
  ctx.strokeStyle = "#e11d2e"; ctx.lineWidth = 3;
  for (const { min, max } of overlaps) {
    const points = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => [n & 1 ? max[0] : min[0], n & 2 ? max[1] : min[1], n & 4 ? max[2] : min[2]]).map((point) => [originX + dot(point, right) * scale, originY - dot(point, up) * scale]);
    ctx.beginPath();
    for (const [from, to] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) { ctx.moveTo(...points[from]); ctx.lineTo(...points[to]); }
    ctx.stroke();
  }
}

for (const view of views) {
  const figure = document.createElement("figure"), caption = document.createElement("figcaption"), canvas = document.createElement("canvas");
  caption.textContent = view.name; canvas.width = WIDTH; canvas.height = HEIGHT;
  figure.append(canvas, caption); document.querySelector(".views").append(figure);
  draw(canvas, view);
}
</script>
</body>
</html>`;
}
