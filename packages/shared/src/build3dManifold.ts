import Module, {
  type CrossSection,
  type Manifold,
  type ManifoldToplevel,
  type SimplePolygon,
  type Vec2,
} from "manifold-3d";
import {
  expandPatternInstances,
  inferPartFabrication,
  parseBuild3DDisplay,
  parseBuild3DGuide,
  parseBuild3DMotion,
  resolveSpecWorldTransforms,
  validateBuild3DSpec,
  type Aabb3,
  type Build3DCutout,
  type Build3DFabrication,
  type Build3DLabelFace,
  type Build3DMaterialKind,
  type Build3DOverlapBox,
  type Build3DPart,
  type Build3DPartFabrication,
  type Build3DSpec,
  type Build3DStressHint,
  type Build3DValidationReport,
} from "./build3d.ts";

export interface CompiledManifoldMesh {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
  readonly localBounds: Aabb3;
}

export interface CompiledBuild3DPart {
  readonly part: Build3DPart;
  readonly mesh: CompiledManifoldMesh;
}

export interface CadParamDefinition {
  readonly key: string;
  readonly label: string;
  readonly defaultValue: number;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit?: string | undefined;
}

export interface CompiledBuild3DResult {
  readonly ok: boolean;
  readonly error: string | null;
  readonly spec: Build3DSpec | null;
  readonly parts: ReadonlyArray<CompiledBuild3DPart>;
  readonly paramDefs?: ReadonlyArray<CadParamDefinition> | undefined;
  readonly usedBrep?: boolean | undefined;
}

const MAX_CAD_OPS = 3600;
const DEG_TO_RAD = Math.PI / 180;

let manifoldPromise: Promise<ManifoldToplevel> | null = null;

/**
 * Lazily initializes the Manifold-3D C++ WASM kernel once per runtime.
 * In browser builds, pass `wasmUrl` (from `import wasmUrl from "manifold-3d/manifold.wasm?url"`).
 */
function initManifoldKernel(options?: {
  readonly wasmUrl?: string | undefined;
}): Promise<ManifoldToplevel> {
  if (!manifoldPromise) {
    const config = options?.wasmUrl ? { locateFile: () => options.wasmUrl! } : undefined;
    manifoldPromise = Module(config).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return manifoldPromise;
}

class ManifoldScope {
  readonly wasm: ManifoldToplevel;
  private readonly manifolds = new Set<Manifold>();
  private readonly sections = new Set<CrossSection>();
  private opCount = 0;

  constructor(wasm: ManifoldToplevel) {
    this.wasm = wasm;
  }

  private tickOp(): void {
    this.opCount += 1;
    if (this.opCount > MAX_CAD_OPS) {
      throw new Error(`CAD script exceeded ${MAX_CAD_OPS} geometry operations.`);
    }
  }

  trackM(m: Manifold): Manifold {
    this.tickOp();
    this.manifolds.add(m);
    return m;
  }

  trackCS(cs: CrossSection): CrossSection {
    this.tickOp();
    this.sections.add(cs);
    return cs;
  }

  dispose(): void {
    for (const m of this.manifolds) {
      try {
        m.delete();
      } catch {
        // Ignore already freed handles
      }
    }
    this.manifolds.clear();
    for (const cs of this.sections) {
      try {
        cs.delete();
      } catch {
        // Ignore already freed handles
      }
    }
    this.sections.clear();
  }
}

/**
 * Extracts a compact indexed triangle mesh from a C++ Manifold solid.
 */
function extractManifoldMesh(solid: Manifold): CompiledManifoldMesh {
  const raw = solid.getMesh();
  const numVert = raw.numVert;
  const numProp = raw.numProp;
  const positions = new Float32Array(numVert * 3);
  for (let i = 0; i < numVert; i += 1) {
    const base = i * numProp;
    positions[i * 3] = raw.vertProperties[base]!;
    positions[i * 3 + 1] = raw.vertProperties[base + 1]!;
    positions[i * 3 + 2] = raw.vertProperties[base + 2]!;
  }
  const indices = new Uint32Array(raw.triVerts);
  const box = solid.boundingBox();
  const volumeMm3 = Math.max(0, solid.volume());
  const surfaceAreaMm2 = Math.max(0, solid.surfaceArea());
  return {
    positions,
    indices,
    volumeMm3,
    surfaceAreaMm2,
    localBounds: {
      min: [box.min[0], box.min[1], box.min[2]],
      max: [box.max[0], box.max[1], box.max[2]],
    },
  };
}

/**
 * Slices a raw watertight mesh cleanly along a plane in C++ Manifold, producing a watertight
 * solid mesh with automatically capped cut faces in that part's own geometry!
 */
export async function sliceMeshWithManifold(
  mesh: CompiledManifoldMesh,
  normal: readonly [number, number, number],
  offset: number,
  options?: { readonly wasmUrl?: string | undefined },
): Promise<CompiledManifoldMesh | null> {
  const wasm = await initManifoldKernel(options);
  const scope = new ManifoldScope(wasm);
  try {
    const solid = scope.trackM(
      new wasm.Manifold(
        new wasm.Mesh({
          numProp: 3,
          vertProperties: mesh.positions,
          triVerts: mesh.indices,
        }),
      ),
    );
    const trimmed = scope.trackM(solid.trimByPlane([normal[0], normal[1], normal[2]], offset));
    if (trimmed.isEmpty()) return null;
    return extractManifoldMesh(trimmed);
  } catch {
    return null;
  } finally {
    scope.dispose();
  }
}

export interface SlicedManifoldPart {
  readonly body: CompiledManifoldMesh;
  readonly capPositions: Float32Array;
  readonly capIndices: Uint32Array;
}

/**
 * Slices a raw watertight mesh along a plane in C++ Manifold and separates the newly generated
 * planar cut-face triangles (`capPositions`/`capIndices`) from exterior faces (`body`) so the
 * viewport can render distinct machined cut-face shading with zero z-fighting.
 */
export async function sliceMeshWithManifoldSplit(
  mesh: CompiledManifoldMesh,
  normal: readonly [number, number, number],
  offset: number,
  options?: { readonly wasmUrl?: string | undefined },
): Promise<SlicedManifoldPart | null> {
  const sliced = await sliceMeshWithManifold(mesh, normal, offset, options);
  if (!sliced) return null;

  const nl = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nl;
  const ny = normal[1] / nl;
  const nz = normal[2] / nl;
  const normOffset = offset / nl;

  const pos = sliced.positions;
  const idx = sliced.indices;
  const bodyIndices: number[] = [];
  const capIndices: number[] = [];

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t]!;
    const i1 = idx[t + 1]!;
    const i2 = idx[t + 2]!;
    const ax = pos[i0 * 3]!;
    const ay = pos[i0 * 3 + 1]!;
    const az = pos[i0 * 3 + 2]!;
    const bx = pos[i1 * 3]!;
    const by = pos[i1 * 3 + 1]!;
    const bz = pos[i1 * 3 + 2]!;
    const cx = pos[i2 * 3]!;
    const cy = pos[i2 * 3 + 1]!;
    const cz = pos[i2 * 3 + 2]!;

    const d0 = Math.abs(ax * nx + ay * ny + az * nz - normOffset);
    const d1 = Math.abs(bx * nx + by * ny + bz * nz - normOffset);
    const d2 = Math.abs(cx * nx + cy * ny + cz * nz - normOffset);

    let isCap = false;
    if (d0 < 0.06 && d1 < 0.06 && d2 < 0.06) {
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const tnx = uy * vz - uz * vy;
      const tny = uz * vx - ux * vz;
      const tnz = ux * vy - uy * vx;
      const tl = Math.hypot(tnx, tny, tnz);
      if (tl > 1e-8 && (tnx * nx + tny * ny + tnz * nz) / tl < -0.96) {
        isCap = true;
      }
    }

    if (isCap) {
      capIndices.push(i0, i1, i2);
    } else {
      bodyIndices.push(i0, i1, i2);
    }
  }

  return {
    body: {
      ...sliced,
      indices: new Uint32Array(bodyIndices),
    },
    capPositions: sliced.positions,
    capIndices: new Uint32Array(capIndices),
  };
}

export interface LayerContourLoop {
  readonly partId: string;
  readonly color: string;
  readonly points: ReadonlyArray<readonly [number, number]>;
}

export interface LayerToolpathResult {
  readonly outerLoops: ReadonlyArray<LayerContourLoop>;
  readonly innerLoops: ReadonlyArray<LayerContourLoop>;
  readonly infillSegments: ReadonlyArray<readonly [number, number, number, number]>;
}

function clipLineToPolygons(
  polys: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  angleRad: number,
  spacingMm: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): Array<readonly [number, number, number, number]> {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  // Rotate polygons into scanline frame where infill lines are horizontal (constant v)
  const rotPolys = polys.map((poly) =>
    poly.map(([x, z]) => [x * cosA + z * sinA, -x * sinA + z * cosA] as const),
  );
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const [cx, cz] of [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ] as const) {
    const v = -cx * sinA + cz * cosA;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const segs: Array<readonly [number, number, number, number]> = [];
  const startV = Math.ceil(vMin / spacingMm) * spacingMm;
  for (let v = startV; v <= vMax; v += spacingMm) {
    const xs: number[] = [];
    for (const poly of rotPolys) {
      const n = poly.length;
      for (let i = 0; i < n; i += 1) {
        const a = poly[i]!;
        const b = poly[(i + 1) % n]!;
        if ((a[1] <= v && b[1] > v) || (b[1] <= v && a[1] > v)) {
          const t = (v - a[1]) / (b[1] - a[1]);
          xs.push(a[0] + t * (b[0] - a[0]));
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const u0 = xs[i]!;
      const u1 = xs[i + 1]!;
      if (u1 - u0 < 0.6) continue;
      // Rotate back to world (x, z)
      const x0 = u0 * cosA - v * sinA;
      const z0 = u0 * sinA + v * cosA;
      const x1 = u1 * cosA - v * sinA;
      const z1 = u1 * sinA + v * cosA;
      segs.push([x0, z0, x1, z1]);
      if (segs.length >= 600) return segs;
    }
  }
  return segs;
}

/**
 * Computes real slicer toolpaths at world height `yMm`: outer wall perimeter, offset inner
 * wall perimeter (`CrossSection.offset(-0.44)`), and clipped 20% alternating grid infill lines!
 */
export async function sliceAssemblyLayerToolpaths(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  yMm: number,
  options?: {
    readonly wasmUrl?: string | undefined;
    readonly infillSpacingMm?: number | undefined;
  },
): Promise<LayerToolpathResult> {
  const wasm = await initManifoldKernel(options);
  const scope = new ManifoldScope(wasm);
  try {
    const localBounds = new Map<string, Aabb3>(
      Array.from(meshesByPartId.entries()).map(([id, m]) => [id, m.localBounds]),
    );
    const worldMap = resolveSpecWorldTransforms(spec, localBounds);
    const outerLoops: LayerContourLoop[] = [];
    const innerLoops: LayerContourLoop[] = [];
    const infillSegments: Array<readonly [number, number, number, number]> = [];
    const spacing = Math.max(1.8, options?.infillSpacingMm ?? 3.4);
    const layerIdx = Math.max(0, Math.round(yMm / 0.2));
    const angleRad = layerIdx % 2 === 0 ? Math.PI / 4 : -Math.PI / 4;

    for (const part of spec.parts) {
      const mesh = meshesByPartId.get(part.id);
      const world = worldMap.get(part.id);
      if (!mesh || !world) continue;
      if (yMm < world.worldAabb.min[1] - 0.05 || yMm > world.worldAabb.max[1] + 0.05) continue;

      const localSolid = scope.trackM(
        new wasm.Manifold(
          new wasm.Mesh({
            numProp: 3,
            vertProperties: mesh.positions,
            triVerts: mesh.indices,
          }),
        ),
      );
      const m = world.matrix;
      const worldSolid = scope.trackM(
        localSolid.transform([
          m[0]!,
          m[1]!,
          m[2]!,
          m[3]!,
          m[4]!,
          m[5]!,
          m[6]!,
          m[7]!,
          m[8]!,
          m[9]!,
          m[10]!,
          m[11]!,
          m[12]!,
          m[13]!,
          m[14]!,
          m[15]!,
        ]),
      );
      const zUpSolid = scope.trackM(worldSolid.rotate([90, 0, 0]));
      const section = scope.trackCS(zUpSolid.slice(yMm));
      if (section.isEmpty()) continue;

      for (const poly of section.toPolygons()) {
        if (poly.length < 3) continue;
        outerLoops.push({
          partId: part.id,
          color: part.color,
          points: poly.map(([x, negZ]) => [x, -negZ] as const),
        });
      }

      // Inner wall perimeter (0.44mm nozzle width inset)
      try {
        const inner = scope.trackCS(section.offset(-0.44, "Round", 2, 8));
        if (!inner.isEmpty()) {
          for (const poly of inner.toPolygons()) {
            if (poly.length < 3) continue;
            innerLoops.push({
              partId: part.id,
              color: part.color,
              points: poly.map(([x, negZ]) => [x, -negZ] as const),
            });
          }
          // Clipped alternating 45° / -45° infill lattice inside the second wall inset
          const infillRegion = scope.trackCS(section.offset(-0.92, "Round", 2, 6));
          if (!infillRegion.isEmpty()) {
            const worldPolys = infillRegion
              .toPolygons()
              .filter((p) => p.length >= 3)
              .map((p) => p.map(([x, negZ]) => [x, -negZ] as const));
            if (worldPolys.length > 0 && infillSegments.length < 600) {
              const segs = clipLineToPolygons(
                worldPolys,
                angleRad,
                spacing,
                world.worldAabb.min[0],
                world.worldAabb.max[0],
                world.worldAabb.min[2],
                world.worldAabb.max[2],
              );
              infillSegments.push(...segs);
            }
          }
        }
      } catch {
        // Skip offset/infill on ultra-thin slivers where inset collapses cleanly to empty
      }
    }
    return { outerLoops, innerLoops, infillSegments };
  } catch {
    return { outerLoops: [], innerLoops: [], infillSegments: [] };
  } finally {
    scope.dispose();
  }
}

/**
 * Computes exact horizontal Manifold 2D cross-section contour loops at world height `yMm`
 * for real layer-by-layer 3D print slicing inspection.
 */
export async function sliceAssemblyLayerContours(
  spec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  yMm: number,
  options?: { readonly wasmUrl?: string | undefined },
): Promise<ReadonlyArray<LayerContourLoop>> {
  const result = await sliceAssemblyLayerToolpaths(spec, meshesByPartId, yMm, options);
  return result.outerLoops;
}

function makeRoundedRectCS(
  scope: ManifoldScope,
  w: number,
  h: number,
  cornerRadius: number,
  segments = 36,
): CrossSection {
  const { CrossSection: CS } = scope.wasm;
  const r = Math.min(Math.max(0, cornerRadius), w * 0.48, h * 0.48);
  if (r <= 0.05) {
    return scope.trackCS(CS.square([w, h], true));
  }
  const inner = scope.trackCS(
    CS.square([Math.max(0.1, w - r * 2), Math.max(0.1, h - r * 2)], true),
  );
  return scope.trackCS(inner.offset(r, "Round", 2, segments));
}

function makeRoundedBoxManifold(
  scope: ManifoldScope,
  w: number,
  h: number,
  d: number,
  bevel: number,
): Manifold {
  const { Manifold: M } = scope.wasm;
  const r = Math.min(Math.max(0, bevel), Math.min(w, h, d) * 0.45);
  if (r <= 0.05) {
    return scope.trackM(M.cube([w, h, d], true));
  }
  const hx = Math.max(0.05, w / 2 - r);
  const hy = Math.max(0.05, h / 2 - r);
  const hz = Math.max(0.05, d / 2 - r);
  const baseSphere = scope.trackM(M.sphere(r, 20));
  const corners: Manifold[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        corners.push(scope.trackM(baseSphere.translate([sx * hx, sy * hy, sz * hz])));
      }
    }
  }
  return scope.trackM(M.hull(corners));
}

