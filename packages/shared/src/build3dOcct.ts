import type { Aabb3 } from "./build3d.ts";
import {
  executeCadScriptWithManifold,
  type CompiledBuild3DResult,
  type CompiledManifoldMesh,
  type OnExactPart,
} from "./build3dManifold.ts";
import { measureMesh } from "./build3dMesh.ts";

// Minimal structural interfaces keep OpenCASCADE/replicad out of Node-only TS lib graphs (avoiding ambient DOM lib leakage into apps/server).
interface OcctBoundingBox {
  readonly bounds: readonly [readonly [number, number, number], readonly [number, number, number]];
}

interface OcctPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface OcctEdge {
  /** The same for every copy of a shape. */
  readonly hashCode: number;
  readonly startPoint: OcctPoint;
  readonly endPoint: OcctPoint;
}

interface OcctEdgeFinder {
  inDirection(axis: "X" | "Y" | "Z"): OcctEdgeFinder;
  find(shape: OcctShape3D): ReadonlyArray<OcctEdge>;
}

interface OcctFaceFinder {
  inPlane(plane: "XY" | "XZ" | "YZ", offset: number): OcctFaceFinder;
}

type OcctEdgeSizes = (edge: OcctEdge) => number | null;

interface OcctShape3D {
  readonly wrapped: unknown;
  readonly edges: ReadonlyArray<OcctEdge>;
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
  fillet(sizeOf: OcctEdgeSizes): OcctShape3D;
  chamfer(sizeOf: OcctEdgeSizes): OcctShape3D;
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

interface OcctChecks {
  readonly BRepCheck_Analyzer: new (
    shape: unknown,
    checkGeometry: boolean,
    inParallel: boolean,
  ) => { IsValid(): boolean; delete(): void };
  readonly TopExp_Explorer: new (
    shape: unknown,
    find: unknown,
    avoid: unknown,
  ) => { More(): boolean; Next(): void; Current(): unknown; delete(): void };
  readonly TopAbs_ShapeEnum: { readonly TopAbs_SHELL: unknown; readonly TopAbs_SHAPE: unknown };
  readonly BRep_Tool: { IsClosed(shape: unknown): boolean };
}

interface ReplicadModule {
  setOC(oc: unknown): void;
  getOC(): OcctChecks;
  readonly EdgeFinder: new () => OcctEdgeFinder;
  makeBaseBox(w: number, h: number, d: number): OcctShape3D;
  drawRoundedRectangle(w: number, h: number, r: number): OcctDrawing;
  makeCylinder(
    r: number,
    h: number,
    origin: readonly [number, number, number],
    dir: readonly [number, number, number],
  ): OcctShape3D;
  makeSphere(r: number): OcctShape3D;
  measureVolume(shape: OcctShape3D): number;
  draw(start: readonly [number, number]): OcctDrawingPen;
  exportSTEP(shapes: ReadonlyArray<{ readonly shape: OcctShape3D; readonly name: string }>): {
    text(): Promise<string>;
  };
}

/** Where browsers fetch each engine. Node finds the files next to the modules that load them. */
export interface Build3DEngineFiles {
  readonly manifold: string;
  readonly occt: string;
  /** Compiles the script engine. Runs for every script, so it should do the work only once. */
  readonly sandbox: () => Promise<WebAssembly.Module>;
}

type InitOcctFn = (opts?: {
  readonly locateFile?: () => string;
  readonly print?: () => void;
  readonly printErr?: () => void;
}) => Promise<unknown>;

let replicadPromise: Promise<ReplicadModule> | null = null;

async function loadReplicad(wasmUrl?: string): Promise<ReplicadModule> {
  // The casts stop TypeScript from resolving the packages, which would add DOM types to the server.
  // Bundlers drop casts, so they still see literal specifiers and include both packages.
  const [{ default: initOcct }, replicad] = (await Promise.all([
    import("replicad-opencascadejs" as string),
    import("replicad" as string),
  ])) as [{ readonly default: InitOcctFn }, ReplicadModule];
  const oc = await initOcct({
    ...(wasmUrl ? { locateFile: () => wasmUrl } : {}),
    print: () => {},
    printErr: () => {},
  });
  replicad.setOC(oc);
  return replicad;
}

/**
 * Lazily initializes OpenCASCADE B-Rep (replicad-opencascadejs) WASM on first use so standard
 * Manifold builds incur zero upfront download or startup overhead.
 */
function initOcctKernel(wasmUrl?: string): Promise<ReplicadModule> {
  replicadPromise ??= loadReplicad(wasmUrl).catch((error: unknown) => {
    replicadPromise = null;
    throw error;
  });
  return replicadPromise;
}

/**
 * Tessellates an OpenCASCADE B-Rep `Shape3D` (stored in T3's Y-up frame) into a watertight
 * `CompiledManifoldMesh` compatible with the WebGL2 viewport, section cuts, and DFM checks.
 */
function tessellateShapeToMesh(shape: OcctShape3D): CompiledManifoldMesh {
  const meshed = shape.mesh({ tolerance: 0.08, angularTolerance: 0.25 });
  const positions = new Float32Array(meshed.vertices);
  const indices = new Uint32Array(meshed.triangles);
  return { positions, indices, ...measureMesh(positions, indices) };
}

/** Whether a shape is closed and sound. OpenCASCADE also hands out shapes that are not. */
function isWhole(replicad: ReplicadModule, shape: OcctShape3D): boolean {
  const oc = replicad.getOC();
  const { TopAbs_SHELL, TopAbs_SHAPE } = oc.TopAbs_ShapeEnum;
  const check = new oc.BRepCheck_Analyzer(shape.wrapped, true, false);
  const shells = new oc.TopExp_Explorer(shape.wrapped, TopAbs_SHELL, TopAbs_SHAPE);
  try {
    let isClosed = shells.More();
    for (; shells.More(); shells.Next()) isClosed &&= oc.BRep_Tool.IsClosed(shells.Current());
    return isClosed && check.IsValid();
  } finally {
    shells.delete();
    check.delete();
  }
}

function attempt(work: () => OcctShape3D): OcctShape3D | null {
  try {
    return work();
  } catch {
    return null;
  }
}

/** Edges that touch each other, which have to be rounded together. */
function groupEdges(edges: ReadonlyArray<OcctEdge>): ReadonlyArray<ReadonlyArray<number>> {
  const groups = new Map<string, Set<number>>();
  for (const { hashCode, startPoint, endPoint } of edges) {
    const group = new Set([hashCode]);
    const places = [startPoint, endPoint].map(({ x, y, z }) =>
      [x, y, z].map((value) => Math.round(value * 1e4)).join(),
    );
    for (const other of new Set(places.map((place) => groups.get(place)))) {
      for (const hash of other ?? []) group.add(hash);
      for (const [place, known] of groups) if (known === other) groups.set(place, group);
    }
    for (const place of places) groups.set(place, group);
  }
  return Array.from(new Set(groups.values()), (group) => [...group]);
}

/** How much of a size to try on edges that it does not fit. */
const SMALLER = [1, 0.6, 0.35, 0.2];
/** Working out what fits takes one attempt per group of edges. */
const MAX_EDGE_GROUPS = 24;

interface BrepKernel {
  readonly replicad: ReplicadModule;
  /** What a script asked for that did not work out, in words for its author. */
  readonly ignored: Set<string>;
}

/**
 * Wraps an analytic OpenCASCADE `Shape3D` in T3 Code's Y-up millimeter coordinate frame with
 * real post-boolean analytic `.fillet()`, `.chamfer()`, `.shell()`, `.cut()`, `.add()`, `.move()`,
 * `.rotate()`, and `.alignBottom()` methods.
 */
class BrepSolid {
  readonly shape: OcctShape3D;
  private readonly kernel: BrepKernel;

