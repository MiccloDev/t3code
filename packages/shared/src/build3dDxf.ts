import { inferPartFabrication, type Build3DSpec } from "./build3d.ts";
import type { Build3DSource } from "./build3dAssembly.ts";
import { arcsInOutline } from "./build3dBrep.ts";
import { compileExactParts } from "./build3dExact.ts";
import { closeMesh, cutTriangles, joinLines, type ClosedMesh, type Point3 } from "./build3dMesh.ts";
import type { Build3DEngineFiles } from "./build3dOcct.ts";

type Point2 = readonly [number, number];
type Arc = ReturnType<typeof arcsInOutline>[number];

/** A closed line for a laser to follow. */
type CutLine =
  | { readonly kind: "circle"; readonly center: Point2; readonly radius: number }
  | {
      readonly kind: "path";
      /**
       * With a bend, the way to the next point is an arc. As in a DXF file, the bend is the tangent
       * of a quarter of the arc's angle, and above zero for counterclockwise.
       */
      readonly points: ReadonlyArray<{ readonly at: Point2; readonly bend: number }>;
    };

interface CutPart {
  readonly name: string;
  readonly lines: ReadonlyArray<CutLine>;
  readonly min: Point2;
  readonly max: Point2;
}

const GAP_MM = 10;
/** A point closer than this to a line is on it. */
const STRAIGHT = 1e-6;

