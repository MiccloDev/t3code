import {
  resolveSpecWorldTransforms,
  type Aabb3,
  type Build3DCutout,
  type Build3DPart,
  type Build3DSpec,
} from "./build3d.ts";
import {
  executeCadScriptWithManifold,
  type CompiledBuild3DResult,
  type CompiledManifoldMesh,
} from "./build3dManifold.ts";

// Minimal structural interfaces keep OpenCASCADE/replicad out of Node-only TS lib graphs (avoiding ambient DOM lib leakage into apps/server).
interface OcctBoundingBox {
  readonly bounds: readonly [readonly [number, number, number], readonly [number, number, number]];
}

interface OcctEdgeFinder {
  inDirection(axis: "X" | "Y" | "Z"): OcctEdgeFinder;
}

interface OcctFaceFinder {
  inPlane(plane: "XY" | "XZ" | "YZ", offset: number): OcctFaceFinder;
}

interface OcctShape3D {
  readonly boundingBox: OcctBoundingBox;
  clone(): OcctShape3D;
  translate(x: number, y: number, z: number): OcctShape3D;
  rotate(
    angleDeg: number,
    origin: readonly [number, number, number],
    axis: readonly [number, number, number],
  ): OcctShape3D;
  scale(factor: number): OcctShape3D;
  fuse(other: OcctShape3D): OcctShape3D;
  cut(other: OcctShape3D): OcctShape3D;
  intersect(other: OcctShape3D): OcctShape3D;
  fillet(radius: number, filter?: (e: OcctEdgeFinder) => OcctEdgeFinder): OcctShape3D;
  chamfer(size: number, filter?: (e: OcctEdgeFinder) => OcctEdgeFinder): OcctShape3D;
  shell(thickness: number, filter?: (f: OcctFaceFinder) => OcctFaceFinder): OcctShape3D;
  mesh(opts: { readonly tolerance: number; readonly angularTolerance: number }): {
    readonly vertices: ReadonlyArray<number> | Float32Array;
    readonly triangles: ReadonlyArray<number> | Uint32Array;
  };
}

interface OcctSketch {
  extrude(depth: number): OcctShape3D;
  revolve(axis?: readonly [number, number, number]): OcctShape3D;
}

interface OcctDrawing {
  sketchOnPlane(plane: "XY" | "XZ" | "YZ", offset?: number): OcctSketch;
}

interface OcctDrawingPen {
  lineTo(pt: readonly [number, number]): OcctDrawingPen;
  hLine(dx: number): OcctDrawingPen;
  vLine(dy: number): OcctDrawingPen;
  bulgeArcTo(pt: readonly [number, number], bulge: number): OcctDrawingPen;
  quadraticBezierCurveTo(
    end: readonly [number, number],
    ctrl: readonly [number, number],
  ): OcctDrawingPen;
  cubicBezierCurveTo(
    end: readonly [number, number],
    c1: readonly [number, number],
    c2: readonly [number, number],
  ): OcctDrawingPen;
  close(): OcctDrawing;
}

interface ReplicadModule {
  setOC(oc: unknown): void;
  makeBaseBox(w: number, h: number, d: number): OcctShape3D;
  drawRoundedRectangle(w: number, h: number, r: number): OcctDrawing;
  makeCylinder(
    r: number,
    h: number,
    origin: readonly [number, number, number],
    dir: readonly [number, number, number],
  ): OcctShape3D;
  makeSphere(r: number): OcctShape3D;
  draw(start: readonly [number, number]): OcctDrawingPen;
  exportSTEP(shapes: ReadonlyArray<{ readonly shape: OcctShape3D; readonly name: string }>): {
    text(): Promise<string>;
  };
}

type InitOcctFn = (opts?: {
  readonly locateFile?: () => string;
  readonly print?: () => void;
  readonly printErr?: () => void;
}) => Promise<unknown>;

interface OcctRuntime {
  readonly replicad: ReplicadModule;
}

let occtRuntimePromise: Promise<OcctRuntime> | null = null;

/**
 * Lazily initializes OpenCASCADE B-Rep (replicad-opencascadejs) WASM on first use so standard
 * Manifold builds incur zero upfront download or startup overhead.
 */