  constructor(shape: OcctShape3D, kernel: BrepKernel) {
    this.shape = shape;
    this.kernel = kernel;
  }

  private with(shape: OcctShape3D): BrepSolid {
    return new BrepSolid(shape, this.kernel);
  }

  move(x: number, y = 0, z = 0): BrepSolid {
    return this.with(this.shape.clone().translate(x, y, z));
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
    return this.with(s);
  }

  scale(factor: number): BrepSolid {
    return this.with(this.shape.clone().scale(factor));
  }

  add(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    let cur = this.shape.clone();
    for (const o of others) {
      cur = cur.fuse(o.shape);
    }
    return this.with(cur);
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
    return this.with(cur);
  }

  subtract(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    return this.cut(...others);
  }

  intersect(...others: ReadonlyArray<BrepSolid>): BrepSolid {
    let cur = this.shape.clone();
    for (const o of others) {
      cur = cur.intersect(o.shape);
    }
    return this.with(cur);
  }

  /** Rounds edges, or only those that run along one axis. */
  fillet(radius: number, edgeAxis?: "x" | "y" | "z" | "all"): BrepSolid {
    return this.shapeEdges("fillet", Math.max(0.05, radius), edgeAxis);
  }

  /** Bevels edges, or only those that run along one axis. */
  chamfer(size: number, edgeAxis?: "x" | "y" | "z" | "all"): BrepSolid {
    return this.shapeEdges("chamfer", Math.max(0.05, size), edgeAxis);
  }