function makeRoundedPlateManifold(
  scope: ManifoldScope,
  w: number,
  h: number,
  d: number,
  cornerRadius: number,
  bevel: number,
  holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): Manifold {
  const { Manifold: M, CrossSection: CS } = scope.wasm;
  const safeBevel = Math.min(Math.max(0, bevel), Math.min(w, h, d) * 0.36);

  let body: Manifold;
  if (safeBevel <= 0.05) {
    const cs = makeRoundedRectCS(scope, w, h, cornerRadius, 40);
    body = scope.trackM(cs.extrude(d, 0, 0, 1, true));
  } else {
    // True watertight smooth 3-step beveled perimeter via convex hull of inset caps + mid band.
    const midDepth = Math.max(0.1, d - safeBevel * 2);
    const outerCS = makeRoundedRectCS(scope, w, h, cornerRadius, 40);
    const mid = scope.trackM(outerCS.extrude(midDepth, 0, 0, 1, true));
    const capW = Math.max(0.4, w - safeBevel * 2);
    const capH = Math.max(0.4, h - safeBevel * 2);
    const capR = Math.max(0, cornerRadius - safeBevel);
    const capCS = makeRoundedRectCS(scope, capW, capH, capR, 40);
    const capThin = scope.trackM(capCS.extrude(d, 0, 0, 1, true));
    // Intermediate 45-deg smooth shoulder ring makes the bevel genuinely rounded, not just chamfered.
    const shOffset = safeBevel * 0.29;
    const shDepth = Math.max(0.1, d - safeBevel * 0.58);
    const shCS = makeRoundedRectCS(
      scope,
      Math.max(0.4, w - shOffset * 2),
      Math.max(0.4, h - shOffset * 2),
      Math.max(0, cornerRadius - shOffset),
      40,
    );
    const shoulder = scope.trackM(shCS.extrude(shDepth, 0, 0, 1, true));
    body = scope.trackM(M.hull([mid, shoulder, capThin]));
  }

  if (holes && holes.length > 0) {
    const holeSolids: Manifold[] = [];
    for (const holePts of holes) {
      if (holePts.length < 3) continue;
      const poly: SimplePolygon = holePts.map(([x, y]) => [x, y]);
      const hcs = scope.trackCS(new CS([poly]));
      if (!hcs.isEmpty()) {
        holeSolids.push(scope.trackM(hcs.extrude(d + 4, 0, 0, 1, true)));
      }
    }
    if (holeSolids.length > 0) {
      const unionHoles =
        holeSolids.length === 1 ? holeSolids[0]! : scope.trackM(M.union(holeSolids));
      body = scope.trackM(body.subtract(unionHoles));
    }
  }

  return body;
}

function makeCylinderYManifold(
  scope: ManifoldScope,
  radiusLow: number,
  height: number,
  options?: {
    readonly radiusHigh?: number | undefined;
    readonly bevel?: number | undefined;
    readonly segments?: number | undefined;
  },
): Manifold {
  const { Manifold: M, CrossSection: CS } = scope.wasm;
  const rLow = Math.max(0.1, radiusLow);
  const rHigh = Math.max(0, options?.radiusHigh ?? rLow);
  const h = Math.max(0.1, height);
  const segs = Math.max(12, Math.min(96, Math.round(options?.segments ?? 48)));
  const bevel = Math.min(Math.max(0, options?.bevel ?? 0), Math.min(rLow, h) * 0.35);

  let zCyl: Manifold;
  if (bevel > 0.05 && Math.abs(rLow - rHigh) < 0.01) {
    const hh = h / 2;
    const poly: SimplePolygon = [
      [0, -hh],
      [Math.max(0.05, rLow - bevel), -hh],
      [rLow, -hh + bevel],
      [rLow, hh - bevel],
      [Math.max(0.05, rLow - bevel), hh],
      [0, hh],
    ];
    const cs = scope.trackCS(new CS([poly]));
    zCyl = scope.trackM(cs.revolve(segs));
  } else {
    zCyl = scope.trackM(M.cylinder(h, rLow, rHigh, segs, true));
  }
  // Manifold cylinders/revolves are Z-up; rotate -90° around X so axis aligns with +Y!
  return scope.trackM(zCyl.rotate([-90, 0, 0]));
}

function makeTubeZManifold(
  scope: ManifoldScope,
  outerRadius: number,
  innerRadius: number,
  depth: number,
  bevel = 0,
  segments = 48,
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const rOut = Math.max(0.25, outerRadius);
  const rIn = Math.min(rOut * 0.9, Math.max(0.05, innerRadius));
  const d = Math.max(0.2, depth);
  const segs = Math.max(12, Math.min(96, Math.round(segments)));
  const b = Math.min(Math.max(0, bevel), (rOut - rIn) * 0.3, d * 0.25);

  if (b > 0.05) {
    const hd = d / 2;
    const poly: SimplePolygon = [
      [rIn + b * 0.5, -hd],
      [rOut - b, -hd],
      [rOut, -hd + b],
      [rOut, hd - b],
      [rOut - b, hd],
      [rIn + b * 0.5, hd],
      [rIn, hd - b * 0.5],
      [rIn, -hd + b * 0.5],
    ];
    const cs = scope.trackCS(new CS([poly]));
    return scope.trackM(cs.revolve(segs));
  }
  const outer = scope.trackCS(CS.circle(rOut, segs));
  const inner = scope.trackCS(CS.circle(rIn, segs));
  const ring = scope.trackCS(outer.subtract(inner));
  return scope.trackM(ring.extrude(d, 0, 0, 1, true));
}

function makeTorusManifold(
  scope: ManifoldScope,
  majorR: number,
  tubeR: number,
  segments = 44,
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const r = Math.max(0.2, tubeR);
  const R = Math.max(r + 0.1, majorR);
  const circle = scope.trackCS(CS.circle(r, 24));
  const shifted = scope.trackCS(circle.translate([R, 0]));
  return scope.trackM(shifted.revolve(segments));
}

function makeCapsuleYManifold(scope: ManifoldScope, radius: number, height: number): Manifold {
  const { Manifold: M } = scope.wasm;
  const r = Math.max(0.15, radius);
  const halfLen = Math.max(0.05, height / 2 - r);
  const s = scope.trackM(M.sphere(r, 28));
  return scope.trackM(
    M.hull([
      scope.trackM(s.translate([0, -halfLen, 0])),
      scope.trackM(s.translate([0, halfLen, 0])),
    ]),
  );
}

function makeLatheYManifold(
  scope: ManifoldScope,
  profile: ReadonlyArray<readonly [number, number]>,
  degrees = 360,
  segments = 48,
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const poly: SimplePolygon = [];
  const first = profile[0]!;
  if (first[0] > 0.01) poly.push([0, first[1]]);
  for (const [r, y] of profile) poly.push([Math.max(0, r), y]);
  const last = profile[profile.length - 1]!;
  if (last[0] > 0.01) poly.push([0, last[1]]);

  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of poly) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const cy = (minY + maxY) / 2;
  const centered: SimplePolygon = poly.map(([r, y]) => [r, y - cy]);
  const cs = scope.trackCS(new CS([centered]));
  const revolvedZ = scope.trackM(cs.revolve(segments, degrees));
  return scope.trackM(revolvedZ.rotate([-90, 0, 0]));
}

function makeExtrudePolygonManifold(
  scope: ManifoldScope,
  points: ReadonlyArray<readonly [number, number]>,
  depth: number,
  options?: {
    readonly holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>> | undefined;
    readonly centerXy?: boolean | undefined;
    readonly twist?: number | undefined;
    readonly scaleTop?: number | readonly [number, number] | undefined;
    readonly divisions?: number | undefined;
  },
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const cx = options?.centerXy === false ? 0 : (minX + maxX) / 2;
  const cy = options?.centerXy === false ? 0 : (minY + maxY) / 2;

  const outerPoly: SimplePolygon = points.map(([x, y]) => [x - cx, y - cy]);
  let cs = scope.trackCS(new CS([outerPoly]));

  if (options?.holes) {
    for (const hole of options.holes) {
      if (hole.length < 3) continue;
      const hPoly: SimplePolygon = hole.map(([x, y]) => [x - cx, y - cy]);
      const hcs = scope.trackCS(new CS([hPoly]));
      if (!hcs.isEmpty()) {
        cs = scope.trackCS(cs.subtract(hcs));
      }
    }
  }

  const scaleTop = options?.scaleTop;
  const manifoldScaleTop: Vec2 | number = Array.isArray(scaleTop)
    ? [scaleTop[0], scaleTop[1]]
    : typeof scaleTop === "number"
      ? scaleTop
      : 1;
  return scope.trackM(
    cs.extrude(
      Math.max(0.2, depth),
      Math.max(0, Math.round(options?.divisions ?? 0)),
      options?.twist ?? 0,
      manifoldScaleTop,
      true,
    ),
  );
}

function makeCutoutManifold(scope: ManifoldScope, cutout: Build3DCutout): Manifold {
  const [w, h, d] = cutout.size;
  switch (cutout.shape) {
    case "rounded-rect":
      return makeRoundedPlateManifold(
        scope,
        w,
        h,
        d,
        cutout.cornerRadius ?? Math.min(w, h) * 0.2,
        cutout.bevel ?? 0,
      );
    case "cylinder":
      return makeCylinderYManifold(scope, w / 2, h, { segments: 40 });
    case "sphere":
      return scope.trackM(scope.wasm.Manifold.sphere(Math.max(w, h, d) / 2, 32));
    case "capsule":
      return makeCapsuleYManifold(scope, Math.min(w, d) / 2, h);
    case "box":
    default:
      return makeRoundedBoxManifold(scope, w, h, d, cutout.bevel ?? 0);
  }
}

function applyPosRotManifold(
  scope: ManifoldScope,
  solid: Manifold,
  position: readonly [number, number, number],
  rotation?: readonly [number, number, number],
): Manifold {
  let out = solid;
  if (rotation && (rotation[0] !== 0 || rotation[1] !== 0 || rotation[2] !== 0)) {
    // Match Three.js XYZ Euler order: R = Rx * Ry * Rz (apply Rz, then Ry, then Rx).
    if (rotation[2] !== 0) out = scope.trackM(out.rotate([0, 0, rotation[2]]));
    if (rotation[1] !== 0) out = scope.trackM(out.rotate([0, rotation[1], 0]));
    if (rotation[0] !== 0) out = scope.trackM(out.rotate([rotation[0], 0, 0]));
  }
  if (position[0] !== 0 || position[1] !== 0 || position[2] !== 0) {
    out = scope.trackM(out.translate([position[0], position[1], position[2]]));
  }
  return out;
}

function buildDeclarativePartManifold(scope: ManifoldScope, part: Build3DPart): Manifold {
  const [w, h, d] = part.size;
  let base: Manifold;
  switch (part.shape) {
    case "rounded-rect":
      base = makeRoundedPlateManifold(
        scope,
        w,
        h,
        d,
        part.cornerRadius ?? Math.min(w, h) * 0.14,
        part.bevel ?? 0,
        part.holes,
      );
      break;
    case "box":
      base = makeRoundedBoxManifold(scope, w, h, d, part.bevel ?? 0);
      break;
    case "cylinder":
      base = makeCylinderYManifold(scope, w / 2, h, { bevel: part.bevel ?? 0, segments: 48 });
      break;
    case "tube":
      base = makeTubeZManifold(
        scope,
        w / 2,
        part.innerRadius ?? w * 0.25,
        d,
        part.bevel ?? 0.3,
        48,
      );
      break;
    case "sphere":
      base = scope.trackM(scope.wasm.Manifold.sphere(Math.max(w, h, d) / 2, 36));
      break;
    case "cone":
      base = makeCylinderYManifold(scope, w / 2, h, { radiusHigh: 0, segments: 48 });
      break;
    case "torus": {
      const tubeR = Math.max(0.4, Math.min(w, h, d) * 0.22);
      const majorR = Math.max(tubeR + 0.4, w / 2 - tubeR);
      base = makeTorusManifold(scope, majorR, tubeR, 44);
      break;
    }
    case "capsule":
      base = makeCapsuleYManifold(scope, Math.min(w, d) / 2, h);
      break;
    case "lathe":
      base =
        part.profile && part.profile.length >= 2
          ? makeLatheYManifold(scope, part.profile, 360, 48)
          : makeCylinderYManifold(scope, w / 2, h, { bevel: part.bevel ?? 0, segments: 48 });
      break;
    case "wedge":
      base = makeExtrudePolygonManifold(
        scope,
        [
          [-w / 2, -h / 2],
          [w / 2, -h / 2],
          [-w / 2, h / 2],
        ],
        d,
        { centerXy: false },
      );
      break;
    case "extrude":
      base =
        part.points && part.points.length >= 3
          ? makeExtrudePolygonManifold(scope, part.points, d, {
              holes: part.holes,
              centerXy: part.centerXy,
            })
          : makeRoundedBoxManifold(scope, w, h, d, part.bevel ?? 0);
      break;
  }

  if (part.cutouts && part.cutouts.length > 0) {
    for (const cutout of part.cutouts) {
      const instances = expandPatternInstances(cutout.pattern);
      const cutSolids: Manifold[] = [];
      for (const inst of instances) {
        let cut = makeCutoutManifold(scope, cutout);
        cut = applyPosRotManifold(scope, cut, inst.position, inst.rotation);
        cut = applyPosRotManifold(scope, cut, cutout.position, cutout.rotation);
        cutSolids.push(cut);
      }
      if (cutSolids.length === 0) continue;
      const combinedCut =
        cutSolids.length === 1 ? cutSolids[0]! : scope.trackM(scope.wasm.Manifold.union(cutSolids));
      if (cutout.op === "union") {
        base = scope.trackM(base.add(combinedCut));
      } else if (cutout.op === "intersect") {
        base = scope.trackM(base.intersect(combinedCut));
      } else {
        base = scope.trackM(base.subtract(combinedCut));
      }
    }
  }

  const instances = expandPatternInstances(part.pattern);
  if (instances.length <= 1) return base;
  const copies = instances.map((inst) =>
    applyPosRotManifold(scope, base, inst.position, inst.rotation),
  );
  return scope.trackM(scope.wasm.Manifold.union(copies));
}

