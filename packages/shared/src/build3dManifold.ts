import Module, {
  type CrossSection,
  type Manifold,
  type ManifoldToplevel,
  type SimplePolygon,
  type Vec2,
} from "manifold-3d";
import {
  attachPlacedParts,
  expandPatternInstances,
  findIgnoredBuild3DFields,
  inferPartFabrication,
  parseBuild3DDisplay,
  parseBuild3DGuide,
  parseBuild3DMotion,
  parseBuild3DStress,
  resolveSpecWorldTransforms,
  VALID_LABEL_FACES,
  VALID_MATERIALS,
  VALID_PART_FABRICATIONS,
  validateBuild3DSpec,
  type Aabb3,
  type Build3DCutout,
  type Build3DFabrication,
  type Build3DLabelFace,
  type Build3DMaterialKind,
  type Build3DMotion,
  type Build3DOverlapBox,
  type Build3DPart,
  type Build3DPartFabrication,
  type Build3DSpec,
  type Build3DValidationReport,
} from "./build3d.ts";
import { arcsInOutline } from "./build3dBrep.ts";
import { runCadScript, type CadHandleClass } from "./build3dSandbox.ts";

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
  /** What the script says that nothing reads, for the agent that wrote it. */
  readonly ignored?: ReadonlyArray<string> | undefined;
}

const MAX_CAD_OPS = 3600;
const MAX_PART_TRIANGLES = 500_000;
const MAX_ROUND_SEGMENTS = 512;
const MAX_COPIES = 360;
const DEG_TO_RAD = Math.PI / 180;

let manifoldPromise: Promise<ManifoldToplevel> | null = null;

/**
 * Lazily initializes the Manifold-3D C++ WASM kernel once per runtime.
 * In browser builds, pass `wasmUrl` (from `import wasmUrl from "manifold-3d/manifold.wasm?url"`).
 */
export function initManifoldKernel(options?: {
  readonly wasmUrl?: string | undefined;
}): Promise<ManifoldToplevel> {
  if (!manifoldPromise) {
    const config = options?.wasmUrl ? { locateFile: () => options.wasmUrl! } : undefined;
    manifoldPromise = Module(config).then(
      (wasm) => {
        wasm.setup();
        return wasm;
      },
      (error: unknown) => {
        manifoldPromise = null;
        throw error;
      },
    );
  }
  return manifoldPromise;
}