  /** Where a size does not fit, the edges there get a smaller one or stay as they are. */
  private shapeEdges(
    work: "fillet" | "chamfer",
    size: number,
    edgeAxis: "x" | "y" | "z" | "all" = "all",
  ): BrepSolid {
    const { replicad, ignored } = this.kernel;
    const edges =
      edgeAxis === "all"
        ? this.shape.edges
        : new replicad.EdgeFinder()
            .inDirection(edgeAxis === "x" ? "X" : edgeAxis === "y" ? "Y" : "Z")
            .find(this.shape);
    const make = (sizes: ReadonlyMap<number, number>) =>
      attempt(() => this.shape.clone()[work]((edge) => sizes.get(edge.hashCode) ?? null));
    const all = make(new Map(edges.map(({ hashCode }) => [hashCode, size])));
    if (all && (isWhole(replicad, all) || !isWhole(replicad, this.shape))) return this.with(all);

    const groups = groupEdges(edges);
    let shape = this.shape;
    const fitting = new Map<number, number>();
    for (const group of groups.slice(0, MAX_EDGE_GROUPS)) {
      for (const share of SMALLER) {
        const sizes = new Map(group.map((edge) => [edge, size * share]));
        const own = make(sizes);
        if (!own || !isWhole(replicad, own)) continue;
        const together = fitting.size > 0 ? make(new Map([...fitting, ...sizes])) : own;
        if (!together || !isWhole(replicad, together)) continue;
        for (const [edge, fits] of sizes) fitting.set(edge, fits);
        shape = together;
        break;
      }
    }
    const smaller = [...fitting.values()].filter((fits) => fits < size).length;
    const left = new Set(edges.map(({ hashCode }) => hashCode)).size - fitting.size;
    if (smaller > 0) {
      ignored.add(
        `cad.brep ${work}(${size}) is too large for ${smaller} edges, so it was made smaller there.`,
      );
    }
    if (left > 0) {
      ignored.add(`cad.brep ${work}(${size}) did not work on ${left} edges, so they stayed sharp.`);
    }
    return this.with(shape);
  }