export async function compileDeclarativeSpecWithManifold(
  spec: Build3DSpec,
  options?: { readonly wasmUrl?: string | undefined },
): Promise<CompiledBuild3DResult> {
  const wasm = await initManifoldKernel(options);
  const scope = new ManifoldScope(wasm);
  try {
    const parts: CompiledBuild3DPart[] = [];
    for (const part of spec.parts) {
      const solid = buildDeclarativePartManifold(scope, part);
      const mesh = extractManifoldMesh(solid);
      parts.push({ part, mesh });
    }
    return { ok: true, error: null, spec, parts };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to compile Manifold geometry.",
      spec,
      parts: [],
    };
  } finally {
    scope.dispose();
  }
}

class CadSolid {
  private readonly scope: ManifoldScope;
  readonly raw: Manifold;

  constructor(scope: ManifoldScope, raw: Manifold) {
    this.scope = scope;
    this.raw = raw;
  }

  move(x: number, y = 0, z = 0): CadSolid {
    return new CadSolid(this.scope, this.scope.trackM(this.raw.translate([x, y, z])));
  }

  translate(x: number, y = 0, z = 0): CadSolid {
    return this.move(x, y, z);
  }

  rotate(rxDeg: number, ryDeg = 0, rzDeg = 0): CadSolid {
    return new CadSolid(
      this.scope,
      applyPosRotManifold(this.scope, this.raw, [0, 0, 0], [rxDeg, ryDeg, rzDeg]),
    );
  }

  scale(sx: number, sy = sx, sz = sx): CadSolid {
    return new CadSolid(this.scope, this.scope.trackM(this.raw.scale([sx, sy, sz])));
  }

  mirror(normal: readonly [number, number, number]): CadSolid {
    return new CadSolid(
      this.scope,
      this.scope.trackM(this.raw.mirror([normal[0], normal[1], normal[2]])),
    );
  }

  add(...others: ReadonlyArray<CadSolid>): CadSolid {
    if (others.length === 0) return this;
    const all = [this.raw, ...others.map((o) => o.raw)];
    return new CadSolid(this.scope, this.scope.trackM(this.scope.wasm.Manifold.union(all)));
  }

  union(...others: ReadonlyArray<CadSolid>): CadSolid {
    return this.add(...others);
  }

  cut(...others: ReadonlyArray<CadSolid>): CadSolid {
    let cur = this.raw;
    for (const o of others) {
      cur = this.scope.trackM(cur.subtract(o.raw));
    }
    return new CadSolid(this.scope, cur);
  }

  subtract(...others: ReadonlyArray<CadSolid>): CadSolid {
    return this.cut(...others);
  }

  intersect(...others: ReadonlyArray<CadSolid>): CadSolid {
    let cur = this.raw;
    for (const o of others) {
      cur = this.scope.trackM(cur.intersect(o.raw));
    }
    return new CadSolid(this.scope, cur);
  }

  trimPlane(normal: readonly [number, number, number], offset = 0): CadSolid {
    return new CadSolid(
      this.scope,
      this.scope.trackM(this.raw.trimByPlane([normal[0], normal[1], normal[2]], offset)),
    );
  }

  smooth(minSharpAngle = 45, subdivisions = 2): CadSolid {
    const withNormals = this.scope.trackM(this.raw.calculateNormals(minSharpAngle));
    const smoothed = this.scope.trackM(withNormals.smoothByNormals());
    const refined = this.scope.trackM(
      smoothed.refine(Math.max(1, Math.min(4, Math.round(subdivisions)))),
    );
    return new CadSolid(this.scope, refined);
  }

  alignBottom(y = 0): CadSolid {
    const b = this.raw.boundingBox();
    return this.move(0, y - b.min[1], 0);
  }

  align(opts: {
    readonly x?: number;
    readonly y?: number;
    readonly z?: number;
    readonly minX?: number;
    readonly maxX?: number;
    readonly minY?: number;
    readonly maxY?: number;
    readonly minZ?: number;
    readonly maxZ?: number;
  }): CadSolid {
    const b = this.raw.boundingBox();
    const cx = (b.min[0] + b.max[0]) / 2;
    const cy = (b.min[1] + b.max[1]) / 2;
    const cz = (b.min[2] + b.max[2]) / 2;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (opts.minX !== undefined) dx = opts.minX - b.min[0];
    else if (opts.maxX !== undefined) dx = opts.maxX - b.max[0];
    else if (opts.x !== undefined) dx = opts.x - cx;
    if (opts.minY !== undefined) dy = opts.minY - b.min[1];
    else if (opts.maxY !== undefined) dy = opts.maxY - b.max[1];
    else if (opts.y !== undefined) dy = opts.y - cy;
    if (opts.minZ !== undefined) dz = opts.minZ - b.min[2];
    else if (opts.maxZ !== undefined) dz = opts.maxZ - b.max[2];
    else if (opts.z !== undefined) dz = opts.z - cz;
    return this.move(dx, dy, dz);
  }

  center(): CadSolid {
    const b = this.raw.boundingBox();
    const cx = (b.min[0] + b.max[0]) / 2;
    const cy = (b.min[1] + b.max[1]) / 2;
    const cz = (b.min[2] + b.max[2]) / 2;
    return this.move(-cx, -cy, -cz);
  }

  bounds(): Aabb3 {
    const b = this.raw.boundingBox();
    return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
  }

  volume(): number {
    return this.raw.volume();
  }
}

function makeGearManifold(
  scope: ManifoldScope,
  opts: {
    readonly teeth?: number;
    readonly module?: number;
    readonly thickness?: number;
    readonly boreRadius?: number;
  },
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const teeth = Math.max(6, Math.min(96, Math.round(opts.teeth ?? 20)));
  const mod = Math.max(0.4, opts.module ?? 1.5);
  const thickness = Math.max(0.5, opts.thickness ?? 6);
  const pitchR = (teeth * mod) / 2;
  const outerR = pitchR + mod;
  const rootR = Math.max(0.5, pitchR - 1.25 * mod);
  const pts: SimplePolygon = [];
  const step = (Math.PI * 2) / teeth;

  for (let i = 0; i < teeth; i += 1) {
    const a0 = i * step;
    const a1 = a0 + step * 0.22;
    const a2 = a0 + step * 0.34;
    const a3 = a0 + step * 0.62;
    const a4 = a0 + step * 0.74;
    pts.push(
      [Math.cos(a0) * rootR, Math.sin(a0) * rootR],
      [Math.cos(a1) * rootR, Math.sin(a1) * rootR],
      [Math.cos(a2) * outerR, Math.sin(a2) * outerR],
      [Math.cos(a3) * outerR, Math.sin(a3) * outerR],
      [Math.cos(a4) * rootR, Math.sin(a4) * rootR],
    );
  }
  let cs = scope.trackCS(new CS([pts]));
  if (opts.boreRadius && opts.boreRadius > 0.1 && opts.boreRadius < rootR * 0.9) {
    const bore = scope.trackCS(CS.circle(opts.boreRadius, 36));
    cs = scope.trackCS(cs.subtract(bore));
  }
  return scope.trackM(cs.extrude(thickness, 0, 0, 1, true));
}