const minus = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Point3): Point3 => {
  const size = Math.hypot(...a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
};

/** Adds up areas by key, and gives the largest sum so far. */
function createTally<Value>() {
  const sums = new Map<string, number>();
  let largest: { readonly sum: number; readonly value: Value } | null = null;
  return {
    add: (key: string, area: number, value: Value) => {
      const sum = (sums.get(key) ?? 0) + area;
      sums.set(key, sum);
      if (!largest || sum > largest.sum) largest = { sum, value };
    },
    largest: () => largest?.value ?? null,
  };
}

/** The sheet a part is cut from: which way its front faces, and how high the middle of it is. */
function findSheet({ points, corners }: ClosedMesh): {
  readonly facing: Point3;
  readonly middle: number;
} {
  const triangles = Array.from({ length: corners.length / 3 }, (_, at) => {
    const [a, b, c] = [0, 1, 2].map((side) => points[corners[at * 3 + side]!]!);
    const across = cross(minus(b!, a!), minus(c!, a!));
    return { at: a!, area: Math.hypot(...across), normal: unit(across) };
  });
  const facings = createTally<Point3>();
  for (const { area, normal } of triangles) {
    const [x, y, z] = normal;
    // The front of a build is at -Y in files with Z up.
    const isBack = Math.abs(z) > 0.5 ? z < 0 : Math.abs(y) > 0.5 ? y > 0 : x < 0;
    const facing: Point3 = isBack ? [-x, -y, -z] : normal;
    facings.add(facing.map((value) => Math.round(value * 1e3)).join(" "), area, facing);
  }
  const facing = facings.largest() ?? [0, 0, 1];
  const [front, back] = [createTally<number>(), createTally<number>()];
  for (const { at, area, normal } of triangles) {
    const side = dot(normal, facing);
    const height = dot(at, facing);
    if (Math.abs(side) < 0.9999) continue;
    (side > 0 ? front : back).add(String(Math.round(height * 100)), area, height);
  }
  return { facing, middle: ((front.largest() ?? 0) + (back.largest() ?? 0)) / 2 };
}

/** Removes the points that a straight line passes through on its way. */
function straighten(outline: ReadonlyArray<Point2>): Point2[] {
  const kept: Point2[] = [];
  for (const [index, point] of outline.entries()) {
    const before = kept.at(-1) ?? outline.at(-1)!;
    const after = outline[(index + 1) % outline.length]!;
    const [alongX, alongY] = [after[0] - before[0], after[1] - before[1]];
    const [x, y] = [point[0] - before[0], point[1] - before[1]];
    const width = Math.hypot(alongX, alongY);
    const isBetween = x * alongX + y * alongY < width * width;
    const isOnLine = Math.abs(x * alongY - y * alongX) <= STRAIGHT * width && isBetween;
    if (Math.hypot(x, y) > STRAIGHT && !isOnLine) kept.push(point);
  }
  return kept;
}

const nearestOnCircle = ({ center, radius }: Arc, [x, y]: Point2): Point2 => {
  const [fromX, fromY] = [x - center[0], y - center[1]];
  const by = radius / Math.hypot(fromX, fromY);
  return [center[0] + fromX * by, center[1] + fromY * by];
};

const nearestOnLine = (a: Point2, b: Point2, [x, y]: Point2): Point2 => {
  const [alongX, alongY] = [b[0] - a[0], b[1] - a[1]];
  const by = ((x - a[0]) * alongX + (y - a[1]) * alongY) / (alongX * alongX + alongY * alongY);
  return [a[0] + alongX * by, a[1] + alongY * by];
};

/** Turns the corners of a closed outline into the straight lines and arcs they stand for. */
function traceOutline(corners: ReadonlyArray<Point2>): CutLine | null {
  const outline = straighten(corners);
  if (outline.length < 3) return null;
  const arcs = arcsInOutline(outline);
  const [first] = arcs;
  if (first && first.sides.length === outline.length) {
    return { kind: "circle", center: first.center, radius: first.radius };
  }
  const arcOf = new Map(arcs.flatMap((arc) => arc.sides.map((side) => [side, arc] as const)));
  const at = (index: number) => outline[index % outline.length]!;
  const sideBefore = (index: number) => (index + outline.length - 1) % outline.length;
  // Each stretch is one side or an arc of several, and starts at a corner of the outline.
  const starts = Array.from(outline.keys()).filter((index) => {
    const arc = arcOf.get(index);
    return !arc || arc !== arcOf.get(sideBefore(index));
  });
  const nearest = (side: number, point: Point2) => {
    const arc = arcOf.get(side);
    return arc ? nearestOnCircle(arc, point) : nearestOnLine(at(side), at(side + 1), point);
  };
  const corner = (index: number) => {
    let point = at(index);
    if (!arcOf.has(index) && !arcOf.has(sideBefore(index))) return point;
    // Facets stop a little short of where an arc meets what it runs into.
    for (let round = 0; round < 40; round += 1) {
      point = nearest(sideBefore(index), nearest(index, point));
    }
    return point;
  };
  const points = starts.flatMap((start, index) => {
    const arc = arcOf.get(start);
    const from = corner(start);
    if (!arc) return [{ at: from, bend: 0 }];
    const to = corner(starts[(index + 1) % starts.length]!);
    const [fromAngle, toAngle] = [from, to].map(([x, y]) =>
      Math.atan2(y - arc.center[1], x - arc.center[0]),
    );
    const turn = (toAngle! - fromAngle!) * arc.bulge;
    const angle = turn > 0 ? turn : turn + Math.PI * 2;
    if (angle <= Math.PI) return [{ at: from, bend: arc.bulge * Math.tan(angle / 4) }];
    const half = fromAngle! + (arc.bulge * angle) / 2;
    const bend = arc.bulge * Math.tan(angle / 8);
    const middle: Point2 = [
      arc.center[0] + Math.cos(half) * arc.radius,
      arc.center[1] + Math.sin(half) * arc.radius,
    ];
    return [
      { at: from, bend },
      { at: middle, bend },
    ];
  });
  return { kind: "path", points };
}

/** The lines to cut a sheet along, seen from its front. Null if the mesh has no inside. */
function traceSheet(
  name: string,
  points: ReadonlyArray<Point3>,
  indices: ArrayLike<number>,
): CutPart | null {
  const mesh = closeMesh(points, indices);
  if (!mesh) return null;
  const { facing, middle } = findSheet(mesh);
  const right = unit(cross(Math.abs(facing[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], facing));
  const up = cross(facing, right);
  const heights = mesh.points.map((point) => dot(point, facing) - middle);
  const cut = cutTriangles(mesh.corners, heights);
  const places = Array.from({ length: cut.corners.length / 3 }, (_, at): Point2 => {
    const [a, b] = [mesh.points[cut.corners[at * 3]!]!, mesh.points[cut.corners[at * 3 + 1]!]!];
    const share = cut.corners[at * 3 + 2]!;
    const [x, y] = [right, up].map((along) => dot(a, along) + dot(minus(b, a), along) * share);
    return [x!, y!];
  });
  const outlines: Point2[][] = [];
  joinLines(cut.ends, places.length, (line) => {
    if (line.length > 3 && line[0] === line.at(-1)) {
      outlines.push(line.slice(1).map((place) => places[place]!));
    }
  });
  const areaOf = (outline: ReadonlyArray<Point2>) =>
    Math.abs(
      outline.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = outline[(index + 1) % outline.length]!;
        return sum + x * nextY - nextX * y;
      }, 0),
    );
  // A laser cuts holes first, while the sheet still holds the part in place.
  const lines = [...outlines]
    .sort((a, b) => areaOf(a) - areaOf(b))
    .flatMap((outline) => traceOutline(outline) ?? []);
  if (lines.length === 0) return null;
  const [x, y] = [0, 1].map((axis) => places.map((place) => place[axis]!));
  const smallest = (values: ReadonlyArray<number>) => values.reduce((a, b) => Math.min(a, b));
  const largest = (values: ReadonlyArray<number>) => values.reduce((a, b) => Math.max(a, b));
  return {
    name,
    lines,
    min: [smallest(x!), smallest(y!)],
    max: [largest(x!), largest(y!)],
  };
}