class ManifoldScope {
  readonly wasm: ManifoldToplevel;
  private readonly manifolds = new Set<Manifold>();
  private readonly sections = new Set<CrossSection>();
  /** What the script asked for that the kernel left out. */
  readonly ignored = new Set<string>();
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

function assertTriangleBudget(triangles: number): void {
  if (triangles <= MAX_PART_TRIANGLES) return;
  throw new Error(
    `A part has ${triangles.toLocaleString("en-US")} triangles; the limit is ${MAX_PART_TRIANGLES.toLocaleString("en-US")}. Use fewer segments or less smoothing.`,
  );
}

/**
 * Extracts a compact indexed triangle mesh from a C++ Manifold solid.
 */
function extractManifoldMesh(solid: Manifold): CompiledManifoldMesh {
  assertTriangleBudget(solid.numTri());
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

/** A part's solid as exactly as its engine knows it, for files that other programs measure. */
export type ExactSolid =
  | {
      readonly kind: "mesh";
      readonly positions: Float64Array;
      readonly indices: Uint32Array;
    }
  /** Belongs to the engine behind `cad.brep`. */
  | { readonly kind: "brep"; readonly solid: unknown };

/** Called for every part, also when its mesh is reused. The part's own origin is at `origin`. */
export type OnExactPart = (partId: string, solid: ExactSolid, origin: Vec3) => void;

function readExactMesh(solid: Manifold): ExactSolid {
  const { vertProperties, numProp, numVert, triVerts } = solid.getMesh64();
  const positions = new Float64Array(numVert * 3);
  for (let vertex = 0; vertex < numVert; vertex += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      positions[vertex * 3 + axis] = vertProperties[vertex * numProp + axis]!;
    }
  }
  return { kind: "mesh", positions, indices: new Uint32Array(triVerts) };
}

/** A mesh around its own middle, where single precision keeps the most detail, and that middle. */
interface CentredMesh {
  readonly mesh: CompiledManifoldMesh;
  readonly middle: Vec3;
}

function moveMesh(mesh: CompiledManifoldMesh, [x, y, z]: Vec3): CompiledManifoldMesh {
  if (x === 0 && y === 0 && z === 0) return mesh;
  const positions = new Float32Array(mesh.positions.length);
  for (let at = 0; at < positions.length; at += 3) {
    positions[at] = mesh.positions[at]! + x;
    positions[at + 1] = mesh.positions[at + 1]! + y;
    positions[at + 2] = mesh.positions[at + 2]! + z;
  }
  const { min, max } = mesh.localBounds;
  return {
    ...mesh,
    positions,
    localBounds: {
      min: [min[0] + x, min[1] + y, min[2] + z],
      max: [max[0] + x, max[1] + y, max[2] + z],
    },
  };
}

const middleOfBounds = ({ min, max }: Aabb3): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

function extractCentredMesh(solid: Manifold): CentredMesh {
  const box = solid.boundingBox();
  const middle = middleOfBounds({
    min: [box.min[0], box.min[1], box.min[2]],
    max: [box.max[0], box.max[1], box.max[2]],
  });
  if (!middle.every(Number.isFinite))
    return { mesh: extractManifoldMesh(solid), middle: [0, 0, 0] };
  const centred = solid.translate([-middle[0], -middle[1], -middle[2]]);
  try {
    return { mesh: extractManifoldMesh(centred), middle };
  } finally {
    centred.delete();
  }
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

/** Fills an outline an agent drew. Manifold takes one listed clockwise for a hole and leaves it empty. */
function outlineCS(
  scope: ManifoldScope,
  outline: ReadonlyArray<readonly [number, number]>,
): CrossSection {
  const doubledArea = outline.reduce((sum, [x, y], index) => {
    const [nextX, nextY] = outline[(index + 1) % outline.length]!;
    return sum + x * nextY - nextX * y;
  }, 0);
  const contour: SimplePolygon = outline.map(([x, y]) => [x, y]);
  if (doubledArea < 0) contour.reverse();
  return scope.trackCS(new scope.wasm.CrossSection([contour]));
}

function makeRoundedRectCS(
  scope: ManifoldScope,
  w: number,
  h: number,
  cornerRadius: number,
  segments = 36,
): CrossSection {
  const { CrossSection: CS } = scope.wasm;
  const r = Math.min(Math.max(0, cornerRadius), w / 2, h / 2);
  if (r <= 0.05) {
    return scope.trackCS(CS.square([w, h], true));
  }
  const corner = scope.trackCS(CS.circle(r, segments));
  const [x, y] = [w / 2 - r, h / 2 - r];
  return scope.trackCS(
    CS.hull(
      [
        [x, y],
        [-x, y],
        [-x, -y],
        [x, -y],
      ].map(([cx, cy]) => scope.trackCS(corner.translate([cx!, cy!]))),
    ),
  );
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
  const { Manifold: M } = scope.wasm;
  const safeBevel = Math.min(Math.max(0, bevel), Math.min(w, h, d) * 0.36);

  let body: Manifold;
  if (safeBevel <= 0.05) {
    const cs = makeRoundedRectCS(scope, w, h, cornerRadius, 40);
    body = scope.trackM(cs.extrude(d, 0, 0, 1, true));
  } else {
    // True watertight smooth 3-step beveled perimeter via convex hull of inset caps + mid band.
    const midDepth = Math.max(0.1, d - safeBevel * 2);
    // A rounded corner tighter than the bevel would leave a crease where the two meet.
    const roundest = Math.min(cornerRadius, w / 2, h / 2);
    const corner = roundest <= 0.05 ? 0 : roundest < safeBevel + 0.06 ? safeBevel : roundest;
    const outerCS = makeRoundedRectCS(scope, w, h, corner, 40);
    const mid = scope.trackM(outerCS.extrude(midDepth, 0, 0, 1, true));
    const capW = Math.max(0.4, w - safeBevel * 2);
    const capH = Math.max(0.4, h - safeBevel * 2);
    const capR = Math.max(0, corner - safeBevel);
    const capCS = makeRoundedRectCS(scope, capW, capH, capR, 40);
    const capThin = scope.trackM(capCS.extrude(d, 0, 0, 1, true));
    // A shoulder ring halfway around the quarter circle makes the bevel rounded, not chamfered.
    const shOffset = safeBevel * (1 - Math.SQRT1_2);
    const shDepth = Math.max(0.1, d - shOffset * 2);
    const shCS = makeRoundedRectCS(
      scope,
      Math.max(0.4, w - shOffset * 2),
      Math.max(0.4, h - shOffset * 2),
      Math.max(0, corner - shOffset),
      40,
    );
    const shoulder = scope.trackM(shCS.extrude(shDepth, 0, 0, 1, true));
    body = scope.trackM(M.hull([mid, shoulder, capThin]));
  }

  if (holes && holes.length > 0) {
    const holeSolids: Manifold[] = [];
    for (const holePts of holes) {
      if (holePts.length < 3) continue;
      const hcs = outlineCS(scope, holePts);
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
  return scope.trackM(shifted.revolve(Math.min(MAX_ROUND_SEGMENTS, segments)));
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
  const cs = outlineCS(
    scope,
    poly.map(([r, y]) => [r, y - cy]),
  );
  const revolvedZ = scope.trackM(cs.revolve(Math.min(MAX_ROUND_SEGMENTS, segments), degrees));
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

  let cs = outlineCS(
    scope,
    points.map(([x, y]) => [x - cx, y - cy]),
  );

  if (options?.holes) {
    for (const hole of options.holes) {
      if (hole.length < 3) continue;
      const hcs = outlineCS(
        scope,
        hole.map(([x, y]) => [x - cx, y - cy]),
      );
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

const EDGE_STEPS = 3;

/** Takes back the rounding of corners so slight that it only adds one narrow side to each. */
function restoreSlightCorners(contour: SimplePolygon, cornerRadius: number): SimplePolygon {
  const at = (index: number) => contour[(index + contour.length) % contour.length]!;
  const isRounding = (index: number) => {
    const [a, b, c, d] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const [arriving, along, leaving] = [
      [a, b],
      [b, c],
      [c, d],
    ].map(([from, to]) => Math.atan2(to![1] - from![1], to![0] - from![0]));
    const width = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const turn = Math.asin(Math.min(1, width / cornerRadius / 2));
    return [along! - arriving!, leaving! - along!].every(
      (each) => Math.abs(Math.atan2(Math.sin(each - turn), Math.cos(each - turn))) < 1e-4,
    );
  };
  const restored: SimplePolygon = [];
  for (let index = 0; index < contour.length; index += 1) {
    const [[x, y], [nextX, nextY]] = [at(index), at(index + 1)];
    if (isRounding(index)) {
      const [dx, dy] = [nextX - x, nextY - y];
      const width = Math.hypot(dx, dy);
      const out = Math.tan(Math.asin(Math.min(1, width / cornerRadius / 2))) / 2;
      restored.push([(x + nextX) / 2 + dy * out, (y + nextY) / 2 - dx * out]);
    } else if (!isRounding(index - 1)) {
      restored.push([x, y]);
    }
  }
  return restored;
}

/**
 * Extrudes an outline around z = 0 with rounded front and back edges. Every layer is the outline
 * moved inwards, so notches and holes keep their shape, which a hull of the layers would fill.
 */
function makeSoftExtrusion(
  scope: ManifoldScope,
  section: CrossSection,
  depth: number,
  edge: number,
): Manifold {
  const area = section.area();
  for (let radius = Math.min(edge, depth * 0.45); radius > 0.05; radius *= 0.6) {
    // Moved inwards, a corner tighter than the edge would fold over, so round it first.
    const shrunk = scope.trackCS(section.offset(-radius * 1.1, "Round", 2, 24));
    const outline = scope.trackCS(shrunk.offset(radius * 1.1, "Round", 2, 24));
    // A bar too thin for this edge would vanish with its corners.
    if (outline.area() < area * 0.97 || outline.numContour() !== section.numContour()) continue;

    const contours = outline
      .toPolygons()
      .map((contour) => restoreSlightCorners(contour, radius * 1.1));
    const inwards = new Map<string, readonly [number, number]>();
    const keyOf = (x: number, y: number) => `${x.toFixed(4)} ${y.toFixed(4)}`;
    for (const contour of contours) {
      for (const [index, [x, y]] of contour.entries()) {
        const [beforeX, beforeY] = contour.at(index - 1)!;
        const [afterX, afterY] = contour[(index + 1) % contour.length]!;
        const before = Math.hypot(x - beforeX, y - beforeY) || 1;
        const after = Math.hypot(afterX - x, afterY - y) || 1;
        // The material is on the left of an outline, and on the left of a hole's too.
        const n0 = [-(y - beforeY) / before, (x - beforeX) / before] as const;
        const n1 = [-(afterY - y) / after, (afterX - x) / after] as const;
        const spread = Math.max(0.35, 1 + n0[0] * n1[0] + n0[1] * n1[1]);
        inwards.set(keyOf(x, y), [(n0[0] + n1[0]) / spread, (n0[1] + n1[1]) / spread]);
      }
      // Moved straight towards or away from its middle, an arc stays part of a circle.
      for (const { center, radius: arcRadius, bulge, sides } of arcsInOutline(contour)) {
        for (const side of sides) {
          for (const [x, y] of [contour[side]!, contour[(side + 1) % contour.length]!]) {
            const away = [x - center[0], y - center[1]] as const;
            inwards.set(keyOf(x, y), [
              (-bulge * away[0]) / arcRadius,
              (-bulge * away[1]) / arcRadius,
            ]);
          }
        }
      }
    }
    const softened = scope.trackCS(new scope.wasm.CrossSection(contours));
    const lastLayer = EDGE_STEPS * 2 + 1;
    const layers = scope.trackM(softened.extrude(lastLayer, lastLayer - 1));
    return scope.trackM(
      layers.warp((vertex) => {
        const layer = Math.round(vertex[2]);
        const fromFace = Math.min(layer, lastLayer - layer);
        const angle = (fromFace / EDGE_STEPS) * (Math.PI / 2);
        const [dx, dy] = inwards.get(keyOf(vertex[0], vertex[1])) ?? [0, 0];
        const inset = radius * (1 - Math.sin(angle));
        const height = depth / 2 - radius * (1 - Math.cos(angle));
        vertex[0] += dx * inset;
        vertex[1] += dy * inset;
        vertex[2] = layer === fromFace ? -height : height;
      }),
    );
  }
  return scope.trackM(section.extrude(depth, 0, 0, 1, true));
}

type Axis = "x" | "y" | "z";
type Range = readonly [number, number];
type Vec3 = readonly [number, number, number];

const middleOf = ([from, to]: Range) => (from + to) / 2;
const lengthOf = ([from, to]: Range) => Math.max(0.05, Math.abs(to - from));

/** The kernel takes any value as a number and only fails later, far from the line that gave it. */
function expectNumbers(value: unknown, count: number, message: string): void {
  if (!Array.isArray(value) || value.length !== count || !value.every(Number.isFinite)) {
    throw new TypeError(message);
  }
}

/** Lays a solid made along z out along another axis, with its outline facing that way. */
function layAlong(scope: ManifoldScope, solid: Manifold, axis: Axis): Manifold {
  if (axis === "z") return solid;
  // Column by column: where the solid's own x, y and z go.
  return scope.trackM(
    solid.transform(
      axis === "y"
        ? [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]
        : [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1],
    ),
  );
}

function makeBlock(
  scope: ManifoldScope,
  x: Range,
  y: Range,
  z: Range,
  { corner = 0, bevel = 0, axis = "z" }: { corner?: number; bevel?: number; axis?: Axis } = {},
): Manifold {
  for (const range of [x, y, z]) {
    expectNumbers(range, 2, "cad.block needs [x0, x1], [y0, y1], [z0, z1].");
  }
  const [w, h, d] = [lengthOf(x), lengthOf(y), lengthOf(z)];
  const solid =
    corner <= 0.05
      ? makeRoundedBoxManifold(scope, w, h, d, bevel)
      : axis === "y"
        ? layAlong(scope, makeRoundedPlateManifold(scope, w, d, h, corner, bevel), "y")
        : axis === "x"
          ? layAlong(scope, makeRoundedPlateManifold(scope, d, h, w, corner, bevel), "x")
          : makeRoundedPlateManifold(scope, w, h, d, corner, bevel);
  return scope.trackM(solid.translate([middleOf(x), middleOf(y), middleOf(z)]));
}

function makeRod(
  scope: ManifoldScope,
  radius: number,
  from: Vec3,
  to: Vec3,
  options: { endRadius?: number; bore?: number; bevel?: number; segments?: number } = {},
): Manifold {
  const { CrossSection: CS } = scope.wasm;
  for (const point of [from, to]) {
    expectNumbers(point, 3, "cad.rod needs a radius and two points: r, [x, y, z], [x, y, z].");
  }
  const along = [to[0] - from[0], to[1] - from[1], to[2] - from[2]] as const;
  const length = Math.hypot(...along);
  if (!(length > 0.01)) throw new Error("cad.rod needs two points that are apart.");
  const start = Math.max(0.05, radius);
  const end = Math.max(0, options.endRadius ?? start);
  const edge = Math.min(Math.max(0, options.bevel ?? 0), length * 0.45, Math.min(start, end) * 0.9);
  const profile: SimplePolygon = [[0, 0]];
  for (const [r, z, side] of [
    [start, 0, 1],
    [end, length, -1],
  ] as const) {
    const corner = Array.from({ length: edge > 0.03 ? 5 : 1 }, (_, step): Vec2 => {
      const angle = (step / 4) * (Math.PI / 2);
      const inset = edge > 0.03 ? edge : 0;
      return [r - inset * (1 - Math.sin(angle)), z + side * inset * (1 - Math.cos(angle))];
    });
    profile.push(...(side > 0 ? corner : corner.reverse()));
  }
  profile.push([0, length]);
  const segments = Math.round(options.segments ?? Math.min(96, Math.max(32, start * 2.4)));
  let solid = scope.trackM(scope.trackCS(new CS([profile])).revolve(Math.max(3, segments)));
  if (options.bore) {
    const bore = scope.trackM(
      scope.wasm.Manifold.cylinder(length + 2, options.bore, options.bore, Math.max(24, segments)),
    );
    solid = scope.trackM(solid.subtract(scope.trackM(bore.translate([0, 0, -1]))));
  }
  const tilt = Math.acos(along[2] / length) / DEG_TO_RAD;
  const turn = Math.atan2(along[1], along[0]) / DEG_TO_RAD;
  return scope.trackM(solid.rotate([0, tilt, turn]).translate([from[0], from[1], from[2]]));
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
  options?: {
    readonly wasmUrl?: string | undefined;
    readonly onPart?: OnExactPart | undefined;
  },
): Promise<CompiledBuild3DResult> {
  let scope: ManifoldScope | undefined;
  try {
    scope = new ManifoldScope(await initManifoldKernel(options));
    const parts: CompiledBuild3DPart[] = [];
    for (const part of spec.parts) {
      const solid = buildDeclarativePartManifold(scope, part);
      const mesh = extractManifoldMesh(solid);
      options?.onPart?.(part.id, readExactMesh(solid), [0, 0, 0]);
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
    scope?.dispose();
  }
}

/** Scripts write both `(x, y, z)` and `([x, y, z])`. */
function readVec3(x: number | Vec3, y: number, z: number): [number, number, number] {
  const vector = typeof x === "number" ? [x, y, z] : x;
  expectNumbers(vector, 3, "This needs three numbers: x, y, z.");
  return [vector[0]!, vector[1]!, vector[2]!];
}

class CadSolid {
  private readonly scope: ManifoldScope;
  readonly raw: Manifold;

  constructor(scope: ManifoldScope, raw: Manifold) {
    this.scope = scope;
    this.raw = raw;
  }

  move(x: number | Vec3, y = 0, z = 0): CadSolid {
    return new CadSolid(this.scope, this.scope.trackM(this.raw.translate(readVec3(x, y, z))));
  }

  translate(x: number | Vec3, y = 0, z = 0): CadSolid {
    return this.move(x, y, z);
  }

  rotate(x: number | Vec3, y = 0, z = 0): CadSolid {
    return new CadSolid(
      this.scope,
      applyPosRotManifold(this.scope, this.raw, [0, 0, 0], readVec3(x, y, z)),
    );
  }

  scale(x: number | Vec3, y?: number, z?: number): CadSolid {
    const factors = typeof x === "number" ? readVec3(x, y ?? x, z ?? x) : readVec3(x, 1, 1);
    return new CadSolid(this.scope, this.scope.trackM(this.raw.scale(factors)));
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
    const splits = Math.max(1, Math.min(4, Math.round(subdivisions)));
    assertTriangleBudget(this.raw.numTri() * splits * splits);
    const withNormals = this.scope.trackM(this.raw.calculateNormals(minSharpAngle));
    const smoothed = this.scope.trackM(withNormals.smoothByNormals());
    return new CadSolid(this.scope, this.scope.trackM(smoothed.refine(splits)));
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
  const { Manifold: M } = scope.wasm;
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
      cs = outlineCS(scope, s.pts);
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

/** Honeycomb holes that fill a rectangle from its middle, the same on every side. */
function makeHexGrilleManifold(
  scope: ManifoldScope,
  w: number,
  h: number,
  depth: number,
  cellRadius = 2.6,
  wallMm = 1.2,
): Manifold {
  const r = Math.max(0.8, cellRadius);
  const wall = Math.max(0.5, wallMm);
  const pitch = r * Math.sqrt(3) + wall;
  const countIn = (room: number, step: number) => Math.max(1, Math.floor(room / step + 1.001));
  const rows = countIn(h - r * Math.sqrt(3), pitch);
  // Every other column sits half a cell lower, so that they reach into each other.
  const columnStep = rows > 1 ? (pitch * Math.sqrt(3)) / 2 : r * 2 + wall;
  const fitting = countIn(w - r * 2, columnStep);
  const columns = rows > 1 && fitting % 2 === 0 ? fitting - 1 : fitting;
  if (columns * rows > MAX_COPIES) {
    scope.ignored.add(`cad.hexGrille makes ${MAX_COPIES} holes at most, so they were made larger.`);
    const larger = Math.sqrt((columns * rows) / MAX_COPIES) * 1.03;
    return makeHexGrilleManifold(scope, w, h, depth, r * larger, wall * larger);
  }
  const cells: SimplePolygon[] = [];
  for (let column = 0; column < columns; column += 1) {
    const x = (column - (columns - 1) / 2) * columnStep;
    const inColumn = column % 2 === 0 ? rows : Math.max(1, rows - 1);
    for (let row = 0; row < inColumn; row += 1) {
      const y = (row - (inColumn - 1) / 2) * pitch;
      cells.push(
        Array.from({ length: 6 }, (_, corner) => {
          const angle = (corner / 3) * Math.PI;
          return [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
        }),
      );
    }
  }
  const outline = scope.trackCS(new scope.wasm.CrossSection(cells));
  return scope.trackM(outline.extrude(Math.max(0.5, depth), 0, 0, 1, true));
}

type Outline = ReadonlyArray<readonly [number, number]>;

// Geometric single-stroke vector glyphs on a normalized [0..1] x [0..1] grid for crisp 3D CAD typography
const VECTOR_GLYPHS: Readonly<Record<string, ReadonlyArray<Outline>>> = {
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
  "%": [
    [
      [0.16, 0],
      [0.84, 1],
    ],
    [
      [0.18, 0.78],
      [0.2, 0.8],
    ],
    [
      [0.8, 0.2],
      [0.82, 0.22],
    ],
  ],
  "°": [
    [
      [0.3, 0.98],
      [0.56, 0.98],
      [0.62, 0.84],
      [0.56, 0.7],
      [0.3, 0.7],
      [0.24, 0.84],
      [0.3, 0.98],
    ],
  ],
  "&": [
    [
      [0.96, 0],
      [0.2, 0.72],
      [0.2, 0.88],
      [0.38, 1],
      [0.58, 0.88],
      [0.58, 0.74],
      [0.04, 0.34],
      [0.04, 0.14],
      [0.26, 0],
      [0.56, 0],
      [0.92, 0.4],
    ],
  ],
  "'": [
    [
      [0.5, 1],
      [0.5, 0.76],
    ],
  ],
  '"': [
    [
      [0.32, 1],
      [0.32, 0.76],
    ],
    [
      [0.68, 1],
      [0.68, 0.76],
    ],
  ],
  ",": [
    [
      [0.52, 0.06],
      [0.4, -0.14],
    ],
  ],
  "!": [
    [
      [0.5, 1],
      [0.5, 0.34],
    ],
    [
      [0.49, 0.04],
      [0.51, 0.04],
    ],
  ],
  "?": [
    [
      [0.06, 0.8],
      [0.28, 1],
      [0.7, 1],
      [0.92, 0.8],
      [0.92, 0.66],
      [0.5, 0.44],
      [0.5, 0.32],
    ],
    [
      [0.49, 0.04],
      [0.51, 0.04],
    ],
  ],
  "(": [
    [
      [0.68, 1.04],
      [0.4, 0.78],
      [0.4, 0.22],
      [0.68, -0.04],
    ],
  ],
  ")": [
    [
      [0.32, 1.04],
      [0.6, 0.78],
      [0.6, 0.22],
      [0.32, -0.04],
    ],
  ],
  "=": [
    [
      [0.14, 0.66],
      [0.86, 0.66],
    ],
    [
      [0.14, 0.34],
      [0.86, 0.34],
    ],
  ],
  "<": [
    [
      [0.86, 0.86],
      [0.14, 0.5],
      [0.86, 0.14],
    ],
  ],
  ">": [
    [
      [0.14, 0.86],
      [0.86, 0.5],
      [0.14, 0.14],
    ],
  ],
  "#": [
    [
      [0.34, 0.06],
      [0.42, 0.94],
    ],
    [
      [0.62, 0.06],
      [0.7, 0.94],
    ],
    [
      [0.08, 0.68],
      [0.96, 0.68],
    ],
    [
      [0.04, 0.32],
      [0.92, 0.32],
    ],
  ],
  "*": [
    [
      [0.5, 0.94],
      [0.5, 0.46],
    ],
    [
      [0.26, 0.82],
      [0.74, 0.58],
    ],
    [
      [0.74, 0.82],
      [0.26, 0.58],
    ],
  ],
  "×": [
    [
      [0.16, 0.24],
      [0.84, 0.7],
    ],
    [
      [0.16, 0.7],
      [0.84, 0.24],
    ],
  ],
  "✓": [
    [
      [0, 0.45],
      [0.34, 0.1],
      [1, 0.9],
    ],
  ],
  "·": [
    [
      [0.49, 0.5],
      [0.51, 0.5],
    ],
  ],
  "⏻": [
    [
      [0.5, 1],
      [0.5, 0.52],
    ],
    Array.from({ length: 25 }, (_, index) => {
      const angle = ((130 + index * (280 / 24)) * Math.PI) / 180;
      return [0.5 + Math.cos(angle) * 0.62, 0.42 + Math.sin(angle) * 0.4] as const;
    }),
  ],
};

const roundGlyph = (radius: number): Outline =>
  Array.from({ length: 32 }, (_, index) => {
    const angle = (index / 32) * Math.PI * 2;
    return [0.5 + (Math.cos(angle) * radius) / 0.64, 0.5 + Math.sin(angle) * radius] as const;
  });

/** Symbols for buttons, as filled outlines drawn anticlockwise. */
const FILLED_GLYPHS: Readonly<Record<string, ReadonlyArray<Outline>>> = {
  "▶": [
    [
      [0.08, 0.06],
      [0.98, 0.5],
      [0.08, 0.94],
    ],
  ],
  "◀": [
    [
      [0.92, 0.94],
      [0.02, 0.5],
      [0.92, 0.06],
    ],
  ],
  "▲": [
    [
      [-0.06, 0.14],
      [1.06, 0.14],
      [0.5, 0.92],
    ],
  ],
  "▼": [
    [
      [0.5, 0.08],
      [1.06, 0.86],
      [-0.06, 0.86],
    ],
  ],
  "■": [
    [
      [-0.06, 0.14],
      [1.06, 0.14],
      [1.06, 0.86],
      [-0.06, 0.86],
    ],
  ],
  "●": [roundGlyph(0.384)],
  "•": [roundGlyph(0.2)],
  "⏸": [
    [
      [0, 0.12],
      [0.36, 0.12],
      [0.36, 0.88],
      [0, 0.88],
    ],
    [
      [0.64, 0.12],
      [1, 0.12],
      [1, 0.88],
      [0.64, 0.88],
    ],
  ],
  "⏏": [
    [
      [-0.06, 0.1],
      [1.06, 0.1],
      [1.06, 0.26],
      [-0.06, 0.26],
    ],
    [
      [-0.06, 0.4],
      [1.06, 0.4],
      [0.5, 0.94],
    ],
  ],
};

/** Other ways to type what is drawn. */
const SAME_GLYPHS: Readonly<Record<string, string>> = {
  "–": "-",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- a letter that scripts may hold, not copy
  "—": "-",
  "−": "-",
  "’": "'",
  "“": '"',
  "”": '"',
  "✔": "✓",
  "✕": "×",
  "✗": "×",
  "►": "▶",
  "⏵": "▶",
  "◄": "◀",
  "⏴": "◀",
  "⏩": "▶▶",
  "⏪": "◀◀",
  "⏹": "■",
  "⏺": "●",
};
const MAX_TEXT_LETTERS = 48;

/** The left and right edges of a letter, so that a dot takes less room in a word than an M. */
function glyphSpan(letter: string): readonly [number, number] {
  const xs = [...(VECTOR_GLYPHS[letter] ?? []), ...(FILLED_GLYPHS[letter] ?? [])]
    .flat()
    .map(([x]) => x);
  return xs.length > 0 ? [Math.min(...xs), Math.max(...xs)] : [0, 0.5];
}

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
  const plain = text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  const typed = [...plain].flatMap((letter) => [...(SAME_GLYPHS[letter] ?? letter)]);
  const letters = typed.slice(0, MAX_TEXT_LETTERS);
  if (typed.length > letters.length) {
    scope.ignored.add(`cad.text3d draws ${MAX_TEXT_LETTERS} letters at most; "${text}" was cut.`);
  }
  const h = Math.max(2, opts?.heightMm ?? 6);
  const wChar = h * 0.64;
  const depth = Math.max(0.3, opts?.depthMm ?? 1.0);
  // Crisp industrial DIN-style bold stroke weight so 3D lettering reads clearly embossed or inlaid
  const stroke = Math.max(0.42, opts?.strokeMm ?? h * 0.185);
  const gap = opts?.letterSpacing ?? h * 0.25;
  const placed = letters
    .join("")
    .split("\n")
    .flatMap((line, row, lines) => {
      const y = ((lines.length - 1) / 2 - row) * h * 1.6 - h / 2;
      const glyphs = [...line].map((letter) => {
        const [left, right] = glyphSpan(letter);
        return { letter, left: left * wChar, advance: (right - left) * wChar + gap };
      });
      let edge = (gap - glyphs.reduce((sum, { advance }) => sum + advance, 0)) / 2;
      return glyphs.map(({ letter, left, advance }) => {
        const x = edge - left;
        edge += advance;
        return { letter, x, y };
      });
    });
  const r = stroke / 2;

  const dot = scope.trackCS(CS.circle(r, 14)).toPolygons()[0]!;
  const pieces: SimplePolygon[] = [];
  for (const { letter, x: ox, y: oy } of placed) {
    const filled = FILLED_GLYPHS[letter];
    for (const outline of filled ?? []) {
      pieces.push(outline.map(([x, y]) => [ox + x * wChar, oy + y * h]));
    }
    const strokes = VECTOR_GLYPHS[letter];
    if (!filled && !strokes && letter !== " ") {
      scope.ignored.add(`cad.text3d cannot draw "${letter}", so it was left out of "${text}".`);
    }
    for (const stroke of strokes ?? []) {
      const points = stroke.map(([x, y]) => [ox + x * wChar, oy + y * h] as const);
      for (const [index, [x0, y0]] of points.entries()) {
        pieces.push(dot.map(([x, y]) => [x0 + x, y0 + y]));
        const [x1, y1] = points[index + 1] ?? [x0, y0];
        const length = Math.hypot(x1 - x0, y1 - y0);
        if (length < 0.01) continue;
        const nx = (-(y1 - y0) / length) * r;
        const ny = ((x1 - x0) / length) * r;
        pieces.push([
          [x0 - nx, y0 - ny],
          [x1 - nx, y1 - ny],
          [x1 + nx, y1 + ny],
          [x0 + nx, y0 + ny],
        ]);
      }
    }
  }

  if (pieces.length === 0) {
    return scope.trackM(scope.wasm.Manifold.cube([h * 0.5, h, depth], true));
  }
  const merged = scope.trackCS(new CS(pieces));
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

  /** Scripts pass a function that draws the hole; the sandbox runs it and passes the sketch. */
  hole(inner: CadSketch): CadSketch {
    if (inner.pts.length >= 3) {
      this.holes.push([...inner.pts]);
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

  /** The area inside the outline, less its holes. */
  section(outline: ReadonlyArray<readonly [number, number]> = this.pts): CrossSection {
    let cs = outlineCS(this.scope, outline);
    if (Math.abs(this.offsetDelta) > 0.01) {
      cs = this.scope.trackCS(cs.offset(this.offsetDelta, "Round", 2, 12));
    }
    for (const hole of this.holes) {
      if (hole.length < 3) continue;
      const hcs = outlineCS(this.scope, hole);
      if (!hcs.isEmpty()) cs = this.scope.trackCS(cs.subtract(hcs));
    }
    return cs;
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
    const options = ["centerXy", "bevel", "twist", "scaleTop", "divisions"];
    noteUnknownOptions(this.scope, "sketch.extrude", opts, options);
    const pts =
      this.pts.length >= 3
        ? this.pts
        : ([
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ] as const);
    const xs = pts.map(([x]) => x);
    const ys = pts.map(([, y]) => y);
    const cx = opts?.centerXy === false ? 0 : (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = opts?.centerXy === false ? 0 : (Math.min(...ys) + Math.max(...ys)) / 2;
    const cs = this.scope.trackCS(this.section(pts).translate([-cx, -cy]));
    const d = Math.max(0.2, depth);
    const bevel = Math.min(Math.max(0, opts?.bevel ?? 0), d * 0.4);
    if (bevel > 0.08 && !opts?.twist && !opts?.scaleTop) {
      return new CadSolid(this.scope, makeSoftExtrusion(this.scope, cs, d, bevel));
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

const OPTION_NAMES = {
  param: ["min", "max", "step", "label", "unit"],
  block: ["corner", "bevel", "axis"],
  rod: ["endRadius", "bore", "bevel", "segments"],
  extrude: ["holes", "bevel", "axis", "twist", "scaleTop"],
  lathe: ["degrees", "segments"],
  cylinder: ["rTop", "bevel", "segments"],
  tube: ["bevel", "segments"],
  polygon: ["holes", "centerXy", "twist", "scaleTop", "divisions"],
  revolve: ["degrees", "segments"],
  loft: ["smooth", "steps"],
  splineSweep: ["mode", "cornerRadius", "stepsPerSpan", "segments"],
  gear: ["teeth", "module", "thickness", "boreRadius"],
  thread: ["radius", "pitch", "height", "depth", "segments"],
  bolt: ["radius", "length", "headRadius", "headHeight", "pitch", "socketDepth"],
  snapClip: ["width", "length", "thickness", "hookDepth"],
  text3d: ["heightMm", "depthMm", "strokeMm", "letterSpacing"],
} as const;

/** Reports options that a function does not have, and that it would silently leave out. */
function noteUnknownOptions(
  scope: ManifoldScope,
  name: string,
  options: unknown,
  known: ReadonlyArray<string>,
): void {
  if (!options || Object.getPrototypeOf(options) !== Object.prototype) return;
  for (const key of Object.keys(options)) {
    if (known.includes(key)) continue;
    scope.ignored.add(
      `${name} has no option "${key}", so it was ignored. It has: ${known.join(", ")}.`,
    );
  }
}

function createCadApi(
  scope: ManifoldScope,
  paramCollector: Map<string, CadParamDefinition>,
  paramOverrides?: Readonly<Record<string, number>>,
  brepApi?: Readonly<Record<string, unknown>>,
) {
  const { Manifold: M } = scope.wasm;
  const wrap = (m: Manifold) => new CadSolid(scope, m);
  const lib = createHardwareLibrary(scope);
  type Outline = CadSketch | ReadonlyArray<readonly [number, number]>;
  const sectionOf = (outline: Outline) =>
    outline instanceof CadSketch ? outline.section() : outlineCS(scope, outline);

  const api = {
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

    block: (x: Range, y: Range, z: Range, opts?: Parameters<typeof makeBlock>[4]) =>
      wrap(makeBlock(scope, x, y, z, opts)),

    rod: (radius: number, from: Vec3, to: Vec3, opts?: Parameters<typeof makeRod>[4]) =>
      wrap(makeRod(scope, radius, from, to, opts)),

    extrude: (
      outline: Outline,
      range: Range,
      opts: {
        readonly holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
        readonly bevel?: number;
        readonly axis?: Axis;
        readonly twist?: number;
        readonly scaleTop?: number;
      } = {},
    ) => {
      expectNumbers(
        range,
        2,
        "cad.extrude needs an outline and where it starts and ends: [z0, z1].",
      );
      let section = sectionOf(outline);
      for (const hole of opts.holes ?? []) {
        section = scope.trackCS(section.subtract(outlineCS(scope, hole)));
      }
      const depth = lengthOf(range);
      const isPlain = !opts.twist && opts.scaleTop === undefined;
      const solid = isPlain
        ? makeSoftExtrusion(scope, section, depth, opts.bevel ?? 0)
        : scope.trackM(
            section.extrude(
              depth,
              Math.ceil(Math.abs(opts.twist ?? 0) / 6),
              opts.twist ?? 0,
              opts.scaleTop ?? 1,
              true,
            ),
          );
      const placed = scope.trackM(solid.translate([0, 0, middleOf(range)]));
      return wrap(layAlong(scope, placed, opts.axis ?? "z"));
    },

    lathe: (
      outline: Outline,
      opts: { readonly degrees?: number; readonly segments?: number } = {},
    ) => {
      const segments = Math.min(MAX_ROUND_SEGMENTS, Math.max(3, opts.segments ?? 72));
      const solid = scope.trackM(sectionOf(outline).revolve(segments, opts.degrees ?? 360));
      return wrap(scope.trackM(solid.rotate([-90, 0, 0])));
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
      wrap(scope.trackM(M.sphere(Math.max(0.1, radius), Math.min(MAX_ROUND_SEGMENTS, segments)))),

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
      const n = Math.max(1, Math.min(MAX_COPIES, Math.round(count)));
      const start = centered ? -(n - 1) / 2 : 0;
      const copies: Manifold[] = [];
      for (let i = 0; i < n; i += 1) {
        const k = start + i;
        copies.push(scope.trackM(solid.raw.translate([step[0] * k, step[1] * k, step[2] * k])));
      }
      return wrap(copies.length === 1 ? copies[0]! : scope.trackM(M.union(copies)));
    },

    polarArray: (solid: CadSolid, count: number, radius: number, axis: "x" | "y" | "z" = "y") => {
      const n = Math.max(1, Math.min(MAX_COPIES, Math.round(count)));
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

  const checked = Object.entries(OPTION_NAMES).map(([name, known]) => {
    const run = api[name as keyof typeof OPTION_NAMES] as (...args: unknown[]) => unknown;
    return [
      name,
      (...args: unknown[]) => {
        noteUnknownOptions(scope, `cad.${name}`, args.at(-1), known);
        return run(...args);
      },
    ] as const;
  });
  return { ...api, ...Object.fromEntries(checked) };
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

function relativeTo(
  point: readonly [number, number, number],
  origin: readonly [number, number, number],
): readonly [number, number, number] {
  return [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
}

/** A motion of a part from cad.part, where a slider stays put and a wheel may name its axle. */
function readPlacedMotion(raw: unknown): { readonly motion: unknown; readonly axle?: Vec3 } {
  const motion = (raw ?? {}) as { readonly type?: unknown; readonly pivot?: unknown };
  const pivot = motion.type === "spin" && Array.isArray(motion.pivot) ? motion.pivot : undefined;
  return {
    motion: raw && { springBack: motion.type !== "slide", ...motion },
    ...(pivot && { axle: toVec3(pivot, [0, 0, 0]) }),
  };
}

/** Rewrites the points a motion gives in its part's own coordinates for a new part origin. */
function moveMotionOrigin(
  motion: Build3DMotion | undefined,
  origin: readonly [number, number, number],
  isAttached: boolean,
): Build3DMotion | undefined {
  if (!motion) return undefined;
  const calloutPoint = motion.calloutPoint && relativeTo(motion.calloutPoint, origin);
  return motion.type === "hinge" && (isAttached || motion.pivotSpace === "local")
    ? { ...motion, calloutPoint, pivot: relativeTo(motion.pivot, origin) }
    : { ...motion, calloutPoint };
}

/** The meshes of the last script that ran, by shape: a slider or an edit changes only a few. */
let meshesOfLastRun: ReadonlyMap<number, CentredMesh> = new Map();

/**
 * Runs a `t3-cad` script in the CAD sandbox against the Manifold-3D WASM kernel, returning compiled
 * watertight meshes and a normalized `Build3DSpec` for Editor, Try it, Build it, DFM checks, and
 * exporters. Later runs may return the same mesh objects, so do not change or transfer them.
 */
export async function executeCadScriptWithManifold(
  scriptSource: string,
  options?: {
    readonly wasmUrl?: string | undefined;
    readonly loadSandbox?: (() => Promise<WebAssembly.Module>) | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
    readonly brep?:
      | {
          readonly api: Readonly<Record<string, unknown>>;
          readonly handleClasses: ReadonlyArray<CadHandleClass>;
          readonly toMesh: (solid: unknown) => CompiledManifoldMesh | null;
          readonly ignored?: ReadonlySet<string>;
        }
      | undefined;
    readonly onPart?: OnExactPart | undefined;
  },
): Promise<CompiledBuild3DResult> {
  const paramCollector = new Map<string, CadParamDefinition>();
  let scope: ManifoldScope | undefined;
  let usedBrep = false;
  try {
    scope = new ManifoldScope(await initManifoldKernel(options));
    const cleaned = scriptSource
      .trim()
      .replace(/^```(?:t3-cad|cad|js|javascript)?\s*\n/i, "")
      .replace(/\n?```$/, "");
    const { output, isPlaced, shapeIdOf } = await runCadScript(cleaned, {
      api: createCadApi(scope, paramCollector, options?.paramOverrides, options?.brep?.api),
      handleClasses: [CadSolid, CadSketch, ...(options?.brep?.handleClasses ?? [])],
      loadEngine: options?.loadSandbox,
    });
    const obj = (output ?? {}) as Record<string, unknown>;
    if (!Array.isArray(obj.parts) || obj.parts.length === 0) {
      return {
        ok: false,
        error: "The script has no parts. Add each one with cad.part({ id, name, solid, ... }).",
        spec: null,
        parts: [],
      };
    }

    const meshes = new Map<number, CentredMesh>();
    const meshOf = (solid: object, build: () => CentredMesh | null) => {
      const shapeId = shapeIdOf(solid);
      if (shapeId === undefined) return build();
      const mesh = meshes.get(shapeId) ?? meshesOfLastRun.get(shapeId) ?? build();
      if (mesh) meshes.set(shapeId, mesh);
      return mesh;
    };
    const compiledParts: CompiledBuild3DPart[] = [];
    const drawnCentres = new Map<string, readonly [number, number, number]>();

    for (let i = 0; i < obj.parts.length; i += 1) {
      const raw = obj.parts[i] as RawCadScriptPart | null;
      if (!raw || typeof raw !== "object") continue;
      const partId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `part-${i + 1}`;
      const partName =
        typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : `Part ${i + 1}`;
      const { solid } = raw;
      const isManifold = solid instanceof CadSolid;
      const drawn =
        typeof solid === "object" && solid !== null
          ? meshOf(solid, () => {
              if (isManifold) return extractCentredMesh(solid.raw);
              const mesh = options?.brep?.toMesh(solid);
              if (!mesh) return null;
              const middle = middleOfBounds(mesh.localBounds);
              return { mesh: moveMesh(mesh, [-middle[0], -middle[1], -middle[2]]), middle };
            })
          : null;
      if (!drawn) {
        return {
          ok: false,
          error: `Part #${i + 1} ("${partName}") is missing a valid \`solid\` created via \`cad.*\` or \`cad.brep.*\`.`,
          spec: null,
          parts: [],
        };
      }
      const rawPos = raw.pos ?? raw.position;
      if (!isManifold) usedBrep = true;
      const { middle } = drawn;
      const { min, max } = drawn.mesh.localBounds;
      const size: Vec3 = [
        Math.max(0.2, max[0] - min[0]),
        Math.max(0.2, max[1] - min[1]),
        Math.max(0.2, max[2] - min[2]),
      ];
      const hasExplicitPos = raw.pos !== undefined || raw.position !== undefined;
      const { motion: rawMotion, axle } = isPlaced
        ? readPlacedMotion(raw.motion)
        : { motion: raw.motion };
      // Explode, Gizmo and Plate Packing need the mesh around its own centre, and a wheel turns
      // about its origin.
      const pivot = hasExplicitPos ? ([0, 0, 0] as const) : (axle ?? middle);
      options?.onPart?.(
        partId,
        isManifold ? readExactMesh(solid.raw) : { kind: "brep", solid },
        pivot,
      );
      const mesh = moveMesh(drawn.mesh, [
        middle[0] - pivot[0],
        middle[1] - pivot[1],
        middle[2] - pivot[2],
      ]);
      const pos = hasExplicitPos ? toVec3(rawPos, [0, 0, 0]) : pivot;
      if (!hasExplicitPos && !drawnCentres.has(partId)) drawnCentres.set(partId, pos);
      const rotRaw = raw.rot ?? raw.rotation;
      const rot = rotRaw !== undefined ? toVec3(rotRaw, [0, 0, 0]) : undefined;
      const parentId =
        typeof raw.parentId === "string" && raw.parentId.trim() ? raw.parentId.trim() : undefined;
      const motion = parseBuild3DMotion(
        rawMotion,
        !isPlaced && hasExplicitPos && parentId !== undefined ? [0, 0, 0] : pos,
      );
      const color =
        typeof raw.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(raw.color.trim())
          ? raw.color.trim()
          : "#7b8a97";

      const part: Build3DPart = {
        id: partId,
        name: partName,
        group: typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : undefined,
        parentId,
        fabrication:
          typeof raw.fabrication === "string" &&
          VALID_PART_FABRICATIONS.has(raw.fabrication as Build3DPartFabrication)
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
        motion:
          isPlaced || hasExplicitPos
            ? motion
            : moveMotionOrigin(motion, pos, parentId !== undefined),
        stress: parseBuild3DStress(raw.stress),
      };
      compiledParts.push({ part, mesh });
    }

    const attached = isPlaced
      ? attachPlacedParts(compiledParts.map(({ part }) => part))
      : compiledParts.map(({ part }) => {
          // Attached parts are placed from their parent's origin, which is now at its centre.
          const origin = part.parentId === undefined ? undefined : drawnCentres.get(part.parentId);
          return origin ? { ...part, position: relativeTo(part.position, origin) } : part;
        });
    const placedParts = compiledParts.map(({ mesh }, index) => ({ part: attached[index]!, mesh }));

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
      parts: placedParts.map(({ part }) => part),
      build: buildRaw,
    };

    meshesOfLastRun = meshes;
    return {
      ok: true,
      error: null,
      spec,
      parts: placedParts,
      paramDefs: paramCollector.size > 0 ? Array.from(paramCollector.values()) : undefined,
      usedBrep: usedBrep || undefined,
      ignored: [
        ...scope.ignored,
        ...(options?.brep?.ignored ?? []),
        ...findIgnoredBuild3DFields(output),
      ],
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "CAD script execution error.",
      spec: null,
      parts: [],
    };
  } finally {
    scope?.dispose();
  }
}

export interface CompiledBuild3DValidation {
  readonly report: Build3DValidationReport;
  readonly overlaps: ReadonlyArray<Build3DOverlapBox>;
  readonly totalPrintableVolumeCm3: number;
  readonly estimatedPlaGrams: number;
  readonly totalTriangles: number;
}

/** Overlap by less than this, or by less of the smaller part, is a press fit and not a collision. */
const MIN_COLLISION_MM3 = 18;
const MIN_COLLISION_SHARE = 0.08;

function sharedBoxVolume(a: Aabb3, b: Aabb3): number {
  return [0, 1, 2].reduce(
    (volume, axis) =>
      volume *
      Math.max(0, Math.min(a.max[axis]!, b.max[axis]!) - Math.max(a.min[axis]!, b.min[axis]!)),
    1,
  );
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
        const smallerVol = Math.max(1, Math.min(a.mesh.volumeMm3, b.mesh.volumeMm3));
        const collides = (volume: number) =>
          volume > MIN_COLLISION_MM3 && volume / smallerVol > MIN_COLLISION_SHARE;
        // Two parts share no more than their boxes do, and boxes are far cheaper to compare.
        if (!collides(sharedBoxVolume(worldA.worldAabb, worldB.worldAabb))) continue;

        const mA = getWorldManifold(a);
        const mB = getWorldManifold(b);
        if (!mA || !mB) continue;

        const inter = scope.trackM(mA.intersect(mB));
        if (inter.isEmpty()) continue;
        if (collides(inter.volume())) {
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