function filletPolyline3D(
  pts: ReadonlyArray<readonly [number, number, number]>,
  cornerRadius: number,
  arcSteps = 5,
): Array<readonly [number, number, number]> {
  if (pts.length < 3 || cornerRadius <= 0.1) return [...pts];
  const out: Array<readonly [number, number, number]> = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const d1x = prev[0] - cur[0];
    const d1y = prev[1] - cur[1];
    const d1z = prev[2] - cur[2];
    const d2x = next[0] - cur[0];
    const d2y = next[1] - cur[1];
    const d2z = next[2] - cur[2];
    const len1 = Math.hypot(d1x, d1y, d1z);
    const len2 = Math.hypot(d2x, d2y, d2z);
    if (len1 < 0.01 || len2 < 0.01) {
      out.push(cur);
      continue;
    }
    const trim = Math.min(cornerRadius, len1 * 0.44, len2 * 0.44);
    const pStart: readonly [number, number, number] = [
      cur[0] + (d1x / len1) * trim,
      cur[1] + (d1y / len1) * trim,
      cur[2] + (d1z / len1) * trim,
    ];
    const pEnd: readonly [number, number, number] = [
      cur[0] + (d2x / len2) * trim,
      cur[1] + (d2y / len2) * trim,
      cur[2] + (d2z / len2) * trim,
    ];
    for (let s = 0; s <= arcSteps; s += 1) {
      const t = s / arcSteps;
      const u = 1 - t;
      out.push([
        u * u * pStart[0] + 2 * u * t * cur[0] + t * t * pEnd[0],
        u * u * pStart[1] + 2 * u * t * cur[1] + t * t * pEnd[1],
        u * u * pStart[2] + 2 * u * t * cur[2] + t * t * pEnd[2],
      ]);
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

function catmullRom3D(
  pts: ReadonlyArray<readonly [number, number, number]>,
  stepsPerSpan = 6,
): Array<readonly [number, number, number]> {
  if (pts.length < 3) return [...pts];
  const out: Array<readonly [number, number, number]> = [];
  const get = (idx: number) => pts[Math.max(0, Math.min(pts.length - 1, idx))]!;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    const count = i === pts.length - 2 ? stepsPerSpan : stepsPerSpan - 1;
    for (let s = 0; s <= count; s += 1) {
      const t = s / stepsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const interp = (v0: number, v1: number, v2: number, v3: number) =>
        0.5 *
        (2 * v1 +
          (-v0 + v2) * t +
          (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
          (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
      out.push([
        interp(p0[0], p1[0], p2[0], p3[0]),
        interp(p0[1], p1[1], p2[1], p3[1]),
        interp(p0[2], p1[2], p2[2], p3[2]),
      ]);
    }
  }
  return out;
}

function makeSweepManifold(
  scope: ManifoldScope,
  path3d: ReadonlyArray<readonly [number, number, number]>,
  radius: number,
  segments = 18,
  cornerRadius = 0,
): Manifold {
  const { Manifold: M } = scope.wasm;
  const r = Math.max(0.2, radius);
  const refined = cornerRadius > 0.1 ? filletPolyline3D(path3d, cornerRadius, 5) : path3d;
  const baseSphere = scope.trackM(M.sphere(r, Math.max(12, Math.min(28, segments))));
  const chunks: Manifold[] = [];
  for (let i = 0; i < refined.length - 1; i += 1) {
    const a = refined[i]!;
    const b = refined[i + 1]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 0.05) continue;
    const sa = scope.trackM(baseSphere.translate([a[0], a[1], a[2]]));
    const sb = scope.trackM(baseSphere.translate([b[0], b[1], b[2]]));
    chunks.push(scope.trackM(M.hull([sa, sb])));
  }
  if (chunks.length === 0) return baseSphere;
  return chunks.length === 1 ? chunks[0]! : scope.trackM(M.union(chunks));
}

interface LoftSliceInput {
  readonly y: number;
  readonly w?: number;
  readonly d?: number;
  readonly r?: number;
  readonly x?: number;
  readonly z?: number;
  readonly pts?: ReadonlyArray<readonly [number, number]>;
}

function makeLoftYManifold(
  scope: ManifoldScope,
  slices: ReadonlyArray<LoftSliceInput>,
  options?: { readonly smooth?: boolean; readonly steps?: number },
): Manifold {
  const { Manifold: M, CrossSection: CS } = scope.wasm;
  if (slices.length < 2) {
    throw new Error("cad.loft requires at least 2 slices.");
  }

  const allRect = slices.every((s) => !s.pts);
  let effectiveSlices: ReadonlyArray<LoftSliceInput> = slices;
  if (allRect && slices.length >= 3 && options?.smooth !== false) {
    const steps = Math.max(1, Math.min(8, Math.round(options?.steps ?? 3)));
    const interpVal = (v0: number, v1: number, v2: number, v3: number, t: number) => {
      const t2 = t * t;
      const t3 = t2 * t;
      return (
        0.5 *
        (2 * v1 +
          (-v0 + v2) * t +
          (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
          (-v0 + 3 * v1 - 3 * v2 + v3) * t3)
      );
    };
    const get = (i: number) => slices[Math.max(0, Math.min(slices.length - 1, i))]!;
    const dense: LoftSliceInput[] = [];
    for (let i = 0; i < slices.length - 1; i += 1) {
      const s0 = get(i - 1);
      const s1 = get(i);
      const s2 = get(i + 1);
      const s3 = get(i + 2);
      const last = i === slices.length - 2 ? steps : steps - 1;
      for (let k = 0; k <= last; k += 1) {
        const t = k / steps;
        const w = Math.max(0.5, interpVal(s0.w ?? 20, s1.w ?? 20, s2.w ?? 20, s3.w ?? 20, t));
        const d = Math.max(
          0.5,
          interpVal(
            s0.d ?? s0.w ?? 20,
            s1.d ?? s1.w ?? 20,
            s2.d ?? s2.w ?? 20,
            s3.d ?? s3.w ?? 20,
            t,
          ),
        );
        const r0 = s0.r ?? Math.min(s0.w ?? 20, s0.d ?? s0.w ?? 20) * 0.2;
        const r1 = s1.r ?? Math.min(s1.w ?? 20, s1.d ?? s1.w ?? 20) * 0.2;
        const r2 = s2.r ?? Math.min(s2.w ?? 20, s2.d ?? s2.w ?? 20) * 0.2;
        const r3 = s3.r ?? Math.min(s3.w ?? 20, s3.d ?? s3.w ?? 20) * 0.2;
        dense.push({
          y: s1.y + (s2.y - s1.y) * t,
          w,
          d,
          r: Math.max(0, Math.min(Math.min(w, d) * 0.48, interpVal(r0, r1, r2, r3, t))),
          x: interpVal(s0.x ?? 0, s1.x ?? 0, s2.x ?? 0, s3.x ?? 0, t),
          z: interpVal(s0.z ?? 0, s1.z ?? 0, s2.z ?? 0, s3.z ?? 0, t),
        });
      }
    }
    effectiveSlices = dense;
  }

  const sliceSolids = effectiveSlices.map((s) => {
    let cs: CrossSection;
    if (s.pts && s.pts.length >= 3) {
      const poly: SimplePolygon = s.pts.map(([x, z]) => [x, z]);
      cs = scope.trackCS(new CS([poly]));
    } else {
      const w = Math.max(0.5, s.w ?? 20);
      const d = Math.max(0.5, s.d ?? w);
      const r = s.r ?? Math.min(w, d) * 0.2;
      cs = makeRoundedRectCS(scope, w, d, r, 32);
    }
    const thinZ = scope.trackM(cs.extrude(0.2, 0, 0, 1, true));
    const thinY = scope.trackM(thinZ.rotate([-90, 0, 0]));
    return scope.trackM(thinY.translate([s.x ?? 0, s.y, s.z ?? 0]));
  });

  const segments: Manifold[] = [];
  for (let i = 0; i < sliceSolids.length - 1; i += 1) {
    segments.push(scope.trackM(M.hull([sliceSolids[i]!, sliceSolids[i + 1]!])));
  }
  return segments.length === 1 ? segments[0]! : scope.trackM(M.union(segments));
}

function makeThreadYManifold(
  scope: ManifoldScope,
  opts: {
    readonly radius?: number;
    readonly pitch?: number;
    readonly height?: number;
    readonly depth?: number;
    readonly segments?: number;
  },
): Manifold {
  const { CrossSection: CS, Manifold: M } = scope.wasm;
  const rNominal = Math.max(1.2, opts.radius ?? 3);
  const pitch = Math.max(0.45, opts.pitch ?? Math.max(0.5, rNominal * 0.35));
  const height = Math.max(pitch * 1.5, opts.height ?? 10);
  const threadDepth = Math.min(rNominal * 0.35, Math.max(0.2, opts.depth ?? pitch * 0.45));
  const segs = Math.max(18, Math.min(48, Math.round(opts.segments ?? 28)));

  const e = threadDepth * 0.5;
  const rAvg = rNominal - e;
  const turns = height / pitch;
  const divisions = Math.max(12, Math.min(240, Math.round(turns * 14)));
  const circle = scope.trackCS(CS.circle(rAvg, segs));
  const shifted = scope.trackCS(circle.translate([e, 0]));
  const helixZ = scope.trackM(shifted.extrude(height, divisions, turns * 360, 1, true));
  const coreZ = scope.trackM(
    M.cylinder(height, Math.max(0.4, rAvg - e * 0.6), Math.max(0.4, rAvg - e * 0.6), segs, true),
  );
  const combinedZ = scope.trackM(helixZ.add(coreZ));
  return scope.trackM(combinedZ.rotate([-90, 0, 0]));
}

function makeBoltYManifold(
  scope: ManifoldScope,
  opts: {
    readonly radius?: number;
    readonly length?: number;
    readonly headRadius?: number;
    readonly headHeight?: number;
    readonly pitch?: number;
    readonly socketDepth?: number;
  },
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const r = Math.max(1.2, opts.radius ?? 1.5);
  const length = Math.max(3, opts.length ?? 10);
  const headR = Math.max(r * 1.4, opts.headRadius ?? r * 1.85);
  const headH = Math.max(1.4, opts.headHeight ?? r * 1.6);
  const pitch = opts.pitch ?? Math.max(0.5, r * 0.45);
  const socketD = Math.min(headH * 0.72, opts.socketDepth ?? headH * 0.55);

  const shaft = makeThreadYManifold(scope, { radius: r, pitch, height: length, segments: 24 });
  const shaftShifted = scope.trackM(shaft.translate([0, -length / 2, 0]));
  let head = makeCylinderYManifold(scope, headR, headH, {
    bevel: Math.min(0.6, headH * 0.22),
    segments: 32,
  });
  head = scope.trackM(head.translate([0, headH / 2 - 0.15, 0]));

  // Recessed 6-sided Allen hex drive socket on top of head
  const hexR = headR * 0.54;
  const hexPoly: SimplePolygon = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    hexPoly.push([Math.cos(a) * hexR, Math.sin(a) * hexR]);
  }
  const hexCS = scope.trackCS(new CS([hexPoly]));
  const hexZ = scope.trackM(hexCS.extrude(socketD + 0.6, 0, 0, 1, true));
  const hexY = scope.trackM(hexZ.rotate([-90, 0, 0]).translate([0, headH - socketD / 2, 0]));
  const headWithSocket = scope.trackM(head.subtract(hexY));
  return scope.trackM(headWithSocket.add(shaftShifted));
}

function makeHexGrilleManifold(
  scope: ManifoldScope,
  w: number,
  h: number,
  depth: number,
  cellRadius = 2.6,
  wall = 1.2,
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const r = Math.max(0.8, cellRadius);
  const spacing = r * 2 + Math.max(0.5, wall);
  const dx = spacing * 0.8660254;
  const dy = spacing;
  const hexPoly: SimplePolygon = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    hexPoly.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const baseHex = scope.trackCS(new CS([hexPoly]));
  const cells: CrossSection[] = [];
  const halfW = w / 2 - r;
  const halfH = h / 2 - r;
  let col = 0;
  for (let x = -halfW; x <= halfW + 0.01; x += dx) {
    const yOffset = col % 2 === 0 ? 0 : dy / 2;
    for (let y = -halfH + yOffset; y <= halfH + 0.01; y += dy) {
      if (cells.length >= 96) break;
      cells.push(scope.trackCS(baseHex.translate([x, y])));
    }
    col += 1;
  }
  if (cells.length === 0) {
    return scope.trackM(baseHex.extrude(Math.max(0.5, depth), 0, 0, 1, true));
  }
  const unionCS = cells.length === 1 ? cells[0]! : scope.trackCS(CS.union(cells));
  return scope.trackM(unionCS.extrude(Math.max(0.5, depth), 0, 0, 1, true));
}

// Geometric single-stroke vector glyphs on a normalized [0..1] x [0..1] grid for crisp 3D CAD typography
const VECTOR_GLYPHS: Readonly<
  Record<string, ReadonlyArray<ReadonlyArray<readonly [number, number]>>>
> = {
  A: [
    [
      [0, 0],
      [0.5, 1],
      [1, 0],
    ],
    [
      [0.2, 0.36],
      [0.8, 0.36],
    ],
  ],
  B: [
    [
      [0, 0],
      [0, 1],
      [0.68, 1],
      [0.9, 0.82],
      [0.9, 0.65],
      [0.68, 0.52],
      [0, 0.52],
    ],
    [
      [0.68, 0.52],
      [0.95, 0.38],
      [0.95, 0.16],
      [0.68, 0],
      [0, 0],
    ],
  ],
  C: [
    [
      [0.95, 0.84],
      [0.65, 1],
      [0.25, 1],
      [0, 0.76],
      [0, 0.24],
      [0.25, 0],
      [0.65, 0],
      [0.95, 0.16],
    ],
  ],
  D: [
    [
      [0, 0],
      [0, 1],
      [0.62, 1],
      [0.95, 0.72],
      [0.95, 0.28],
      [0.62, 0],
      [0, 0],
    ],
  ],
  E: [
    [
      [0.95, 1],
      [0, 1],
      [0, 0],
      [0.95, 0],
    ],
    [
      [0, 0.52],
      [0.78, 0.52],
    ],
  ],
  F: [
    [
      [0.95, 1],
      [0, 1],
      [0, 0],
    ],
    [
      [0, 0.52],
      [0.78, 0.52],
    ],
  ],
  G: [
    [
      [0.95, 0.84],
      [0.65, 1],
      [0.25, 1],
      [0, 0.76],
      [0, 0.24],
      [0.25, 0],
      [0.75, 0],
      [0.95, 0.22],
      [0.95, 0.48],
      [0.55, 0.48],
    ],
  ],
  H: [
    [
      [0, 0],
      [0, 1],
    ],
    [
      [0.95, 0],
      [0.95, 1],
    ],
    [
      [0, 0.52],
      [0.95, 0.52],
    ],
  ],
  I: [
    [
      [0.2, 1],
      [0.8, 1],
    ],
    [
      [0.5, 1],
      [0.5, 0],
    ],
    [
      [0.2, 0],
      [0.8, 0],
    ],
  ],
  J: [
    [
      [0.2, 1],
      [0.9, 1],
    ],
    [
      [0.65, 1],
      [0.65, 0.24],
      [0.42, 0],
      [0.15, 0],
      [0, 0.2],
    ],
  ],
  K: [
    [
      [0, 0],
      [0, 1],
    ],
    [
      [0.95, 1],
      [0, 0.46],
      [0.95, 0],
    ],
  ],
  L: [
    [
      [0, 1],
      [0, 0],
      [0.9, 0],
    ],
  ],
  M: [
    [
      [0, 0],
      [0, 1],
      [0.5, 0.45],
      [1, 1],
      [1, 0],
    ],
  ],
  N: [
    [
      [0, 0],
      [0, 1],
      [0.92, 0],
      [0.92, 1],
    ],
  ],
  O: [
    [
      [0.24, 1],
      [0.72, 1],
      [0.96, 0.76],
      [0.96, 0.24],
      [0.72, 0],
      [0.24, 0],
      [0, 0.24],
      [0, 0.76],
      [0.24, 1],
    ],
  ],
  P: [
    [
      [0, 0],
      [0, 1],
      [0.7, 1],
      [0.94, 0.8],
      [0.94, 0.62],
      [0.7, 0.46],
      [0, 0.46],
    ],
  ],
  Q: [
    [
      [0.24, 1],
      [0.72, 1],
      [0.96, 0.76],
      [0.96, 0.24],
      [0.72, 0],
      [0.24, 0],
      [0, 0.24],
      [0, 0.76],
      [0.24, 1],
    ],
    [
      [0.62, 0.3],
      [1, 0],
    ],
  ],
  R: [
    [
      [0, 0],
      [0, 1],
      [0.7, 1],
      [0.94, 0.8],
      [0.94, 0.62],
      [0.7, 0.46],
      [0, 0.46],
    ],
    [
      [0.55, 0.46],
      [0.96, 0],
    ],
  ],
  S: [
    [
      [0.92, 0.84],
      [0.66, 1],
      [0.24, 1],
      [0.02, 0.8],
      [0.02, 0.64],
      [0.24, 0.52],
      [0.72, 0.46],
      [0.96, 0.32],
      [0.96, 0.16],
      [0.72, 0],
      [0.24, 0],
      [0, 0.16],
    ],
  ],
  T: [
    [
      [0, 1],
      [1, 1],
    ],
    [
      [0.5, 1],
      [0.5, 0],
    ],
  ],
  U: [
    [
      [0, 1],
      [0, 0.24],
      [0.24, 0],
      [0.72, 0],
      [0.96, 0.24],
      [0.96, 1],
    ],
  ],
  V: [
    [
      [0, 1],
      [0.5, 0],
      [1, 1],
    ],
  ],
  W: [
    [
      [0, 1],
      [0.22, 0],
      [0.5, 0.56],
      [0.78, 0],
      [1, 1],
    ],
  ],
  X: [
    [
      [0, 1],
      [0.95, 0],
    ],
    [
      [0, 0],
      [0.95, 1],
    ],
  ],
  Y: [
    [
      [0, 1],
      [0.5, 0.48],
      [1, 1],
    ],
    [
      [0.5, 0.48],
      [0.5, 0],
    ],
  ],
  Z: [
    [
      [0, 1],
      [0.95, 1],
      [0, 0],
      [0.95, 0],
    ],
  ],
  "0": [
    [
      [0.24, 1],
      [0.72, 1],
      [0.94, 0.76],
      [0.94, 0.24],
      [0.72, 0],
      [0.24, 0],
      [0, 0.24],
      [0, 0.76],
      [0.24, 1],
    ],
    [
      [0.2, 0.22],
      [0.74, 0.78],
    ],
  ],
  "1": [
    [
      [0.22, 0.78],
      [0.52, 1],
      [0.52, 0],
    ],
    [
      [0.18, 0],
      [0.86, 0],
    ],
  ],
  "2": [
    [
      [0.04, 0.78],
      [0.28, 1],
      [0.72, 1],
      [0.94, 0.8],
      [0.94, 0.6],
      [0.02, 0],
      [0.96, 0],
    ],
  ],
  "3": [
    [
      [0.06, 0.84],
      [0.28, 1],
      [0.72, 1],
      [0.92, 0.82],
      [0.92, 0.64],
      [0.68, 0.52],
      [0.36, 0.52],
    ],
    [
      [0.68, 0.52],
      [0.95, 0.38],
      [0.95, 0.18],
      [0.72, 0],
      [0.24, 0],
      [0.02, 0.16],
    ],
  ],
  "4": [
    [
      [0.74, 0],
      [0.74, 1],
      [0.02, 0.34],
      [0.96, 0.34],
    ],
  ],
  "5": [
    [
      [0.92, 1],
      [0.08, 1],
      [0.04, 0.56],
      [0.68, 0.56],
      [0.94, 0.38],
      [0.94, 0.16],
      [0.7, 0],
      [0.24, 0],
      [0.02, 0.14],
    ],
  ],
  "6": [
    [
      [0.88, 0.88],
      [0.66, 1],
      [0.28, 1],
      [0.04, 0.74],
      [0.04, 0.22],
      [0.26, 0],
      [0.72, 0],
      [0.94, 0.2],
      [0.94, 0.42],
      [0.72, 0.56],
      [0.04, 0.56],
    ],
  ],
  "7": [
    [
      [0.04, 1],
      [0.96, 1],
      [0.34, 0],
    ],
  ],
  "8": [
    [
      [0.26, 0.52],
      [0.06, 0.66],
      [0.06, 0.84],
      [0.26, 1],
      [0.7, 1],
      [0.9, 0.84],
      [0.9, 0.66],
      [0.7, 0.52],
      [0.26, 0.52],
      [0.02, 0.36],
      [0.02, 0.16],
      [0.26, 0],
      [0.7, 0],
      [0.94, 0.16],
      [0.94, 0.36],
      [0.7, 0.52],
    ],
  ],
  "9": [
    [
      [0.92, 0.46],
      [0.26, 0.46],
      [0.04, 0.62],
      [0.04, 0.82],
      [0.26, 1],
      [0.72, 1],
      [0.94, 0.8],
      [0.94, 0.24],
      [0.7, 0],
      [0.24, 0],
      [0.08, 0.12],
    ],
  ],
  "-": [
    [
      [0.14, 0.5],
      [0.86, 0.5],
    ],
  ],
  ".": [
    [
      [0.45, 0.04],
      [0.55, 0.04],
    ],
  ],
  ":": [
    [
      [0.46, 0.72],
      [0.54, 0.72],
    ],
    [
      [0.46, 0.24],
      [0.54, 0.24],
    ],
  ],
  "+": [
    [
      [0.14, 0.5],
      [0.86, 0.5],
    ],
    [
      [0.5, 0.14],
      [0.5, 0.86],
    ],
  ],
  "/": [
    [
      [0.16, 0],
      [0.84, 1],
    ],
  ],
  _: [
    [
      [0.05, 0.04],
      [0.95, 0.04],
    ],
  ],
};

function makeText3DManifold(
  scope: ManifoldScope,
  text: string,
  opts?: {
    readonly heightMm?: number;
    readonly depthMm?: number;
    readonly strokeMm?: number;
    readonly letterSpacing?: number;
    readonly bevel?: number;
  },
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  const clean = text.toUpperCase().slice(0, 24);
  const h = Math.max(2, opts?.heightMm ?? 6);
  const wChar = h * 0.64;
  const depth = Math.max(0.3, opts?.depthMm ?? 1.0);
  // Crisp industrial DIN-style bold stroke weight so 3D lettering reads clearly embossed or inlaid
  const stroke = Math.max(0.42, opts?.strokeMm ?? h * 0.185);
  const gap = opts?.letterSpacing ?? h * 0.25;
  const stepX = wChar + gap;
  const totalW = Math.max(wChar, clean.length * stepX - gap);
  const startX = -totalW / 2;
  const startY = -h / 2;
  const r = stroke / 2;

  const pieces: CrossSection[] = [];
  for (let ci = 0; ci < clean.length; ci += 1) {
    const ch = clean[ci]!;
    const strokes = VECTOR_GLYPHS[ch];
    if (!strokes) continue;
    const ox = startX + ci * stepX;
    for (const poly of strokes) {
      for (let i = 0; i < poly.length - 1; i += 1) {
        const a = poly[i]!;
        const b = poly[i + 1]!;
        const x0 = ox + a[0] * wChar;
        const y0 = startY + a[1] * h;
        const x1 = ox + b[0] * wChar;
        const y1 = startY + b[1] * h;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 0.01) {
          pieces.push(scope.trackCS(CS.circle(r, 14).translate([x0, y0])));
          continue;
        }
        const nx = (-dy / len) * r;
        const ny = (dx / len) * r;
        const cap0 = scope.trackCS(CS.circle(r, 14).translate([x0, y0]));
        const cap1 = scope.trackCS(CS.circle(r, 14).translate([x1, y1]));
        const quad: SimplePolygon = [
          [x0 - nx, y0 - ny],
          [x1 - nx, y1 - ny],
          [x1 + nx, y1 + ny],
          [x0 + nx, y0 + ny],
        ];
        const bar = scope.trackCS(new CS([quad]));
        pieces.push(cap0, cap1, bar);
      }
    }
  }

  if (pieces.length === 0) {
    return scope.trackM(scope.wasm.Manifold.cube([h * 0.5, h, depth], true));
  }
  const merged = pieces.length === 1 ? pieces[0]! : scope.trackCS(CS.union(pieces));
  return scope.trackM(merged.extrude(depth, 0, 0, 1, true));
}

function filletPolygon2D(
  pts: ReadonlyArray<readonly [number, number]>,
  radius: number,
  arcSteps = 6,
): Array<readonly [number, number]> {
  const n = pts.length;
  if (n < 3 || radius <= 0.05) return [...pts];
  const out: Array<readonly [number, number]> = [];
  for (let i = 0; i < n; i += 1) {
    const prev = pts[(i - 1 + n) % n]!;
    const cur = pts[i]!;
    const next = pts[(i + 1) % n]!;
    const v1x = prev[0] - cur[0];
    const v1y = prev[1] - cur[1];
    const v2x = next[0] - cur[0];
    const v2y = next[1] - cur[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 0.05 || l2 < 0.05) {
      out.push(cur);
      continue;
    }
    const trim = Math.min(radius, l1 * 0.44, l2 * 0.44);
    const pStart: readonly [number, number] = [
      cur[0] + (v1x / l1) * trim,
      cur[1] + (v1y / l1) * trim,
    ];
    const pEnd: readonly [number, number] = [
      cur[0] + (v2x / l2) * trim,
      cur[1] + (v2y / l2) * trim,
    ];
    for (let s = 0; s <= arcSteps; s += 1) {
      const t = s / arcSteps;
      const u = 1 - t;
      out.push([
        u * u * pStart[0] + 2 * u * t * cur[0] + t * t * pEnd[0],
        u * u * pStart[1] + 2 * u * t * cur[1] + t * t * pEnd[1],
      ]);
    }
  }
  return out;
}

class CadSketch {
  private readonly scope: ManifoldScope;
  private pts: Array<readonly [number, number]> = [];
  private holes: Array<Array<readonly [number, number]>> = [];
  private curX = 0;
  private curY = 0;
  private offsetDelta = 0;

  constructor(scope: ManifoldScope, startX = 0, startY = 0) {
    this.scope = scope;
    this.curX = startX;
    this.curY = startY;
    this.pts.push([startX, startY]);
  }

  moveTo(x: number, y: number): CadSketch {
    this.curX = x;
    this.curY = y;
    this.pts = [[x, y]];
    return this;
  }

  lineTo(x: number, y: number): CadSketch {
    this.curX = x;
    this.curY = y;
    this.pts.push([x, y]);
    return this;
  }

  hLine(dx: number): CadSketch {
    return this.lineTo(this.curX + dx, this.curY);
  }

  vLine(dy: number): CadSketch {
    return this.lineTo(this.curX, this.curY + dy);
  }

  quadTo(cx: number, cy: number, x: number, y: number, steps = 12): CadSketch {
    const x0 = this.curX;
    const y0 = this.curY;
    const n = Math.max(3, Math.min(48, Math.round(steps)));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const u = 1 - t;
      this.pts.push([
        u * u * x0 + 2 * u * t * cx + t * t * x,
        u * u * y0 + 2 * u * t * cy + t * t * y,
      ]);
    }
    this.curX = x;
    this.curY = y;
    return this;
  }

  cubicTo(
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    x: number,
    y: number,
    steps = 16,
  ): CadSketch {
    const x0 = this.curX;
    const y0 = this.curY;
    const n = Math.max(4, Math.min(64, Math.round(steps)));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const u = 1 - t;
      this.pts.push([
        u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
        u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
      ]);
    }
    this.curX = x;
    this.curY = y;
    return this;
  }

  arcTo(x: number, y: number, bulgeOrRadius: number, steps = 14): CadSketch {
    // Bulge factor (-1..1, positive = left curve) or chord-relative midpoint arc
    const x0 = this.curX;
    const y0 = this.curY;
    const dx = x - x0;
    const dy = y - y0;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-4) return this;
    const bulge = Math.abs(bulgeOrRadius) <= 1.2 ? bulgeOrRadius : Math.sign(bulgeOrRadius) * 0.35;
    const sagitta = (chord / 2) * bulge;
    const mx = (x0 + x) / 2 - (dy / chord) * sagitta;
    const my = (y0 + y) / 2 + (dx / chord) * sagitta;
    return this.quadTo(mx, my, x, y, steps);
  }

  filletCorners(radius: number, arcSteps = 6): CadSketch {
    this.pts = filletPolygon2D(this.pts, radius, arcSteps);
    return this;
  }

  hole(builder: (s: CadSketch) => void): CadSketch {
    const inner = new CadSketch(this.scope, 0, 0);
    builder(inner);
    if (inner.pts.length >= 3) {
      this.holes.push(inner.pts);
    }
    return this;
  }

  offset(deltaMm: number): CadSketch {
    this.offsetDelta += deltaMm;
    return this;
  }

  close(): CadSketch {
    if (this.pts.length > 2) {
      const first = this.pts[0]!;
      const last = this.pts[this.pts.length - 1]!;
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4) {
        this.pts.pop();
      }
    }
    return this;
  }

  toPoints(): ReadonlyArray<readonly [number, number]> {
    return this.pts;
  }

  extrude(
    depth: number,
    opts?: {
      readonly centerXy?: boolean;
      readonly bevel?: number;
      readonly twist?: number;
      readonly scaleTop?: number | readonly [number, number];
      readonly divisions?: number;
    },
  ): CadSolid {
    const { CrossSection: CS } = this.scope.wasm;
    const pts =
      this.pts.length >= 3
        ? this.pts
        : ([
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ] as const);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const cx = opts?.centerXy === false ? 0 : (minX + maxX) / 2;
    const cy = opts?.centerXy === false ? 0 : (minY + maxY) / 2;
    let cs = this.scope.trackCS(new CS([pts.map(([x, y]) => [x - cx, y - cy])]));
    if (Math.abs(this.offsetDelta) > 0.01) {
      cs = this.scope.trackCS(cs.offset(this.offsetDelta, "Round", 2, 12));
    }
    for (const hPts of this.holes) {
      if (hPts.length < 3) continue;
      const hcs = this.scope.trackCS(new CS([hPts.map(([x, y]) => [x - cx, y - cy])]));
      if (!hcs.isEmpty()) cs = this.scope.trackCS(cs.subtract(hcs));
    }
    const d = Math.max(0.2, depth);
    const bevel = Math.min(Math.max(0, opts?.bevel ?? 0), d * 0.4);
    if (bevel > 0.08 && !opts?.twist && !opts?.scaleTop) {
      const inset = this.scope.trackCS(cs.offset(-bevel, "Round", 2, 10));
      if (!inset.isEmpty()) {
        const coreH = Math.max(0.1, d - bevel * 2);
        const mid = this.scope.trackM(cs.extrude(coreH, 0, 0, 1, true));
        const topCap = this.scope.trackM(
          inset.extrude(0.1, 0, 0, 1, true).translate([0, 0, d / 2 - 0.05]),
        );
        const botCap = this.scope.trackM(
          inset.extrude(0.1, 0, 0, 1, true).translate([0, 0, -d / 2 + 0.05]),
        );
        const topRim = this.scope.trackM(
          cs.extrude(0.1, 0, 0, 1, true).translate([0, 0, coreH / 2 - 0.05]),
        );
        const botRim = this.scope.trackM(
          cs.extrude(0.1, 0, 0, 1, true).translate([0, 0, -coreH / 2 + 0.05]),
        );
        const upper = this.scope.trackM(this.scope.wasm.Manifold.hull([topRim, topCap]));
        const lower = this.scope.trackM(this.scope.wasm.Manifold.hull([botRim, botCap]));
        return new CadSolid(
          this.scope,
          this.scope.trackM(this.scope.wasm.Manifold.union([mid, upper, lower])),
        );
      }
    }
    const scaleTop = opts?.scaleTop;
    const mScale: Vec2 | number = Array.isArray(scaleTop)
      ? [scaleTop[0], scaleTop[1]]
      : typeof scaleTop === "number"
        ? scaleTop
        : 1;
    return new CadSolid(
      this.scope,
      this.scope.trackM(
        cs.extrude(
          d,
          Math.max(0, Math.round(opts?.divisions ?? 0)),
          opts?.twist ?? 0,
          mScale,
          true,
        ),
      ),
    );
  }

  revolve(degrees = 360, segments = 48): CadSolid {
    return new CadSolid(this.scope, makeLatheYManifold(this.scope, this.pts, degrees, segments));
  }
}