/** Layer names as every version of the format allows them. */
function nameLayers(names: ReadonlyArray<string>): string[] {
  const used = new Set<string>();
  return names.map((name, index) => {
    const plain = name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 27);
    const base = plain || `PART-${index + 1}`;
    let layer = base;
    for (let copy = 2; used.has(layer); copy += 1) layer = `${base}-${copy}`;
    used.add(layer);
    return layer;
  });
}

/** Writes parts side by side as an R12 drawing in millimeters, with a layer for each. */
function writeDxf(parts: ReadonlyArray<CutPart>): string {
  const layers = nameLayers(parts.map(({ name }) => name));
  const out: Array<string | number> = [];
  const decimal = (value: number) => (Math.round(value * 1e6) / 1e6).toFixed(6);
  const place = ([x, y]: Point2) => out.push(10, decimal(x), 20, decimal(y), 30, "0.0");

  out.push(0, "SECTION", 2, "HEADER");
  out.push(9, "$ACADVER", 1, "AC1009");
  out.push(9, "$INSUNITS", 70, 4);
  out.push(9, "$MEASUREMENT", 70, 1);
  out.push(0, "ENDSEC", 0, "SECTION", 2, "TABLES");
  out.push(0, "TABLE", 2, "LTYPE", 70, 1);
  out.push(0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, "0.0");
  out.push(0, "ENDTAB", 0, "TABLE", 2, "LAYER", 70, layers.length);
  for (const layer of layers) {
    out.push(0, "LAYER", 2, layer, 70, 0, 62, 7, 6, "CONTINUOUS");
  }
  out.push(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  let left = 0;
  for (const [index, { lines, min, max }] of parts.entries()) {
    const layer = layers[index]!;
    const move = ([x, y]: Point2): Point2 => [x - min[0] + left, y - min[1]];
    for (const line of lines) {
      if (line.kind === "circle") {
        out.push(0, "CIRCLE", 8, layer);
        place(move(line.center));
        out.push(40, decimal(line.radius));
        continue;
      }
      out.push(0, "POLYLINE", 8, layer, 66, 1, 70, 1);
      place([0, 0]);
      for (const { at, bend } of line.points) {
        out.push(0, "VERTEX", 8, layer);
        place(move(at));
        if (bend !== 0) out.push(42, bend.toFixed(9));
      }
      out.push(0, "SEQEND", 8, layer);
    }
    left += max[0] - min[0] + GAP_MM;
  }
  out.push(0, "ENDSEC", 0, "EOF");
  return `${out.join("\n")}\n`;
}

function isLaserCut(spec: Build3DSpec, part: Build3DSpec["parts"][number]): boolean {
  return inferPartFabrication(part, spec.fabrication) === "laser-cut";
}

/** Draws the laser-cut parts of a build, cut through the middle of their sheets. */
export async function exportBuild3DToDxf(
  input: { readonly source: Build3DSource; readonly spec: Build3DSpec },
  engines?: Build3DEngineFiles,
): Promise<{
  readonly text: string;
  /** Names of parts that are not solid. */
  readonly leftOut: ReadonlyArray<string>;
}> {
  const { source, spec } = input;
  const exactParts = await compileExactParts(source, spec, engines);
  const traced: CutPart[] = [];
  const leftOut: string[] = [];
  for (const part of spec.parts.filter((each) => isLaserCut(spec, each))) {
    const exact = exactParts.get(part.id);
    const cut = exact ? traceSheet(part.name, exact.points, exact.indices) : null;
    if (cut) traced.push(cut);
    else leftOut.push(part.name);
  }
  return { text: writeDxf(traced), leftOut };
}