async function initOcctKernel(options?: {
  readonly wasmUrl?: string | undefined;
  readonly loadModules?: (() => Promise<readonly [unknown, unknown]>) | undefined;
}): Promise<OcctRuntime> {
  if (!occtRuntimePromise) {
    occtRuntimePromise = (async () => {
      const occtPkg: string = "replicad-opencascadejs";
      const replicadPkg: string = "replicad";
      const [ocModRaw, replicadRaw] = options?.loadModules
        ? await options.loadModules()
        : await Promise.all([
            import(/* @vite-ignore */ occtPkg),
            import(/* @vite-ignore */ replicadPkg),
          ]);
      const ocMod = ocModRaw as { readonly default: InitOcctFn };
      const initOC = ocMod.default;
      const replicadMod = replicadRaw as ReplicadModule;
      const oc = await initOC({
        ...(options?.wasmUrl ? { locateFile: () => options.wasmUrl! } : {}),
        print: () => {},
        printErr: () => {},
      });
      replicadMod.setOC(oc);
      return { replicad: replicadMod };
    })();
  }
  return occtRuntimePromise;
}

/**
 * Computes exact signed volume of a closed triangle mesh in mm^3.
 */
function computeMeshVolumeAndArea(
  positions: Float32Array,
  indices: Uint32Array,
): { readonly volumeMm3: number; readonly surfaceAreaMm2: number; readonly localBounds: Aabb3 } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }

  let vol6 = 0;
  let area2 = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t]! * 3;
    const i1 = indices[t + 1]! * 3;
    const i2 = indices[t + 2]! * 3;
    const ax = positions[i0]!;
    const ay = positions[i0 + 1]!;
    const az = positions[i0 + 2]!;
    const bx = positions[i1]!;
    const by = positions[i1 + 1]!;
    const bz = positions[i1 + 2]!;
    const cx = positions[i2]!;
    const cy = positions[i2 + 1]!;
    const cz = positions[i2 + 2]!;
    vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    area2 += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }

  return {
    volumeMm3: Math.abs(vol6) / 6,
    surfaceAreaMm2: area2 / 2,
    localBounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

/**
 * Tessellates an OpenCASCADE B-Rep `Shape3D` (stored in T3's Y-up frame) into a watertight
 * `CompiledManifoldMesh` compatible with the WebGL2 viewport, section cuts, and DFM checks.
 */
function tessellateShapeToMesh(shape: OcctShape3D): CompiledManifoldMesh {
  const meshed = shape.mesh({ tolerance: 0.08, angularTolerance: 0.25 });
  const positions = new Float32Array(meshed.vertices);
  const indices = new Uint32Array(meshed.triangles);
  const stats = computeMeshVolumeAndArea(positions, indices);
  return {
    positions,
    indices,
    volumeMm3: stats.volumeMm3,
    surfaceAreaMm2: stats.surfaceAreaMm2,
    localBounds: stats.localBounds,
  };
}

/**
 * Wraps an analytic OpenCASCADE `Shape3D` in T3 Code's Y-up millimeter coordinate frame with
 * real post-boolean analytic `.fillet()`, `.chamfer()`, `.shell()`, `.cut()`, `.add()`, `.move()`,
 * `.rotate()`, and `.alignBottom()` methods.
 */
class BrepSolid {
  readonly shape: OcctShape3D;

  constructor(shape: OcctShape3D) {
    this.shape = shape;
  }

  move(x: number, y = 0, z = 0): BrepSolid {
    return new BrepSolid(this.shape.clone().translate(x, y, z));
  }

  translate(x: number, y = 0, z = 0): BrepSolid {
    return this.move(x, y, z);
  }

  rotate(rxDeg: number, ryDeg = 0, rzDeg = 0): BrepSolid {
    let s = this.shape.clone();
    // Match Three.js XYZ Euler order: apply Rz, then Ry, then Rx
    if (rzDeg !== 0) s = s.rotate(rzDeg, [0, 0, 0], [0, 0, 1]);
    if (ryDeg !== 0) s = s.rotate(ryDeg, [0, 0, 0], [0, 1, 0]);
    if (rxDeg !== 0) s = s.rotate(rxDeg, [0, 0, 0], [1, 0, 0]);
    return new BrepSolid(s);
  }

  scale(factor: number): BrepSolid {
    return new BrepSolid(this.shape.clone().scale(factor));
  }

  add(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    let cur = this.shape.clone();
    for (const o of others) {
      cur = cur.fuse(o.shape);
    }
    return new BrepSolid(cur);
  }

  fuse(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    return this.add(...others);
  }

  union(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    return this.add(...others);
  }

  cut(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    let cur = this.shape.clone();
    for (const o of others) {
      cur = cur.cut(o.shape);
    }
    return new BrepSolid(cur);
  }

  subtract(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    return this.cut(...others);
  }

  intersect(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    let cur = this.shape.clone();
    for (const o of others) {
      cur = cur.intersect(o.shape);
    }
    return new BrepSolid(cur);
  }

  /**
   * True analytic OpenCASCADE B-Rep edge filleting on arbitrary post-boolean edges!
   */
  fillet(radius: number, edgeAxis?: "x" | "y" | "z" | "all"): BrepSolid {
    const r = Math.max(0.05, radius);
    const s = this.shape.clone();
    try {
      if (edgeAxis === "x") {
        return new BrepSolid(s.fillet(r, (e) => e.inDirection("X")));
      }
      if (edgeAxis === "y") {
        return new BrepSolid(s.fillet(r, (e) => e.inDirection("Y")));
      }
      if (edgeAxis === "z") {
        return new BrepSolid(s.fillet(r, (e) => e.inDirection("Z")));
      }
      return new BrepSolid(s.fillet(r));
    } catch {
      return this;
    }
  }

  /**
   * True analytic OpenCASCADE B-Rep edge chamfering on arbitrary post-boolean edges!
   */
  chamfer(size: number, edgeAxis?: "x" | "y" | "z" | "all"): BrepSolid {
    const c = Math.max(0.05, size);
    const s = this.shape.clone();
    try {
      if (edgeAxis === "x") {
        return new BrepSolid(s.chamfer(c, (e) => e.inDirection("X")));
      }
      if (edgeAxis === "y") {
        return new BrepSolid(s.chamfer(c, (e) => e.inDirection("Y")));
      }
      if (edgeAxis === "z") {
        return new BrepSolid(s.chamfer(c, (e) => e.inDirection("Z")));
      }
      return new BrepSolid(s.chamfer(c));
    } catch {
      return this;
    }
  }

  /**
   * Hollows a B-Rep solid inward by `wallMm`, opening the selected face (`top`, `bottom`, `front`, `back`).
   */
  shell(wallMm: number, openFace: "top" | "bottom" | "front" | "back" = "back"): BrepSolid {
    const t = -Math.abs(Math.max(0.4, wallMm));
    const s = this.shape.clone();
    try {
      const bb = s.boundingBox;
      const [[, minY, minZ], [, maxY, maxZ]] = bb.bounds;
      if (openFace === "top") {
        return new BrepSolid(s.shell(t, (f) => f.inPlane("XZ", maxY)));
      }
      if (openFace === "bottom") {
        return new BrepSolid(s.shell(t, (f) => f.inPlane("XZ", minY)));
      }
      if (openFace === "front") {
        return new BrepSolid(s.shell(t, (f) => f.inPlane("XY", maxZ)));
      }
      return new BrepSolid(s.shell(t, (f) => f.inPlane("XY", minZ)));
    } catch {
      return this;
    }
  }

  alignBottom(y = 0): BrepSolid {
    const bb = this.shape.boundingBox;
    const minY = bb.bounds[0][1];
    return this.move(0, y - minY, 0);
  }

  bounds(): Aabb3 {
    const [[minX, minY, minZ], [maxX, maxY, maxZ]] = this.shape.boundingBox.bounds;
    return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
  }
}

function createBrepCadApi(replicad: ReplicadModule) {
  const box = (size: readonly [number, number, number]): BrepSolid => {
    const [w, h, d] = size;
    const raw = replicad.makeBaseBox(w, h, d).translate(0, 0, -d / 2);
    return new BrepSolid(raw);
  };

  const roundedBox = (size: readonly [number, number, number], filletRadius = 2): BrepSolid => {
    const base = box(size);
    const maxR = Math.min(size[0], size[1], size[2]) * 0.42;
    const r = Math.min(Math.max(0, filletRadius), maxR);
    return r > 0.08 ? base.fillet(r) : base;
  };

  const roundedPlate = (
    size: readonly [number, number, number],
    cornerRadius = 4,
    edgeFillet = 0,
  ): BrepSolid => {
    const [w, h, d] = size;
    const r = Math.min(Math.max(0, cornerRadius), Math.min(w, h) * 0.46);
    const drawing = replicad.drawRoundedRectangle(w, h, r);
    const raw = drawing.sketchOnPlane("XY", -d / 2).extrude(d);
    const solid = new BrepSolid(raw);
    return edgeFillet > 0.08 ? solid.fillet(Math.min(edgeFillet, d * 0.42)) : solid;
  };

  const cylinder = (
    radius: number,
    height: number,
    opts?: { readonly fillet?: number; readonly axis?: "x" | "y" | "z" },
  ): BrepSolid => {
    const r = Math.max(0.2, radius);
    const h = Math.max(0.2, height);
    const dir: [number, number, number] =
      opts?.axis === "x" ? [1, 0, 0] : opts?.axis === "z" ? [0, 0, 1] : [0, 1, 0];
    const origin: [number, number, number] =
      opts?.axis === "x" ? [-h / 2, 0, 0] : opts?.axis === "z" ? [0, 0, -h / 2] : [0, -h / 2, 0];
    const raw = replicad.makeCylinder(r, h, origin, dir);
    const solid = new BrepSolid(raw);
    return opts?.fillet && opts.fillet > 0.08
      ? solid.fillet(Math.min(opts.fillet, r * 0.4, h * 0.4))
      : solid;
  };

  const sphere = (radius: number): BrepSolid =>
    new BrepSolid(replicad.makeSphere(Math.max(0.2, radius)));

  const tube = (outerR: number, innerR: number, depth: number, fillet = 0): BrepSolid => {
    const outer = cylinder(outerR, depth, { axis: "z" });
    const inner = cylinder(Math.min(outerR * 0.9, Math.max(0.1, innerR)), depth + 2, { axis: "z" });
    const ring = outer.cut(inner);
    return fillet > 0.08
      ? ring.fillet(Math.min(fillet, (outerR - innerR) * 0.35, depth * 0.35))
      : ring;
  };

  const sketch = (startX = 0, startY = 0) => {
    let pen = replicad.draw([startX, startY]);
    const builder = {
      lineTo: (x: number, y: number) => {
        pen = pen.lineTo([x, y]);
        return builder;
      },
      hLine: (dx: number) => {
        pen = pen.hLine(dx);
        return builder;
      },
      vLine: (dy: number) => {
        pen = pen.vLine(dy);
        return builder;
      },
      arcTo: (x: number, y: number, bulge: number) => {
        pen = pen.bulgeArcTo([x, y], bulge);
        return builder;
      },
      quadTo: (cx: number, cy: number, x: number, y: number) => {
        pen = pen.quadraticBezierCurveTo([x, y], [cx, cy]);
        return builder;
      },
      cubicTo: (c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) => {
        pen = pen.cubicBezierCurveTo([x, y], [c1x, c1y], [c2x, c2y]);
        return builder;
      },
      extrude: (
        depth: number,
        opts?: { readonly fillet?: number; readonly plane?: "XY" | "XZ" | "YZ" },
      ) => {
        const d = Math.max(0.2, depth);
        const drawing = pen.close();
        const plane = opts?.plane ?? "XY";
        const raw = drawing.sketchOnPlane(plane, -d / 2).extrude(d);
        const solid = new BrepSolid(raw);
        return opts?.fillet && opts.fillet > 0.08 ? solid.fillet(opts.fillet) : solid;
      },
      revolve: () => {
        const drawing = pen.close();
        const raw = drawing.sketchOnPlane("XY").revolve([0, 1, 0]);
        return new BrepSolid(raw);
      },
    };
    return builder;
  };

  return {
    box,
    roundedBox,
    roundedPlate,
    cylinder,
    sphere,
    tube,
    sketch,
    union: (...solids: ReadonlyArray<BrepSolid>) => {
      if (solids.length === 0) throw new Error("cad.brep.union requires at least one solid.");
      return solids[0]!.add(...solids.slice(1));
    },
    cut: (base: BrepSolid, ...cutters: ReadonlyArray<BrepSolid>) => base.cut(...cutters),
    intersect: (...solids: ReadonlyArray<BrepSolid>) => {
      if (solids.length === 0) throw new Error("cad.brep.intersect requires at least one solid.");
      return solids[0]!.intersect(...solids.slice(1));
    },
  };
}

function scriptUsesBrep(scriptSource: string): boolean {
  return /\bcad\s*\.\s*brep\b/.test(scriptSource);
}

/**
 * Executes a `t3-cad` script with seamless support for BOTH Manifold-3D (`cad.*`) AND
 * lazy-loaded OpenCASCADE B-Rep (`cad.brep.*`). If the script never references `cad.brep`,
 * OpenCASCADE is NOT loaded at all!
 */
export async function executeCadScriptWithBrepSupport(
  scriptSource: string,
  options?: {
    readonly manifoldWasmUrl?: string | undefined;
    readonly occtWasmUrl?: string | undefined;
    readonly loadOcctModules?: (() => Promise<readonly [unknown, unknown]>) | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
  },
): Promise<CompiledBuild3DResult> {
  if (!scriptUsesBrep(scriptSource)) {
    return executeCadScriptWithManifold(scriptSource, {
      wasmUrl: options?.manifoldWasmUrl,
      paramOverrides: options?.paramOverrides,
    });
  }

  const { replicad } = await initOcctKernel({
    wasmUrl: options?.occtWasmUrl,
    loadModules: options?.loadOcctModules,
  });
  const brepApi = createBrepCadApi(replicad);
  return executeCadScriptWithManifold(scriptSource, {
    wasmUrl: options?.manifoldWasmUrl,
    paramOverrides: options?.paramOverrides,
    brepApi,
    extractExternalSolid: (solid) => {
      if (solid instanceof BrepSolid) {
        return { mesh: tessellateShapeToMesh(solid.shape) };
      }
      return null;
    },
  });
}

function buildAnalyticCutoutShape(
  brep: ReturnType<typeof createBrepCadApi>,
  cutout: Build3DCutout,
): BrepSolid {
  const [w, h, d] = cutout.size;
  let solid: BrepSolid;
  if (cutout.shape === "cylinder") {
    solid = brep.cylinder(w / 2, h, { axis: "y" });
  } else if (cutout.shape === "sphere") {
    solid = brep.sphere(Math.max(w, h, d) / 2);
  } else if (cutout.shape === "rounded-rect") {
    solid = brep.roundedPlate(
      [w, h, d],
      cutout.cornerRadius ?? Math.min(w, h) * 0.2,
      cutout.bevel ?? 0,
    );
  } else {
    solid = brep.roundedBox([w, h, d], cutout.bevel ?? 0);
  }
  if (cutout.rotation) {
    solid = solid.rotate(cutout.rotation[0], cutout.rotation[1], cutout.rotation[2]);
  }
  return solid.move(cutout.position[0], cutout.position[1], cutout.position[2]);
}

function buildAnalyticPartShape(
  brep: ReturnType<typeof createBrepCadApi>,
  part: Build3DPart,
): BrepSolid {
  const [w, h, d] = part.size;
  let solid: BrepSolid;
  switch (part.shape) {
    case "cylinder":
      solid = brep.cylinder(w / 2, h, { axis: "y", fillet: part.bevel ?? 0 });
      break;
    case "tube":
      solid = brep.tube(w / 2, part.innerRadius ?? w * 0.25, d, part.bevel ?? 0);
      break;
    case "sphere":
      solid = brep.sphere(Math.max(w, h, d) / 2);
      break;
    case "rounded-rect":
      solid = brep.roundedPlate(
        [w, h, d],
        part.cornerRadius ?? Math.min(w, h) * 0.14,
        part.bevel ?? 0,
      );
      break;
    case "extrude":
      if (part.points && part.points.length >= 3) {
        const p0 = part.points[0]!;
        let sk = brep.sketch(p0[0], p0[1]);
        for (let i = 1; i < part.points.length; i += 1) {
          const pt = part.points[i]!;
          sk = sk.lineTo(pt[0], pt[1]);
        }
        solid = sk.extrude(d, { fillet: part.bevel ?? 0 });
      } else {
        solid = brep.roundedBox([w, h, d], part.bevel ?? 0);
      }
      break;
    case "box":
    default:
      solid = brep.roundedBox([w, h, d], part.bevel ?? 0);
      break;
  }

  if (part.cutouts && part.cutouts.length > 0) {
    for (const c of part.cutouts) {
      const cutSolid = buildAnalyticCutoutShape(brep, c);
      if (c.op === "union") solid = solid.add(cutSolid);
      else if (c.op === "intersect") solid = solid.intersect(cutSolid);
      else solid = solid.cut(cutSolid);
    }
  }
  return solid;
}

/**
 * Exports an analytic ISO 10303-21 B-Rep `.step` file via OpenCASCADE with true smooth
 * `CYLINDRICAL_SURFACE` / `TOROIDAL_SURFACE` / `PLANE` / `B_SPLINE_SURFACE` entities (Z-up, mm).
 * When a `cadScript` with `cad.brep` calls is provided, exports the exact live B-Rep solids directly!
 */
export async function exportBuild3DToAnalyticSTEP(
  input: {
    readonly spec: Build3DSpec;
    readonly cadScript?: string | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
  },
  options?: {
    readonly occtWasmUrl?: string | undefined;
    readonly loadOcctModules?: (() => Promise<readonly [unknown, unknown]>) | undefined;
  },
): Promise<{ readonly stepText: string; readonly analyticShapeCount: number }> {
  const { replicad } = await initOcctKernel({
    wasmUrl: options?.occtWasmUrl,
    loadModules: options?.loadOcctModules,
  });
  const brep = createBrepCadApi(replicad);
  const shapesToExport: Array<{ readonly shape: OcctShape3D; readonly name: string }> = [];

  // 1. If the model came from a `cad.brep` script, capture the exact live analytic OpenCASCADE shapes in a single pass!
  if (input.cadScript && scriptUsesBrep(input.cadScript)) {
    await executeCadScriptWithManifold(input.cadScript, {
      paramOverrides: input.paramOverrides,
      brepApi: brep,
      extractExternalSolid: (solid, meta) => {
        if (solid instanceof BrepSolid) {
          let placed = solid;
          if (meta.rot) placed = placed.rotate(meta.rot[0], meta.rot[1], meta.rot[2]);
          if (meta.pos) placed = placed.move(meta.pos[0], meta.pos[1], meta.pos[2]);
          // Rotate T3 Y-up -> standard CAD Z-up (+90 deg around X)
          const zUp = placed.shape.clone().rotate(90, [0, 0, 0], [1, 0, 0]);
          shapesToExport.push({ shape: zUp, name: meta.name });
          return { mesh: tessellateShapeToMesh(solid.shape) };
        }
        return null;
      },
    });
  }

  // 2. For declarative or pure-Manifold assemblies, reconstruct analytic OpenCASCADE B-Rep solids!
  if (shapesToExport.length === 0) {
    const worldMap = resolveSpecWorldTransforms(input.spec);
    for (const part of input.spec.parts) {
      let solid = buildAnalyticPartShape(brep, part);
      const world = worldMap.get(part.id);
      if (part.rotation) {
        solid = solid.rotate(part.rotation[0], part.rotation[1], part.rotation[2]);
      }
      const pos = world
        ? ([
            (world.worldAabb.min[0] + world.worldAabb.max[0]) / 2,
            (world.worldAabb.min[1] + world.worldAabb.max[1]) / 2,
            (world.worldAabb.min[2] + world.worldAabb.max[2]) / 2,
          ] as const)
        : part.position;
      solid = solid.move(pos[0], pos[1], pos[2]);
      const zUp = solid.shape.clone().rotate(90, [0, 0, 0], [1, 0, 0]);
      shapesToExport.push({ shape: zUp, name: part.name });
    }
  }

  const blob = replicad.exportSTEP(shapesToExport);
  const stepText = await blob.text();
  return { stepText, analyticShapeCount: shapesToExport.length };
}