function createHardwareLibrary(scope: ManifoldScope) {
  const { Manifold: M } = scope.wasm;
  const wrap = (m: Manifold) => new CadSolid(scope, m);

  return {
    // USB-C receptacle (9.0 x 3.2 x 7.5 mm) + matching enclosure port cutout (9.6 x 3.8 mm)
    usbcPort: () => {
      const shell = makeRoundedPlateManifold(scope, 9.0, 3.2, 7.5, 1.45, 0.15);
      const cavity = makeRoundedPlateManifold(scope, 8.2, 2.4, 6.2, 1.05, 0);
      const tongue = scope.trackM(M.cube([6.6, 0.7, 5.2], true));
      const hollowed = scope.trackM(shell.subtract(scope.trackM(cavity.translate([0, 0, 1.0]))));
      return wrap(scope.trackM(hollowed.add(tongue)));
    },
    usbcCutout: (depth = 8) =>
      wrap(makeRoundedPlateManifold(scope, 9.6, 3.8, Math.max(2, depth), 1.75, 0.2)),

    // 3.5 mm TRS stereo audio jack (bushing OD 6.0mm, ID 3.55mm) + panel cutout
    audioJack35: () => {
      const body = makeRoundedBoxManifold(scope, 6.4, 5.4, 11.5, 0.4);
      const bushing = makeTubeZManifold(scope, 3.0, 1.8, 3.6, 0.25, 32);
      const bushingPos = scope.trackM(bushing.translate([0, 0, 7.2]));
      return wrap(scope.trackM(body.add(bushingPos)));
    },
    audioJack35Cutout: (depth = 8) =>
      wrap(
        makeCylinderYManifold(scope, 3.25, Math.max(2, depth), { segments: 32 }).rotate([90, 0, 0]),
      ),

    // Standard 608 skate bearing (22mm OD x 8mm ID x 7mm width) + press-fit pocket
    bearing608: () => {
      const outer = makeTubeZManifold(scope, 11.0, 8.2, 7.0, 0.35, 48);
      const inner = makeTubeZManifold(scope, 6.0, 4.0, 7.0, 0.35, 40);
      const shield = makeTubeZManifold(scope, 8.5, 5.8, 5.8, 0.1, 40);
      return wrap(scope.trackM(M.union([outer, inner, shield])));
    },
    bearing608Pocket: (clearance = 0.2, depth = 7.4) =>
      wrap(
        makeCylinderYManifold(scope, 11.0 + clearance, depth, { segments: 48 }).rotate([90, 0, 0]),
      ),

    // M3 brass heat-set threaded insert (OD 4.6mm x 5.7mm, M3 bore) + printable 4.0mm boss
    heatSetInsertM3: () =>
      wrap(makeTubeZManifold(scope, 2.3, 1.45, 5.7, 0.25, 32).rotate([90, 0, 0])),
    heatSetBossM3: (height = 7.5) => {
      const outer = makeCylinderYManifold(scope, 3.8, Math.max(4, height), {
        bevel: 0.35,
        segments: 36,
      });
      const hole = makeCylinderYManifold(scope, 2.0, Math.max(4, height) + 2, { segments: 28 });
      return wrap(scope.trackM(outer.subtract(hole)));
    },

    // M3 hex nut (5.5mm across flats x 2.4mm thick) + captive hex trap pocket
    hexNutM3: () => {
      const r = 5.5 / Math.sqrt(3);
      const hex = makeCylinderYManifold(scope, r, 2.4, { segments: 6 });
      const bore = makeCylinderYManifold(scope, 1.5, 4, { segments: 24 });
      return wrap(scope.trackM(hex.subtract(bore)));
    },
    hexNutTrapM3: (depth = 2.8) => {
      const r = 5.75 / Math.sqrt(3);
      return wrap(makeCylinderYManifold(scope, r, Math.max(2.4, depth), { segments: 6 }));
    },

    // 6x6x5mm Omron-style tactile pushbutton + panel cutout
    tactSwitch6mm: () => {
      const base = makeRoundedBoxManifold(scope, 6.0, 3.5, 6.0, 0.3);
      const stem = makeCylinderYManifold(scope, 1.75, 2.2, { bevel: 0.2, segments: 24 });
      return wrap(scope.trackM(base.add(scope.trackM(stem.translate([0, 2.5, 0])))));
    },
    tactSwitchCutout: (depth = 6) =>
      wrap(makeCylinderYManifold(scope, 2.15, Math.max(2, depth), { segments: 28 })),

    // 1.3" monochrome OLED module (35.4 x 33.5 x 3.2 mm) + recessed viewing window
    oled13: () => wrap(makeRoundedPlateManifold(scope, 35.4, 24.0, 2.6, 1.2, 0.2)),
    oled13Pocket: (depth = 5) =>
      wrap(makeRoundedPlateManifold(scope, 32.0, 18.0, Math.max(2, depth), 1.6, 0.8)),

    // 36mm x 5mm flat micro speaker with rear magnet cup
    speaker36mm: () => {
      const frame = makeCylinderYManifold(scope, 18.0, 2.4, { bevel: 0.3, segments: 48 }).rotate([
        90, 0, 0,
      ]);
      const magnet = makeCylinderYManifold(scope, 8.8, 3.2, { bevel: 0.3, segments: 36 })
        .rotate([90, 0, 0])
        .translate([0, 0, -2.2]);
      return wrap(scope.trackM(frame.add(magnet)));
    },

    // 18650 Li-Ion rechargeable cell (18.4mm x 65.2mm)
    battery18650: () => {
      const cell = makeCylinderYManifold(scope, 9.2, 64.2, { bevel: 0.6, segments: 40 });
      const cap = makeCylinderYManifold(scope, 3.4, 1.4, { bevel: 0.2, segments: 24 }).translate([
        0, 32.6, 0,
      ]);
      return wrap(scope.trackM(cell.add(cap)));
    },

    // 9mm rotary potentiometer with knurled D-shaft
    potentiometer: () => {
      const body = makeRoundedBoxManifold(scope, 9.5, 9.5, 6.2, 0.5);
      const bushing = makeCylinderYManifold(scope, 3.5, 5.0, { segments: 28 })
        .rotate([90, 0, 0])
        .translate([0, 0, 5.2]);
      const shaft = makeCylinderYManifold(scope, 3.0, 11.0, { bevel: 0.3, segments: 28 })
        .rotate([90, 0, 0])
        .translate([0, 0, 11.5]);
      return wrap(scope.trackM(M.union([body, bushing, shaft])));
    },
  };
}