  /**
   * Hollows a B-Rep solid inward by `wallMm`, opening the selected face (`top`, `bottom`, `front`, `back`).
   */
  shell(wallMm: number, openFace: "top" | "bottom" | "front" | "back" = "back"): BrepSolid {
    const { replicad, ignored } = this.kernel;
    const wall = Math.abs(Math.max(0.4, wallMm));
    const hollow = attempt(() => {
      const [[, minY, minZ], [, maxY, maxZ]] = this.shape.boundingBox.bounds;
      return this.shape
        .clone()
        .shell(-wall, (face) =>
          openFace === "top"
            ? face.inPlane("XZ", maxY)
            : openFace === "bottom"
              ? face.inPlane("XZ", minY)
              : face.inPlane("XY", openFace === "front" ? maxZ : minZ),
        );
    });
    // Walls thicker than the solid come out around it.
    const isHollowed =
      hollow &&
      isWhole(replicad, hollow) &&
      replicad.measureVolume(hollow) < replicad.measureVolume(this.shape);
    if (hollow && (isHollowed || !isWhole(replicad, this.shape))) return this.with(hollow);
    ignored.add(`cad.brep shell(${wall}) did not work on this shape, so it stayed solid.`);
    return this;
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

/** Draws an analytic 2D profile on the XY plane, starting at the point given to `cad.brep.sketch`. */
class BrepSketch {
  private pen: OcctDrawingPen;
  private readonly kernel: BrepKernel;

  constructor(pen: OcctDrawingPen, kernel: BrepKernel) {
    this.pen = pen;
    this.kernel = kernel;
  }

  lineTo(x: number, y: number): BrepSketch {
    this.pen = this.pen.lineTo([x, y]);
    return this;
  }

  hLine(dx: number): BrepSketch {
    this.pen = this.pen.hLine(dx);
    return this;
  }

  vLine(dy: number): BrepSketch {
    this.pen = this.pen.vLine(dy);
    return this;
  }

  arcTo(x: number, y: number, bulge: number): BrepSketch {
    this.pen = this.pen.bulgeArcTo([x, y], bulge);
    return this;
  }

  quadTo(cx: number, cy: number, x: number, y: number): BrepSketch {
    this.pen = this.pen.quadraticBezierCurveTo([x, y], [cx, cy]);
    return this;
  }

  cubicTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): BrepSketch {
    this.pen = this.pen.cubicBezierCurveTo([x, y], [c1x, c1y], [c2x, c2y]);
    return this;
  }

  extrude(
    depth: number,
    opts?: { readonly fillet?: number; readonly plane?: "XY" | "XZ" | "YZ" },
  ): BrepSolid {
    const d = Math.max(0.2, depth);
    const raw = this.pen
      .close()
      .sketchOnPlane(opts?.plane ?? "XY", -d / 2)
      .extrude(d);
    const solid = new BrepSolid(raw, this.kernel);
    return opts?.fillet && opts.fillet > 0.08 ? solid.fillet(opts.fillet) : solid;
  }

  revolve(): BrepSolid {
    return new BrepSolid(this.pen.close().sketchOnPlane("XY").revolve([0, 1, 0]), this.kernel);
  }
}

function createBrepCadApi(kernel: BrepKernel) {
  const { replicad } = kernel;
  const box = (size: readonly [number, number, number]): BrepSolid => {
    const [w, h, d] = size;
    const raw = replicad.makeBaseBox(w, h, d).translate(0, 0, -d / 2);
    return new BrepSolid(raw, kernel);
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
    const solid = new BrepSolid(raw, kernel);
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
    const solid = new BrepSolid(raw, kernel);
    return opts?.fillet && opts.fillet > 0.08
      ? solid.fillet(Math.min(opts.fillet, r * 0.4, h * 0.4))
      : solid;
  };

  const sphere = (radius: number): BrepSolid =>
    new BrepSolid(replicad.makeSphere(Math.max(0.2, radius)), kernel);

  const tube = (outerR: number, innerR: number, depth: number, fillet = 0): BrepSolid => {
    const outer = cylinder(outerR, depth, { axis: "z" });
    const inner = cylinder(Math.min(outerR * 0.9, Math.max(0.1, innerR)), depth + 2, { axis: "z" });
    const ring = outer.cut(inner);
    return fillet > 0.08
      ? ring.fillet(Math.min(fillet, (outerR - innerR) * 0.35, depth * 0.35))
      : ring;
  };

  const sketch = (startX = 0, startY = 0) =>
    new BrepSketch(replicad.draw([startX, startY]), kernel);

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

function brepToMesh(solid: unknown): CompiledManifoldMesh | null {
  return solid instanceof BrepSolid ? tessellateShapeToMesh(solid.shape) : null;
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
    readonly engines?: Build3DEngineFiles | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
    readonly onPart?: OnExactPart | undefined;
  },
): Promise<CompiledBuild3DResult> {
  const scriptOptions = {
    wasmUrl: options?.engines?.manifold,
    loadSandbox: options?.engines?.sandbox,
    paramOverrides: options?.paramOverrides,
    onPart: options?.onPart,
  };
  if (!scriptUsesBrep(scriptSource)) {
    return executeCadScriptWithManifold(scriptSource, scriptOptions);
  }
  const replicad = await initOcctKernel(options?.engines?.occt);
  const ignored = new Set<string>();
  return executeCadScriptWithManifold(scriptSource, {
    ...scriptOptions,
    brep: {
      api: createBrepCadApi({ replicad, ignored }),
      handleClasses: [BrepSolid, BrepSketch],
      toMesh: brepToMesh,
      ignored,
    },
  });
}

/** Writes a `cad.brep` solid the way OpenCASCADE keeps it, around `origin` and with Z up. */
export async function writeBrepSolidAsStep(
  solid: unknown,
  [x, y, z]: readonly [number, number, number],
  engines?: Build3DEngineFiles,
): Promise<string | null> {
  if (!(solid instanceof BrepSolid)) return null;
  const replicad = await initOcctKernel(engines?.occt);
  const shape = solid.shape.clone().translate(-x, -y, -z).rotate(90, [0, 0, 0], [1, 0, 0]);
  return replicad.exportSTEP([{ shape, name: "part" }]).text();
}