function createCadApi(
  scope: ManifoldScope,
  paramCollector: Map<string, CadParamDefinition>,
  paramOverrides?: Readonly<Record<string, number>>,
  brepApi?: unknown,
) {
  const { Manifold: M } = scope.wasm;
  const wrap = (m: Manifold) => new CadSolid(scope, m);
  const lib = createHardwareLibrary(scope);

  return {
    lib,
    brep: brepApi,
    sketch: (startX = 0, startY = 0) => new CadSketch(scope, startX, startY),
    param: (
      key: string,
      defaultValue: number,
      opts?: {
        readonly min?: number;
        readonly max?: number;
        readonly step?: number;
        readonly label?: string;
        readonly unit?: string;
      },
    ): number => {
      const def = Number.isFinite(defaultValue) ? defaultValue : 10;
      const min = opts?.min ?? Math.min(def * 0.5, def - 10);
      const max = opts?.max ?? Math.max(def * 1.5, def + 10);
      const step = opts?.step ?? (Math.abs(max - min) <= 10 ? 0.2 : 1);
      const override = paramOverrides?.[key];
      const rawVal = typeof override === "number" && Number.isFinite(override) ? override : def;
      const clamped = Math.min(max, Math.max(min, rawVal));
      if (!paramCollector.has(key)) {
        paramCollector.set(key, {
          key,
          label: opts?.label?.trim() || key,
          defaultValue: def,
          value: clamped,
          min,
          max,
          step,
          unit: opts?.unit,
        });
      }
      return clamped;
    },

    box: (size: readonly [number, number, number]) =>
      wrap(scope.trackM(M.cube([size[0], size[1], size[2]], true))),

    roundedBox: (size: readonly [number, number, number], bevel = 2) =>
      wrap(makeRoundedBoxManifold(scope, size[0], size[1], size[2], bevel)),

    roundedPlate: (
      size: readonly [number, number, number],
      cornerRadius = 4,
      bevel = 0,
      holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
    ) =>
      wrap(makeRoundedPlateManifold(scope, size[0], size[1], size[2], cornerRadius, bevel, holes)),

    beveledPocket: (w: number, h: number, depth: number, cornerRadius = 3, chamfer = 1.1) => {
      const c = Math.min(Math.max(0.2, chamfer), depth * 0.45, Math.min(w, h) * 0.25);
      const mainCS = makeRoundedRectCS(scope, w, h, cornerRadius, 36);
      const mainBody = scope.trackM(mainCS.extrude(depth, 0, 0, 1, true));
      const lipBack = scope.trackM(
        mainCS.extrude(0.2, 0, 0, 1, true).translate([0, 0, depth / 2 - c]),
      );
      const lipFrontCS = makeRoundedRectCS(scope, w + c * 2, h + c * 2, cornerRadius + c, 36);
      const lipFront = scope.trackM(
        lipFrontCS.extrude(0.4, 0, 0, 1, true).translate([0, 0, depth / 2 + 0.15]),
      );
      const bevelFlare = scope.trackM(M.hull([lipBack, lipFront]));
      return wrap(scope.trackM(mainBody.add(bevelFlare)));
    },

    chamferedHole: (radius: number, depth: number, chamfer = 0.9, segments = 40) => {
      const r = Math.max(0.3, radius);
      const c = Math.min(Math.max(0.15, chamfer), depth * 0.4);
      const bore = makeCylinderYManifold(scope, r, depth, { segments });
      const flare = makeCylinderYManifold(scope, r, c + 0.4, {
        radiusHigh: r + c + 0.2,
        segments,
      });
      const flarePos = scope.trackM(flare.translate([0, depth / 2 - c / 2 + 0.1, 0]));
      return wrap(scope.trackM(bore.add(flarePos)));
    },

    cylinder: (
      radius: number,
      height: number,
      opts?: { readonly rTop?: number; readonly bevel?: number; readonly segments?: number },
    ) =>
      wrap(
        makeCylinderYManifold(scope, radius, height, {
          radiusHigh: opts?.rTop,
          bevel: opts?.bevel,
          segments: opts?.segments,
        }),
      ),

    tube: (
      outerRadius: number,
      innerRadius: number,
      depth: number,
      opts?: { readonly bevel?: number; readonly segments?: number },
    ) =>
      wrap(
        makeTubeZManifold(
          scope,
          outerRadius,
          innerRadius,
          depth,
          opts?.bevel ?? 0.3,
          opts?.segments ?? 48,
        ),
      ),

    sphere: (radius: number, segments = 36) =>
      wrap(scope.trackM(M.sphere(Math.max(0.1, radius), segments))),

    torus: (majorR: number, tubeR: number, segments = 44) =>
      wrap(makeTorusManifold(scope, majorR, tubeR, segments)),

    capsule: (radius: number, height: number) => wrap(makeCapsuleYManifold(scope, radius, height)),

    wedge: (size: readonly [number, number, number]) =>
      wrap(
        makeExtrudePolygonManifold(
          scope,
          [
            [-size[0] / 2, -size[1] / 2],
            [size[0] / 2, -size[1] / 2],
            [-size[0] / 2, size[1] / 2],
          ],
          size[2],
          { centerXy: false },
        ),
      ),

    polygon: (
      points: ReadonlyArray<readonly [number, number]>,
      depth: number,
      opts?: {
        readonly holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
        readonly centerXy?: boolean;
        readonly twist?: number;
        readonly scaleTop?: number | readonly [number, number];
        readonly divisions?: number;
      },
    ) => wrap(makeExtrudePolygonManifold(scope, points, depth, opts)),

    revolve: (
      profile: ReadonlyArray<readonly [number, number]>,
      opts?: { readonly degrees?: number; readonly segments?: number },
    ) => wrap(makeLatheYManifold(scope, profile, opts?.degrees ?? 360, opts?.segments ?? 48)),

    loft: (
      slices: ReadonlyArray<LoftSliceInput>,
      opts?: { readonly smooth?: boolean; readonly steps?: number },
    ) => wrap(makeLoftYManifold(scope, slices, opts)),

    sweep: (
      path3d: ReadonlyArray<readonly [number, number, number]>,
      radius: number,
      segments = 18,
      cornerRadius = 0,
    ) => wrap(makeSweepManifold(scope, path3d, radius, segments, cornerRadius)),

    splineSweep: (
      controlPoints: ReadonlyArray<readonly [number, number, number]>,
      radius: number,
      opts?: {
        readonly mode?: "catmull" | "fillet";
        readonly cornerRadius?: number;
        readonly stepsPerSpan?: number;
        readonly segments?: number;
      },
    ) => {
      const pts =
        opts?.mode === "fillet"
          ? filletPolyline3D(
              controlPoints,
              opts?.cornerRadius ?? radius * 3.2,
              opts?.stepsPerSpan ?? 6,
            )
          : catmullRom3D(controlPoints, opts?.stepsPerSpan ?? 6);
      return wrap(makeSweepManifold(scope, pts, radius, opts?.segments ?? 18, 0));
    },

    gear: (opts: {
      readonly teeth?: number;
      readonly module?: number;
      readonly thickness?: number;
      readonly boreRadius?: number;
    }) => wrap(makeGearManifold(scope, opts)),

    thread: (opts: {
      readonly radius?: number;
      readonly pitch?: number;
      readonly height?: number;
      readonly depth?: number;
      readonly segments?: number;
    }) => wrap(makeThreadYManifold(scope, opts)),

    bolt: (opts: {
      readonly radius?: number;
      readonly length?: number;
      readonly headRadius?: number;
      readonly headHeight?: number;
      readonly pitch?: number;
      readonly socketDepth?: number;
    }) => wrap(makeBoltYManifold(scope, opts)),

    hexGrille: (w: number, h: number, depth: number, cellRadius = 2.6, wall = 1.2) =>
      wrap(makeHexGrilleManifold(scope, w, h, depth, cellRadius, wall)),

    snapClip: (opts?: {
      readonly width?: number;
      readonly length?: number;
      readonly thickness?: number;
      readonly hookDepth?: number;
    }) => {
      const w = Math.max(2, opts?.width ?? 6);
      const len = Math.max(6, opts?.length ?? 14);
      const t = Math.max(1.2, opts?.thickness ?? 1.8);
      const hook = Math.max(0.8, opts?.hookDepth ?? 1.6);
      const poly: SimplePolygon = [
        [0, 0],
        [t * 1.25, 0],
        [t * 0.85, len - hook * 1.4],
        [t * 0.85 + hook, len - hook * 1.4],
        [t * 0.85, len],
        [0, len],
      ];
      return wrap(makeExtrudePolygonManifold(scope, poly, w, { centerXy: true }));
    },

    text3d: (
      text: string,
      opts?: {
        readonly heightMm?: number;
        readonly depthMm?: number;
        readonly strokeMm?: number;
        readonly letterSpacing?: number;
      },
    ) => wrap(makeText3DManifold(scope, text, opts)),

    knurledCylinder: (radius: number, height: number, ridges = 16, grooveRadius = 1.1) => {
      const base = makeCylinderYManifold(scope, radius, height, { bevel: 0.6, segments: 56 });
      const notch = makeCylinderYManifold(scope, grooveRadius, height + 2, { segments: 14 });
      const cuts: Manifold[] = [];
      const count = Math.max(6, Math.min(48, Math.round(ridges)));
      for (let i = 0; i < count; i += 1) {
        const a = (i / count) * Math.PI * 2;
        cuts.push(scope.trackM(notch.translate([Math.cos(a) * radius, 0, Math.sin(a) * radius])));
      }
      const allCuts = scope.trackM(M.union(cuts));
      return wrap(scope.trackM(base.subtract(allCuts)));
    },

    countersunkHole: (shaftR: number, headR: number, headDepth: number, totalDepth: number) => {
      const shaft = makeCylinderYManifold(scope, shaftR, totalDepth, { segments: 28 });
      const head = makeCylinderYManifold(scope, shaftR, headDepth, {
        radiusHigh: headR,
        segments: 28,
      });
      const shiftedHead = scope.trackM(head.translate([0, totalDepth / 2 - headDepth / 2, 0]));
      return wrap(scope.trackM(shaft.add(shiftedHead)));
    },

    slot: (length: number, width: number, depth: number, bevel = 0) =>
      wrap(
        makeRoundedPlateManifold(
          scope,
          Math.max(width, length),
          Math.max(0.4, width),
          Math.max(0.4, depth),
          Math.max(0.2, width * 0.49),
          bevel,
        ),
      ),

    screwBoss: (outerR: number, holeR: number, height: number) => {
      const body = makeCylinderYManifold(scope, outerR, height, { bevel: 0.4, segments: 36 });
      const bore = makeCylinderYManifold(scope, holeR, height + 2, { segments: 28 });
      return wrap(scope.trackM(body.subtract(bore)));
    },

    shell: (solid: CadSolid, wallMm: number, openFace?: "top" | "bottom" | "front" | "back") => {
      const b = solid.bounds();
      const sx = b.max[0] - b.min[0];
      const sy = b.max[1] - b.min[1];
      const sz = b.max[2] - b.min[2];
      const w = Math.max(0.5, wallMm);
      const scaleX = Math.max(0.1, (sx - w * 2) / Math.max(0.1, sx));
      const scaleY = Math.max(0.1, (sy - w * 2) / Math.max(0.1, sy));
      const scaleZ = Math.max(0.1, (sz - w * 2) / Math.max(0.1, sz));
      const cx = (b.min[0] + b.max[0]) / 2;
      const cy = (b.min[1] + b.max[1]) / 2;
      const cz = (b.min[2] + b.max[2]) / 2;
      let inner = scope.trackM(solid.raw.translate([-cx, -cy, -cz]));
      inner = scope.trackM(inner.scale([scaleX, scaleY, scaleZ]));
      let ox = cx;
      let oy = cy;
      let oz = cz;
      if (openFace === "front") oz += w * 1.6;
      else if (openFace === "back") oz -= w * 1.6;
      else if (openFace === "top") oy += w * 1.6;
      else if (openFace === "bottom") oy -= w * 1.6;
      inner = scope.trackM(inner.translate([ox, oy, oz]));
      return wrap(scope.trackM(solid.raw.subtract(inner)));
    },

    hull: (...solids: ReadonlyArray<CadSolid>) => {
      if (solids.length === 0) throw new Error("cad.hull requires at least one solid.");
      return wrap(scope.trackM(M.hull(solids.map((s) => s.raw))));
    },

    union: (...solids: ReadonlyArray<CadSolid>) => {
      if (solids.length === 0) throw new Error("cad.union requires at least one solid.");
      return wrap(scope.trackM(M.union(solids.map((s) => s.raw))));
    },

    cut: (base: CadSolid, ...cutters: ReadonlyArray<CadSolid>) => base.cut(...cutters),

    intersect: (...solids: ReadonlyArray<CadSolid>) => {
      if (solids.length === 0) throw new Error("cad.intersect requires at least one solid.");
      let cur = solids[0]!.raw;
      for (let i = 1; i < solids.length; i += 1) {
        cur = scope.trackM(cur.intersect(solids[i]!.raw));
      }
      return wrap(cur);
    },

    linearArray: (
      solid: CadSolid,
      count: number,
      step: readonly [number, number, number],
      centered = true,
    ) => {
      const n = Math.max(1, Math.min(64, Math.round(count)));
      const start = centered ? -(n - 1) / 2 : 0;
      const copies: Manifold[] = [];
      for (let i = 0; i < n; i += 1) {
        const k = start + i;
        copies.push(scope.trackM(solid.raw.translate([step[0] * k, step[1] * k, step[2] * k])));
      }
      return wrap(copies.length === 1 ? copies[0]! : scope.trackM(M.union(copies)));
    },

    polarArray: (solid: CadSolid, count: number, radius: number, axis: "x" | "y" | "z" = "y") => {
      const n = Math.max(1, Math.min(64, Math.round(count)));
      const copies: Manifold[] = [];
      for (let i = 0; i < n; i += 1) {
        const deg = (360 * i) / n;
        const rad = deg * DEG_TO_RAD;
        const c = Math.cos(rad) * radius;
        const s = Math.sin(rad) * radius;
        if (axis === "x") {
          copies.push(scope.trackM(solid.raw.rotate([deg, 0, 0]).translate([0, c, s])));
        } else if (axis === "z") {
          copies.push(scope.trackM(solid.raw.rotate([0, 0, deg]).translate([c, s, 0])));
        } else {
          copies.push(scope.trackM(solid.raw.rotate([0, -deg, 0]).translate([c, 0, s])));
        }
      }
      return wrap(copies.length === 1 ? copies[0]! : scope.trackM(M.union(copies)));
    },
  };
}

interface RawCadScriptPart {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly group?: unknown;
  readonly parentId?: unknown;
  readonly fabrication?: unknown;
  readonly solid?: unknown;
  readonly pos?: unknown;
  readonly position?: unknown;
  readonly rot?: unknown;
  readonly rotation?: unknown;
  readonly color?: unknown;
  readonly material?: unknown;
  readonly opacity?: unknown;
  readonly emissive?: unknown;
  readonly emissiveIntensity?: unknown;
  readonly label?: unknown;
  readonly labelFace?: unknown;
  readonly display?: unknown;
  readonly motion?: unknown;
  readonly stress?: unknown;
}

const VALID_MATERIALS = new Set<Build3DMaterialKind>([
  "pla",
  "matte",
  "glossy",
  "metal",
  "brass",
  "glass",
  "rubber",
  "wood",
]);

const VALID_PART_FABS = new Set<Build3DPartFabrication>([
  "3d-print",
  "laser-cut",
  "cnc",
  "hardware",
  "decal",
]);

const VALID_LABEL_FACES = new Set<Build3DLabelFace>(["front", "top", "back", "left", "right"]);

function toVec3(
  val: unknown,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  if (!Array.isArray(val) || val.length < 3) return fallback;
  return [
    typeof val[0] === "number" && Number.isFinite(val[0]) ? val[0] : fallback[0],
    typeof val[1] === "number" && Number.isFinite(val[1]) ? val[1] : fallback[1],
    typeof val[2] === "number" && Number.isFinite(val[2]) ? val[2] : fallback[2],
  ];
}

/**
 * Safely executes a programmatic `t3-cad` JavaScript CAD script inside a restricted scope
 * backed by the Manifold-3D C++ WASM kernel, returning compiled watertight meshes and a
 * normalized `Build3DSpec` for Editor, Try it, Build it, DFM checks, and exporters.
 */
export async function executeCadScriptWithManifold(
  scriptSource: string,
  options?: {
    readonly wasmUrl?: string | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
    readonly brepApi?: unknown;
    readonly extractExternalSolid?:
      | ((
          solid: unknown,
          meta: {
            readonly id: string;
            readonly name: string;
            readonly pos?: readonly [number, number, number] | undefined;
            readonly rot?: readonly [number, number, number] | undefined;
          },
        ) => { readonly mesh: CompiledManifoldMesh } | null)
      | undefined;
  },
): Promise<CompiledBuild3DResult> {
  const wasm = await initManifoldKernel(options);
  const scope = new ManifoldScope(wasm);
  const paramCollector = new Map<string, CadParamDefinition>();
  let usedBrep = false;
  try {
    const cad = createCadApi(scope, paramCollector, options?.paramOverrides, options?.brepApi);
    const cleaned = scriptSource
      .trim()
      .replace(/^```(?:t3-cad|cad|js|javascript)?\s*\n/i, "")
      .replace(/\n?```$/, "");

    const runner = new Function(
      "cad",
      "Math",
      "window",
      "document",
      "globalThis",
      "self",
      "fetch",
      "process",
      "require",
      "XMLHttpRequest",
      "WebSocket",
      `"use strict";\n${cleaned}`,
    ) as (cadApi: ReturnType<typeof createCadApi>, math: Math) => unknown;

    const output = runner(cad, Math);
    if (!output || typeof output !== "object") {
      return {
        ok: false,
        error: "t3-cad script must return `{ title, parts: [{ id, name, solid, ... }] }`.",
        spec: null,
        parts: [],
      };
    }

    const obj = output as Record<string, unknown>;
    if (!Array.isArray(obj.parts) || obj.parts.length === 0) {
      return {
        ok: false,
        error: "t3-cad script returned an empty or missing `parts` array.",
        spec: null,
        parts: [],
      };
    }

    const compiledParts: CompiledBuild3DPart[] = [];
    const normalizedParts: Build3DPart[] = [];

    for (let i = 0; i < obj.parts.length; i += 1) {
      const raw = obj.parts[i] as RawCadScriptPart | null;
      if (!raw || typeof raw !== "object") continue;
      let mesh: CompiledManifoldMesh;
      const partId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `part-${i + 1}`;
      const partName =
        typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : `Part ${i + 1}`;
      const rawPos = raw.pos ?? raw.position;
      const rawRot = raw.rot ?? raw.rotation;
      if (raw.solid instanceof CadSolid) {
        mesh = extractManifoldMesh(raw.solid.raw);
      } else {
        const ext =
          options?.extractExternalSolid?.(raw.solid, {
            id: partId,
            name: partName,
            pos: rawPos !== undefined ? toVec3(rawPos, [0, 0, 0]) : undefined,
            rot: rawRot !== undefined ? toVec3(rawRot, [0, 0, 0]) : undefined,
          }) ?? null;
        if (!ext) {
          return {
            ok: false,
            error: `Part #${i + 1} ("${partName}") is missing a valid \`solid\` created via \`cad.*\` or \`cad.brep.*\`.`,
            spec: null,
            parts: [],
          };
        }
        usedBrep = true;
        mesh = ext.mesh;
      }
      const size: readonly [number, number, number] = [
        Math.max(0.2, mesh.localBounds.max[0] - mesh.localBounds.min[0]),
        Math.max(0.2, mesh.localBounds.max[1] - mesh.localBounds.min[1]),
        Math.max(0.2, mesh.localBounds.max[2] - mesh.localBounds.min[2]),
      ];
      const hasExplicitPos = raw.pos !== undefined || raw.position !== undefined;
      let pos: readonly [number, number, number];
      if (hasExplicitPos) {
        pos = toVec3(raw.pos ?? raw.position, [0, 0, 0]);
      } else {
        // Recenter mesh around its geometric center so Explode, Gizmo, and Plate Packing stay centered
        // while keeping every world vertex coordinate 100% identical!
        const cx = (mesh.localBounds.min[0] + mesh.localBounds.max[0]) / 2;
        const cy = (mesh.localBounds.min[1] + mesh.localBounds.max[1]) / 2;
        const cz = (mesh.localBounds.min[2] + mesh.localBounds.max[2]) / 2;
        if (Math.abs(cx) > 1e-4 || Math.abs(cy) > 1e-4 || Math.abs(cz) > 1e-4) {
          const shifted = new Float32Array(mesh.positions.length);
          for (let k = 0; k < mesh.positions.length; k += 3) {
            shifted[k] = mesh.positions[k]! - cx;
            shifted[k + 1] = mesh.positions[k + 1]! - cy;
            shifted[k + 2] = mesh.positions[k + 2]! - cz;
          }
          mesh = {
            ...mesh,
            positions: shifted,
            localBounds: {
              min: [
                mesh.localBounds.min[0] - cx,
                mesh.localBounds.min[1] - cy,
                mesh.localBounds.min[2] - cz,
              ],
              max: [
                mesh.localBounds.max[0] - cx,
                mesh.localBounds.max[1] - cy,
                mesh.localBounds.max[2] - cz,
              ],
            },
          };
        }
        pos = [cx, cy, cz];
      }
      const rotRaw = raw.rot ?? raw.rotation;
      const rot = rotRaw !== undefined ? toVec3(rotRaw, [0, 0, 0]) : undefined;
      const color =
        typeof raw.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(raw.color.trim())
          ? raw.color.trim()
          : "#7b8a97";

      const part: Build3DPart = {
        id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `part-${i + 1}`,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : `Part ${i + 1}`,
        group: typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : undefined,
        parentId:
          typeof raw.parentId === "string" && raw.parentId.trim() ? raw.parentId.trim() : undefined,
        fabrication:
          typeof raw.fabrication === "string" &&
          VALID_PART_FABS.has(raw.fabrication as Build3DPartFabrication)
            ? (raw.fabrication as Build3DPartFabrication)
            : undefined,
        shape: "box",
        size,
        position: pos,
        rotation: rot,
        color,
        material:
          typeof raw.material === "string" &&
          VALID_MATERIALS.has(raw.material as Build3DMaterialKind)
            ? (raw.material as Build3DMaterialKind)
            : undefined,
        opacity:
          typeof raw.opacity === "number" && Number.isFinite(raw.opacity)
            ? Math.min(1, Math.max(0.05, raw.opacity))
            : undefined,
        emissive:
          typeof raw.emissive === "string" && /^#[0-9a-fA-F]{3,8}$/.test(raw.emissive.trim())
            ? raw.emissive.trim()
            : undefined,
        emissiveIntensity:
          typeof raw.emissiveIntensity === "number" && Number.isFinite(raw.emissiveIntensity)
            ? Math.min(8, Math.max(0, raw.emissiveIntensity))
            : undefined,
        label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : undefined,
        labelFace:
          typeof raw.labelFace === "string" &&
          VALID_LABEL_FACES.has(raw.labelFace as Build3DLabelFace)
            ? (raw.labelFace as Build3DLabelFace)
            : undefined,
        display: parseBuild3DDisplay(raw.display),
        motion: parseBuild3DMotion(raw.motion),
        stress:
          raw.stress && typeof raw.stress === "object"
            ? (raw.stress as Build3DStressHint)
            : undefined,
      };
      normalizedParts.push(part);
      compiledParts.push({ part, mesh });
    }

    const buildRaw = parseBuild3DGuide(obj.build);
    const fabRaw = obj.fabrication;
    const fabrication: Build3DFabrication =
      fabRaw === "3d-print" || fabRaw === "laser-cut" || fabRaw === "cnc" || fabRaw === "assembly"
        ? fabRaw
        : "assembly";

    const spec: Build3DSpec = {
      title:
        typeof obj.title === "string" && obj.title.trim()
          ? obj.title.trim()
          : "Parametric CAD Build",
      summary:
        typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : undefined,
      units: "mm",
      fabrication,
      parts: normalizedParts,
      build: buildRaw,
    };

    return {
      ok: true,
      error: null,
      spec,
      parts: compiledParts,
      paramDefs: paramCollector.size > 0 ? Array.from(paramCollector.values()) : undefined,
      usedBrep: usedBrep || undefined,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "CAD script execution error.",
      spec: null,
      parts: [],
    };
  } finally {
    scope.dispose();
  }
}

export interface CompiledBuild3DValidation {
  readonly report: Build3DValidationReport;
  readonly overlaps: ReadonlyArray<Build3DOverlapBox>;
  readonly totalPrintableVolumeCm3: number;
  readonly estimatedPlaGrams: number;
  readonly totalTriangles: number;
}

function aabbIntersectsQuick(a: Aabb3, b: Aabb3, margin = -0.3): boolean {
  return (
    a.min[0] <= b.max[0] + margin &&
    a.max[0] >= b.min[0] - margin &&
    a.min[1] <= b.max[1] + margin &&
    a.max[1] >= b.min[1] - margin &&
    a.min[2] <= b.max[2] + margin &&
    a.max[2] >= b.min[2] - margin
  );
}

/**
 * Validates a Manifold-compiled assembly using exact C++ solid-to-solid boolean intersection
 * tests (eliminating hollow-enclosure false positives) plus exact filament volume metrics.
 */
export async function validateCompiledBuild3D(
  compiled: CompiledBuild3DResult,
  options?: { readonly wasmUrl?: string | undefined },
): Promise<CompiledBuild3DValidation> {
  if (!compiled.ok || !compiled.spec) {
    return {
      report: {
        ok: false,
        parseError: compiled.error ?? "Compilation failed.",
        spec: null,
        summary: null,
        diagnostics: [
          {
            severity: "error",
            code: "parse-error",
            partIds: [],
            message: compiled.error ?? "Compilation failed.",
          },
        ],
      },
      overlaps: [],
      totalPrintableVolumeCm3: 0,
      estimatedPlaGrams: 0,
      totalTriangles: 0,
    };
  }

  const spec = compiled.spec;
  const localBoundsByPartId = new Map<string, Aabb3>();
  let totalPrintableVolumeMm3 = 0;
  let totalTriangles = 0;
  for (const entry of compiled.parts) {
    localBoundsByPartId.set(entry.part.id, entry.mesh.localBounds);
    totalTriangles += Math.floor(entry.mesh.indices.length / 3);
    if (inferPartFabrication(entry.part, spec.fabrication) === "3d-print") {
      totalPrintableVolumeMm3 += entry.mesh.volumeMm3;
    }
  }

  const worldMap = resolveSpecWorldTransforms(spec, localBoundsByPartId);
  const exactOverlaps: Build3DOverlapBox[] = [];

  // Run exact C++ Manifold boolean intersection ONLY for pairs whose world AABBs overlap
  const wasm = await initManifoldKernel(options);
  const scope = new ManifoldScope(wasm);
  try {
    const worldManifolds = new Map<string, Manifold>();
    const getWorldManifold = (entry: CompiledBuild3DPart): Manifold | null => {
      const cached = worldManifolds.get(entry.part.id);
      if (cached) return cached;
      const world = worldMap.get(entry.part.id);
      if (!world) return null;
      try {
        const localM = scope.trackM(
          new wasm.Manifold(
            new wasm.Mesh({
              numProp: 3,
              vertProperties: entry.mesh.positions,
              triVerts: entry.mesh.indices,
            }),
          ),
        );
        const m = world.matrix;
        const transformed = scope.trackM(
          localM.transform([
            m[0]!,
            m[1]!,
            m[2]!,
            m[3]!,
            m[4]!,
            m[5]!,
            m[6]!,
            m[7]!,
            m[8]!,
            m[9]!,
            m[10]!,
            m[11]!,
            m[12]!,
            m[13]!,
            m[14]!,
            m[15]!,
          ]),
        );
        worldManifolds.set(entry.part.id, transformed);
        return transformed;
      } catch {
        return null;
      }
    };

    for (let i = 0; i < compiled.parts.length; i += 1) {
      const a = compiled.parts[i]!;
      const fabA = inferPartFabrication(a.part, spec.fabrication);
      if (fabA === "decal" || a.part.material === "glass" || a.mesh.volumeMm3 < 1) continue;
      const worldA = worldMap.get(a.part.id);
      if (!worldA) continue;

      for (let j = i + 1; j < compiled.parts.length; j += 1) {
        const b = compiled.parts[j]!;
        if (a.part.parentId === b.part.id || b.part.parentId === a.part.id) continue;
        const fabB = inferPartFabrication(b.part, spec.fabrication);
        if (fabB === "decal" || b.part.material === "glass" || b.mesh.volumeMm3 < 1) continue;
        const worldB = worldMap.get(b.part.id);
        if (!worldB || !aabbIntersectsQuick(worldA.worldAabb, worldB.worldAabb, -0.35)) continue;

        const mA = getWorldManifold(a);
        const mB = getWorldManifold(b);
        if (!mA || !mB) continue;

        const inter = scope.trackM(mA.intersect(mB));
        if (inter.isEmpty()) continue;
        const interVol = inter.volume();
        const smallerVol = Math.min(a.mesh.volumeMm3, b.mesh.volumeMm3);
        // Flag genuine solid collisions (> 18 mm^3 and > 8% of smaller part, ignoring tiny press-fit fillets)
        if (interVol > 18 && interVol / Math.max(1, smallerVol) > 0.08) {
          const box = inter.boundingBox();
          exactOverlaps.push({
            partIds: [a.part.id, b.part.id],
            partNames: [a.part.name, b.part.name],
            min: [box.min[0], box.min[1], box.min[2]],
            max: [box.max[0], box.max[1], box.max[2]],
            dims: [
              Math.max(0, box.max[0] - box.min[0]),
              Math.max(0, box.max[1] - box.min[1]),
              Math.max(0, box.max[2] - box.min[2]),
            ],
          });
        }
      }
    }
  } finally {
    scope.dispose();
  }

  const report = validateBuild3DSpec(spec, {
    localBoundsByPartId,
    exactOverlaps,
  });
  const totalPrintableVolumeCm3 = Number((totalPrintableVolumeMm3 / 1000).toFixed(1));
  // Matches typical FDM 3-perimeter + 20% gyroid infill density (~42% effective solid volume * 1.24 g/cm^3 PLA)
  const estimatedPlaGrams = Number((totalPrintableVolumeCm3 * 0.42 * 1.24).toFixed(1));
  return {
    report,
    overlaps: exactOverlaps,
    totalPrintableVolumeCm3,
    estimatedPlaGrams,
    totalTriangles,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function encodeTypedArrayBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Renders the EXACT compiled Manifold triangle meshes into a self-contained 2×2 multi-angle
 * studio contact sheet (Isometric 3/4, Front, Right Side, Top) with 3-point directional lighting,
 * glossy specular highlights, millimeter ground grid, and exact collision wireframes.
 */
export function renderCompiledBuild3DPreviewHtml(
  compiled: CompiledBuild3DResult,
  validation: CompiledBuild3DValidation,
  appearance: "light" | "dark" = "light",
  extraMeta?: string,
): string {
  const spec = compiled.spec!;
  const localBoundsByPartId = new Map<string, Aabb3>(
    compiled.parts.map((entry) => [entry.part.id, entry.mesh.localBounds]),
  );
  const worldMap = resolveSpecWorldTransforms(spec, localBoundsByPartId);

  // Transform all Manifold vertices into world space and pack compactly as base64 Float32 + Uint32
  const serializedParts = compiled.parts.map((entry) => {
    const resolved = worldMap.get(entry.part.id)!;
    const m = resolved.matrix;
    const src = entry.mesh.positions;
    const worldPos = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      const x = src[i]!;
      const y = src[i + 1]!;
      const z = src[i + 2]!;
      worldPos[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      worldPos[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      worldPos[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    }
    return {
      id: entry.part.id,
      color: entry.part.color,
      material: entry.part.material ?? "pla",
      opacity:
        entry.part.material === "glass"
          ? Math.min(entry.part.opacity ?? 0.34, 0.34)
          : (entry.part.opacity ?? 1),
      posB64: encodeTypedArrayBase64(
        new Uint8Array(worldPos.buffer, worldPos.byteOffset, worldPos.byteLength),
      ),
      idxB64: encodeTypedArrayBase64(
        new Uint8Array(
          entry.mesh.indices.buffer,
          entry.mesh.indices.byteOffset,
          entry.mesh.indices.byteLength,
        ),
      ),
    };
  });

  const payloadJson = JSON.stringify({
    appearance,
    parts: serializedParts,
    overlaps: validation.overlaps,
  }).replaceAll("</script", "<\\/script");

  const bg = appearance === "dark" ? "#0f1115" : "#f4f6f8";
  const card = appearance === "dark" ? "#171b22" : "#ffffff";
  const fg = appearance === "dark" ? "#eef2f6" : "#111827";
  const muted = appearance === "dark" ? "#94a3b8" : "#4b5563";
  const border = appearance === "dark" ? "#262c36" : "#d8dee6";
  const report = validation.report;
  const errors = report.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = report.diagnostics.filter((d) => d.severity === "warning").length;
  const summaryText = report.summary
    ? `${report.summary.partCount} parts (${report.summary.printableCount} printed · ~${validation.estimatedPlaGrams}g PLA) · ${report.summary.widthMm}×${report.summary.depthMm}×${report.summary.heightMm} mm · ${validation.totalTriangles.toLocaleString()} tris${extraMeta ? ` · ${extraMeta}` : ""}`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: ${bg}; color: ${fg}; font-family: Inter, system-ui, sans-serif; width: 880px; padding: 14px; }
  .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 12px; }
  .title { font-size: 15px; font-weight: 700; }
  .meta { font-size: 12px; color: ${muted}; }
  .badges { display: flex; gap: 6px; font-size: 11px; font-weight: 600; }
  .badge { padding: 3px 8px; border-radius: 999px; border: 1px solid ${border}; background: ${card}; }
  .badge.ok { color: #16a34a; }
  .badge.warn { color: #d97706; }
  .badge.err { color: #dc2626; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .cell { background: ${card}; border: 1px solid ${border}; border-radius: 10px; overflow: hidden; }
  .cell-label { font-size: 11px; font-weight: 600; color: ${muted}; padding: 6px 10px; border-bottom: 1px solid ${border}; display: flex; justify-content: space-between; }
  canvas { display: block; width: 420px; height: 280px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">${escapeHtml(spec.title)}</div>
      <div class="meta">${escapeHtml(summaryText)}</div>
    </div>
    <div class="badges">
      <span class="badge ${errors > 0 ? "err" : warnings > 0 ? "warn" : "ok"}">${errors > 0 ? `${errors} errors` : warnings > 0 ? `${warnings} warnings` : "Watertight CAD"}</span>
    </div>
  </div>
  <div class="grid">
    <div class="cell"><div class="cell-label"><span>Isometric (3/4 Front-Right)</span><span>+Y up · +Z front</span></div><canvas id="v0" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Front (+Z)</span><span>X horizontal · Y vertical</span></div><canvas id="v1" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Section A-A Cutaway (X ≤ 0)</span><span>Internal walls &amp; cavities</span></div><canvas id="v2" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Top (+Y)</span><span>X horizontal · Z depth</span></div><canvas id="v3" width="420" height="280"></canvas></div>
  </div>
<script>
const DATA = ${payloadJson};
const DEG = Math.PI / 180;

function decodeB64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
function hexToRgb(hex) {
  let c = (hex || "#8899aa").replace("#", "");
  if (c.length === 3) c = c[0]+c[0]+c[1]+c[1]+c[2]+c[2];
  const n = parseInt(c.slice(0, 6), 16) || 0x8899aa;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const decodedParts = [];
let minX=1e9, minY=1e9, minZ=1e9, maxX=-1e9, maxY=-1e9, maxZ=-1e9;
for (const p of DATA.parts) {
  const pos = new Float32Array(decodeB64(p.posB64));
  const idx = new Uint32Array(decodeB64(p.idxB64));
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i+1], z = pos[i+2];
    if (x<minX) minX=x; if (y<minY) minY=y; if (z<minZ) minZ=z;
    if (x>maxX) maxX=x; if (y>maxY) maxY=y; if (z>maxZ) maxZ=z;
  }
  const specBoost = p.material === "metal" || p.material === "brass" ? 0.55 : p.material === "glossy" || p.material === "glass" ? 0.42 : 0.14;
  decodedParts.push({ pos, idx, rgb: hexToRgb(p.color), opacity: p.opacity, specBoost });
}

const cx = isFinite(minX) ? (minX+maxX)/2 : 0;
const cy = isFinite(minY) ? (minY+maxY)/2 : 0;
const cz = isFinite(minZ) ? (minZ+maxZ)/2 : 0;
const span = Math.max(20, maxX-minX, maxY-minY, maxZ-minZ);

const VIEWS = [
  { id: "v0", yaw: 32*DEG, pitch: 22*DEG, sectionX: false },
  { id: "v1", yaw: 0, pitch: 0, sectionX: false },
  { id: "v2", yaw: -74*DEG, pitch: 12*DEG, sectionX: true },
  { id: "v3", yaw: 0, pitch: 89.5*DEG, sectionX: false },
];

function projectPt(x, y, z, cyaw, syaw, cp, sp, scale, hw, hh) {
  const x0 = x - cx, y0 = y - cy, z0 = z - cz;
  const x1 = x0 * cyaw - z0 * syaw;
  const z1 = x0 * syaw + z0 * cyaw;
  const y2 = y0 * cp - z1 * sp;
  const z2 = y0 * sp + z1 * cp;
  return [hw + x1 * scale, hh - y2 * scale, z2];
}

for (const view of VIEWS) {
  const canvas = document.getElementById(view.id);
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height, hw = W/2, hh = H/2;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  if (DATA.appearance === "dark") {
    grad.addColorStop(0, "#171c25");
    grad.addColorStop(1, "#0f1319");
  } else {
    grad.addColorStop(0, "#fafbfc");
    grad.addColorStop(1, "#eef2f6");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  const scale = (Math.min(W, H) * 0.74) / span;
  const cyaw = Math.cos(view.yaw), syaw = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);

  // Millimeter floor grid at y = 0
  ctx.strokeStyle = DATA.appearance === "dark" ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.07)";
  ctx.lineWidth = 1;
  const step = Math.max(10, Math.pow(10, Math.floor(Math.log10(span / 4))));
  const half = Math.ceil(span / step) * step;
  for (let g = -half; g <= half; g += step) {
    const p1 = projectPt(cx + g, 0, cz - half, cyaw, syaw, cp, sp, scale, hw, hh);
    const p2 = projectPt(cx + g, 0, cz + half, cyaw, syaw, cp, sp, scale, hw, hh);
    ctx.beginPath(); ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
    const p3 = projectPt(cx - half, 0, cz + g, cyaw, syaw, cp, sp, scale, hw, hh);
    const p4 = projectPt(cx + half, 0, cz + g, cyaw, syaw, cp, sp, scale, hw, hh);
    ctx.beginPath(); ctx.moveTo(p3[0], p3[1]); ctx.lineTo(p4[0], p4[1]); ctx.stroke();
  }

  const image = ctx.getImageData(0, 0, W, H);
  const imgData = image.data;
  const zbuf = new Float32Array(W * H).fill(-1e9);

  // View-space key, rim, fill light directions
  const renderPart = (p, isAlpha) => {
    const pos = p.pos, idx = p.idx, rgb = p.rgb, alpha = p.opacity, specBoost = p.specBoost;
    const nVerts = pos.length / 3;
    const proj = new Float32Array(nVerts * 3);
    for (let i = 0; i < nVerts; i++) {
      const x0 = pos[i*3] - cx, y0 = pos[i*3+1] - cy, z0 = pos[i*3+2] - cz;
      const x1 = x0 * cyaw - z0 * syaw;
      const z1 = x0 * syaw + z0 * cyaw;
      const y2 = y0 * cp - z1 * sp;
      const z2 = y0 * sp + z1 * cp;
      proj[i*3] = hw + x1 * scale;
      proj[i*3+1] = hh - y2 * scale;
      proj[i*3+2] = z2;
    }

    for (let t = 0; t < idx.length; t += 3) {
      const ia = idx[t]*3, ib = idx[t+1]*3, ic = idx[t+2]*3;
      if (view.sectionX && (pos[ia] + pos[ib] + pos[ic]) / 3 > cx + 0.1) continue;
      const ax = proj[ia], ay = proj[ia+1], az = proj[ia+2];
      const bx = proj[ib], by = proj[ib+1], bz = proj[ib+2];
      const cxp = proj[ic], cyp = proj[ic+1], czp = proj[ic+2];
      const area = (bx - ax)*(cyp - ay) - (cxp - ax)*(by - ay);
      if (Math.abs(area) < 0.01) continue;
      const isBackface = area > 0;
      if (!isAlpha && !view.sectionX && isBackface) continue;

      const ux = pos[ib]-pos[ia], uy = pos[ib+1]-pos[ia+1], uz = pos[ib+2]-pos[ia+2];
      const vx = pos[ic]-pos[ia], vy = pos[ic+1]-pos[ia+1], vz = pos[ic+2]-pos[ia+2];
      let nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;

      const nx1 = nx * cyaw - nz * syaw;
      const nz1 = nx * syaw + nz * cyaw;
      const ny2 = ny * cp - nz1 * sp;
      const nz2 = ny * sp + nz1 * cp;

      const key = Math.max(0, (isBackface ? -1 : 1) * (nx1*0.42 + ny2*0.64 + nz2*0.64));
      const fill = Math.max(0, -nx1*0.55 + ny2*0.25 + nz2*0.35);
      const rim = Math.pow(Math.max(0, 1 - Math.abs(nz2)), 2.2) * 0.22;
      const spec = isBackface ? 0 : Math.pow(Math.max(0, nx1*0.24 + ny2*0.45 + nz2*0.86), 24) * specBoost;
      const shade = 0.26 + key * 0.64 + fill * 0.16 + rim;
      // Distinct warm orange-terracotta tint on sliced internal walls in Section A-A Cutaway
      const baseR = isBackface ? Math.round(rgb[0] * 0.55 + 95) : rgb[0];
      const baseG = isBackface ? Math.round(rgb[1] * 0.45 + 48) : rgb[1];
      const baseB = isBackface ? Math.round(rgb[2] * 0.35 + 22) : rgb[2];
      const r = Math.min(255, Math.round(baseR * shade + spec * 255));
      const g = Math.min(255, Math.round(baseG * shade + spec * 248));
      const b = Math.min(255, Math.round(baseB * shade + spec * 238));

      const minPx = Math.max(0, Math.floor(Math.min(ax, bx, cxp)));
      const maxPx = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cxp)));
      const minPy = Math.max(0, Math.floor(Math.min(ay, by, cyp)));
      const maxPy = Math.min(H - 1, Math.ceil(Math.max(ay, by, cyp)));
      const invArea = 1 / area;

      for (let py = minPy; py <= maxPy; py++) {
        const sy = py + 0.5;
        for (let px = minPx; px <= maxPx; px++) {
          const sx = px + 0.5;
          const w0 = ((bx - sx)*(cyp - sy) - (cxp - sx)*(by - sy)) * invArea;
          const w1 = ((cxp - sx)*(ay - sy) - (ax - sx)*(cyp - sy)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 < -0.0005 || w1 < -0.0005 || w2 < -0.0005) continue;
          const z = w0*az + w1*bz + w2*czp;
          const zIdx = py * W + px;
          if (z <= zbuf[zIdx]) continue;
          const pIdx = zIdx * 4;
          if (!isAlpha) {
            zbuf[zIdx] = z;
            imgData[pIdx] = r; imgData[pIdx+1] = g; imgData[pIdx+2] = b; imgData[pIdx+3] = 255;
          } else {
            const inv = 1 - alpha;
            imgData[pIdx] = Math.round(r * alpha + imgData[pIdx] * inv);
            imgData[pIdx+1] = Math.round(g * alpha + imgData[pIdx+1] * inv);
            imgData[pIdx+2] = Math.round(b * alpha + imgData[pIdx+2] * inv);
            imgData[pIdx+3] = 255;
          }
        }
      }
    }
  };

  for (const p of decodedParts) if (p.opacity >= 0.96) renderPart(p, false);
  for (const p of decodedParts) if (p.opacity < 0.96) renderPart(p, true);
  ctx.putImageData(image, 0, 0);

  if (DATA.overlaps && DATA.overlaps.length > 0) {
    ctx.strokeStyle = "rgba(239, 68, 68, 0.92)";
    ctx.lineWidth = 1.6;
    for (const ov of DATA.overlaps) {
      const [x0,y0,z0] = ov.min, [x1,y1,z1] = ov.max;
      const corners = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]].map(
        (c) => projectPt(c[0], c[1], c[2], cyaw, syaw, cp, sp, scale, hw, hh)
      );
      for (const [i,j] of [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]]) {
        ctx.beginPath(); ctx.moveTo(corners[i][0], corners[i][1]); ctx.lineTo(corners[j][0], corners[j][1]); ctx.stroke();
      }
    }
  }
}
</script>
</body>
</html>`;
}
