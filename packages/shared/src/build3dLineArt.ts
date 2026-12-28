import { cutTriangles, joinLines, joinTriangles, weldVertices } from "./build3dMesh.ts";

export type Vec3 = readonly [number, number, number];

/** Path coordinates are whole numbers, this many to a unit of the drawing. */
export const PATH_STEPS_PER_UNIT = 10;

/** Cells of the depth picture along a unit of the drawing. */
const CELLS_PER_UNIT = 3;
const STEPS_PER_CELL = PATH_STEPS_PER_UNIT / CELLS_PER_UNIT;
const CREASE_COS = Math.cos((20 * Math.PI) / 180);
/** Triangles that bend less than this are one flat face. */
const FLAT_COS = Math.cos((0.5 * Math.PI) / 180);
/** A face turned further away is seen edge-on. */
const EDGE_ON = 0.005;
/** Shorter changes along a line, in cells, come from the size of the cells. */
const FLICKER = 3;
const EMPTY = -Infinity;

export interface LineArtSolid {
  readonly points: Float64Array;
  /** Three points per triangle. */
  readonly triangles: Uint32Array;
  readonly normals: Float64Array;
  /** Sharp edges, four numbers each: two points and two triangles. */
  readonly creases: Uint32Array;
  /** Edges along a curve, which only show as a line where the curve turns away. */
  readonly bends: Uint32Array;
  readonly seeThrough: boolean;
}

export interface LineArtView {
  readonly right: Vec3;
  readonly up: Vec3;
  readonly toward: Vec3;
  /** The place in the model that is drawn at 0, 0. */
  readonly center: Vec3;
  readonly unitsPerMm: number;
  /** Removes everything in front of the centre and hatches what the cut goes through. */
  readonly cutAway?: boolean;
  readonly showHidden?: boolean;
  readonly findSpots?: boolean;
}

/** SVG path data, except for `spots`. */
export interface LineArt {
  readonly outlines: string;
  readonly details: string;
  readonly hidden: string;
  readonly cuts: string;
  readonly hatching: string;
  /** A place on each solid that nothing covers, in units of the drawing, if the view asks for them. */
  readonly spots: ReadonlyArray<readonly [number, number] | null>;
}

export function prepareSolid(
  positions: ArrayLike<number>,
  indices: Uint32Array,
  seeThrough: boolean,
): LineArtSolid {
  const welded = weldVertices(positions);
  const { normals, edges } = joinTriangles(positions, indices, welded);
  const points = new Float64Array(welded.vertexAt.length * 3);
  welded.vertexAt.forEach((vertex, place) => {
    points[place * 3] = positions[vertex * 3]!;
    points[place * 3 + 1] = positions[vertex * 3 + 1]!;
    points[place * 3 + 2] = positions[vertex * 3 + 2]!;
  });
  const bends = edges.slice();
  let creaseLength = 0;
  let bendLength = 0;
  for (let edge = 0; edge < edges.length; edge += 4) {
    const one = edges[edge + 2]! * 3;
    const other = edges[edge + 3]! * 3;
    const bend =
      normals[one]! * normals[other]! +
      normals[one + 1]! * normals[other + 1]! +
      normals[one + 2]! * normals[other + 2]!;
    if (bend < CREASE_COS) {
      edges.copyWithin(creaseLength, edge, edge + 4);
      creaseLength += 4;
    } else if (bend < FLAT_COS) {
      bends.copyWithin(bendLength, edge, edge + 4);
      bendLength += 4;
    }
  }
  return {
    points,
    triangles: indices.map((vertex) => welded.places[vertex]!),
    normals,
    creases: edges.slice(0, creaseLength),
    bends: bends.slice(0, bendLength),
    seeThrough,
  };
}

/** The way across, down and toward the reader for each point: cells, cells and millimetres. */
function project(points: Float64Array, view: LineArtView): Float64Array {
  const { right, up, toward, center } = view;
  const cellsPerMm = view.unitsPerMm * CELLS_PER_UNIT;
  const flat = new Float64Array(points.length);
  for (let at = 0; at < points.length; at += 3) {
    const x = points[at]! - center[0];
    const y = points[at + 1]! - center[1];
    const z = points[at + 2]! - center[2];
    flat[at] = (right[0] * x + right[1] * y + right[2] * z) * cellsPerMm;
    flat[at + 1] = -(up[0] * x + up[1] * y + up[2] * z) * cellsPerMm;
    flat[at + 2] = toward[0] * x + toward[1] * y + toward[2] * z;
  }
  return flat;
}

/** Visits each stretch inside closed outlines along parallel lines: line n is at (n + ½) × spacing. */
function scanInside(
  ends: ReadonlyArray<number>,
  along: ReadonlyArray<number>,
  across: ReadonlyArray<number>,
  spacing: number,
  visit: (line: number, from: number, to: number) => void,
): void {
  const crossings = new Map<number, number[]>();
  for (let at = 0; at < ends.length; at += 2) {
    const a = ends[at]!;
    const b = ends[at + 1]!;
    const start = across[a]! / spacing - 0.5;
    const end = across[b]! / spacing - 0.5;
    for (let line = Math.ceil(Math.min(start, end)); line < Math.max(start, end); line += 1) {
      const crossing = along[a]! + ((along[b]! - along[a]!) * (line - start)) / (end - start);
      const known = crossings.get(line);
      if (known) known.push(crossing);
      else crossings.set(line, [crossing]);
    }
  }
  for (const [line, found] of crossings) {
    found.sort((a, b) => a - b);
    for (let at = 1; at < found.length; at += 2) visit(line, found[at - 1]!, found[at]!);
  }
}

/** Path data for a line in cells, without the points that make no difference to it. */
function pathOf(x: ReadonlyArray<number>, y: ReadonlyArray<number>): string {
  const last = x.length - 1;
  const kept = new Uint8Array(x.length);
  kept[0] = kept[last] = 1;
  const spans = [0, last];
  while (spans.length > 0) {
    const to = spans.pop()!;
    const from = spans.pop()!;
    const dx = x[to]! - x[from]!;
    const dy = y[to]! - y[from]!;
    const length = Math.hypot(dx, dy);
    let farthest = 0.3;
    let corner = -1;
    for (let at = from + 1; at < to; at += 1) {
      const px = x[at]! - x[from]!;
      const py = y[at]! - y[from]!;
      const distance = length > 1e-6 ? Math.abs(px * dy - py * dx) / length : Math.hypot(px, py);
      if (distance <= farthest) continue;
      farthest = distance;
      corner = at;
    }
    if (corner < 0) continue;
    kept[corner] = 1;
    spans.push(from, corner, corner, to);
  }
  let penX = Math.round(x[0]! * STEPS_PER_CELL);
  let penY = Math.round(y[0]! * STEPS_PER_CELL);
  const start = `M${penX} ${penY}`;
  let path = "";
  for (let at = 1; at <= last; at += 1) {
    if (!kept[at]) continue;
    const nextX = Math.round(x[at]! * STEPS_PER_CELL);
    const nextY = Math.round(y[at]! * STEPS_PER_CELL);
    if (nextX === penX && nextY === penY) continue;
    path += `l${nextX - penX} ${nextY - penY}`;
    penX = nextX;
    penY = nextY;
  }
  return path && start + path;
}

/** Draws solids as lines, without the ones that something nearer covers. */
export function drawSolids(solids: ReadonlyArray<LineArtSolid>, view: LineArtView): LineArt {
  const flats = solids.map((solid) => project(solid.points, view));
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const flat of flats) {
    for (let at = 0; at < flat.length; at += 3) {
      left = Math.min(left, flat[at]!);
      right = Math.max(right, flat[at]!);
      top = Math.min(top, flat[at + 1]!);
      bottom = Math.max(bottom, flat[at + 1]!);
    }
  }
  // The depth picture has an empty border, so that a line on the rim of the model finds no edge.
  const firstColumn = Number.isFinite(left) ? Math.floor(left) - 2 : 0;
  const firstRow = Number.isFinite(top) ? Math.floor(top) - 2 : 0;
  const width = Number.isFinite(right) ? Math.ceil(right) + 2 - firstColumn : 1;
  const height = Number.isFinite(bottom) ? Math.ceil(bottom) + 2 - firstRow : 1;
  const depths = new Float32Array(width * height).fill(EMPTY);
  const owners = new Int16Array(width * height).fill(-1);
  const nearest = view.cutAway ? 0 : Infinity;

  const facings = solids.map(({ normals }) => {
    const facing = new Uint8Array(normals.length / 3);
    for (let triangle = 0; triangle < facing.length; triangle += 1) {
      const turned =
        normals[triangle * 3]! * view.toward[0] +
        normals[triangle * 3 + 1]! * view.toward[1] +
        normals[triangle * 3 + 2]! * view.toward[2];
      facing[triangle] = turned > EDGE_ON ? 1 : 0;
    }
    return facing;
  });

  solids.forEach(({ triangles, seeThrough }, owner) => {
    if (seeThrough) return;
    const flat = flats[owner]!;
    const facing = facings[owner]!;
    for (let triangle = 0; triangle < facing.length; triangle += 1) {
      if (!facing[triangle]) continue;
      const a = triangles[triangle * 3]! * 3;
      const b = triangles[triangle * 3 + 1]! * 3;
      const c = triangles[triangle * 3 + 2]! * 3;
      const ax = flat[a]! - firstColumn;
      const ay = flat[a + 1]! - firstRow;
      const ad = flat[a + 2]!;
      const bx = flat[b]! - firstColumn;
      const by = flat[b + 1]! - firstRow;
      const cx = flat[c]! - firstColumn;
      const cy = flat[c + 1]! - firstRow;
      const fromRow = Math.ceil(Math.min(ay, by, cy) - 0.5);
      const toRow = Math.floor(Math.max(ay, by, cy) - 0.5);
      if (fromRow > toRow) continue;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-9) continue;
      const bd = flat[b + 2]! - ad;
      const cd = flat[c + 2]! - ad;
      const acrossSlope = (bd * (cy - ay) - cd * (by - ay)) / area;
      const downSlope = (cd * (bx - ax) - bd * (cx - ax)) / area;
      for (let row = fromRow; row <= toRow; row += 1) {
        const y = row + 0.5;
        let start = Infinity;
        let end = -Infinity;
        if (ay <= y !== by <= y) {
          const x = ax + ((y - ay) * (bx - ax)) / (by - ay);
          start = Math.min(start, x);
          end = Math.max(end, x);
        }
        if (by <= y !== cy <= y) {
          const x = bx + ((y - by) * (cx - bx)) / (cy - by);
          start = Math.min(start, x);
          end = Math.max(end, x);
        }
        if (cy <= y !== ay <= y) {
          const x = cx + ((y - cy) * (ax - cx)) / (ay - cy);
          start = Math.min(start, x);
          end = Math.max(end, x);
        }
        const fromColumn = Math.ceil(start - 0.5);
        const toColumn = Math.floor(end - 0.5);
        let depth = ad + acrossSlope * (fromColumn + 0.5 - ax) + downSlope * (y - ay);
        for (let cell = row * width + fromColumn; cell <= row * width + toColumn; cell += 1) {
          if (depth > depths[cell]! && depth <= nearest) {
            depths[cell] = depth;
            owners[cell] = owner;
          }
          depth += acrossSlope;
        }
      }
    }
  });

  const cuts: string[] = [];
  const hatching: string[] = [];
  if (view.cutAway) {
    let hatched = 0;
    solids.forEach((solid, owner) => {
      const flat = flats[owner]!;
      const cut = cutTriangles(
        solid.triangles,
        Float64Array.from({ length: flat.length / 3 }, (_, point) => flat[point * 3 + 2]!),
      );
      if (cut.ends.length === 0) return;
      const x: number[] = [];
      const y: number[] = [];
      for (let at = 0; at < cut.corners.length; at += 3) {
        const from = cut.corners[at]! * 3;
        const to = cut.corners[at + 1]! * 3;
        const share = cut.corners[at + 2]!;
        x.push(flat[from]! + (flat[to]! - flat[from]!) * share);
        y.push(flat[from + 1]! + (flat[to + 1]! - flat[from + 1]!) * share);
      }
      scanInside(cut.ends, x, y, 1, (line, from, to) => {
        const row = (line - firstRow) * width - firstColumn;
        for (let column = Math.ceil(from - 0.5); column <= to - 0.5; column += 1) {
          depths[row + column] = 0;
          owners[row + column] = owner;
        }
      });
      joinLines(cut.ends, x.length, (corners) => {
        cuts.push(
          pathOf(
            corners.map((corner) => x[corner]!),
            corners.map((corner) => y[corner]!),
          ),
        );
      });
      // Neighbours are told apart by the way their hatching leans and how close its lines are.
      const lean = hatched % 2 === 0 ? 1 : -1;
      const spacing = 9 + (Math.floor(hatched / 2) % 3) * 3;
      hatched += 1;
      scanInside(
        cut.ends,
        x.map((across, corner) => (across + lean * y[corner]!) * Math.SQRT1_2),
        y.map((down, corner) => (down - lean * x[corner]!) * Math.SQRT1_2),
        spacing,
        (line, from, to) => {
          const offset = (line + 0.5) * spacing;
          hatching.push(
            pathOf(
              [(from - lean * offset) * Math.SQRT1_2, (to - lean * offset) * Math.SQRT1_2],
              [(lean * from + offset) * Math.SQRT1_2, (lean * to + offset) * Math.SQRT1_2],
            ),
          );
        },
      );
    });
  }

  type LineKind = "outlines" | "details" | "hidden" | "gone";
  const paths = { outlines: [] as string[], details: [] as string[], hidden: [] as string[] };
  // A cell takes its depth from its middle, which on a slope is off by about its own size.
  const slack = 0.02 + 1 / (view.unitsPerMm * CELLS_PER_UNIT);
  const kindAt = (x: number, y: number, depth: number): LineKind => {
    if (depth > nearest + 1e-3) return "gone";
    const cell = (Math.floor(y) - firstRow) * width + Math.floor(x) - firstColumn;
    let behind = Infinity;
    for (let row = cell - width; row <= cell + width; row += width) {
      behind = Math.min(behind, depths[row - 1]!, depths[row]!, depths[row + 1]!);
    }
    if (behind === EMPTY) return "outlines";
    return behind > depth + slack ? "hidden" : "details";
  };

  const inView = new Uint8Array(solids.length);
  for (let cell = 0; cell < owners.length; cell += 1) {
    if (owners[cell]! >= 0) inView[owners[cell]!] = 1;
  }
  solids.forEach(({ creases, bends, seeThrough }, owner) => {
    if (!inView[owner] && !seeThrough && !view.showHidden) return;
    const flat = flats[owner]!;
    const facing = facings[owner]!;
    const ends: number[] = [];
    const farEnds: number[] = [];
    for (let edge = 0; edge < creases.length; edge += 4) {
      const list = facing[creases[edge + 2]!] || facing[creases[edge + 3]!] ? ends : farEnds;
      list.push(creases[edge]!, creases[edge + 1]!);
    }
    for (let edge = 0; edge < bends.length; edge += 4) {
      if (facing[bends[edge + 2]!] === facing[bends[edge + 3]!]) continue;
      ends.push(bends[edge]!, bends[edge + 1]!);
    }

    joinLines(ends, flat.length / 3, (points) => {
      const x = [flat[points[0]! * 3]!];
      const y = [flat[points[0]! * 3 + 1]!];
      const corners = [true];
      const kinds: LineKind[] = [];
      for (let at = 1; at < points.length; at += 1) {
        const from = points[at - 1]! * 3;
        const to = points[at]! * 3;
        const dx = flat[to]! - flat[from]!;
        const dy = flat[to + 1]! - flat[from + 1]!;
        const dd = flat[to + 2]! - flat[from + 2]!;
        const steps = Math.max(1, Math.round(Math.hypot(dx, dy)));
        for (let step = 1; step <= steps; step += 1) {
          const middle = (step - 0.5) / steps;
          kinds.push(
            kindAt(
              flat[from]! + dx * middle,
              flat[from + 1]! + dy * middle,
              flat[from + 2]! + dd * middle,
            ),
          );
          x.push(flat[from]! + (dx * step) / steps);
          y.push(flat[from + 1]! + (dy * step) / steps);
          corners.push(step === steps);
        }
      }
      for (let from = 0, to = 0; from < kinds.length; from = to) {
        while (kinds[to] === kinds[from] && to < kinds.length) to += 1;
        const before = kinds[from - 1];
        const after = kinds[to];
        const around = before ?? after;
        if (to - from >= FLICKER || around === undefined || around !== (after ?? before)) continue;
        if ((before && after) || around === "hidden") kinds.fill(around, from, to);
      }
      for (let from = 0, to = 0; from < kinds.length; from = to) {
        while (kinds[to] === kinds[from] && to < kinds.length) to += 1;
        const kind = kinds[from]!;
        if (kind === "gone" || (kind === "hidden" && !view.showHidden)) continue;
        const shown: number[] = [];
        for (let at = from; at <= to; at += 1) {
          if (at === from || at === to || corners[at]) shown.push(at);
        }
        paths[kind].push(
          pathOf(
            shown.map((at) => x[at]!),
            shown.map((at) => y[at]!),
          ),
        );
      }
    });
    if (view.showHidden) {
      joinLines(farEnds, flat.length / 3, (points) => {
        paths.hidden.push(
          pathOf(
            points.map((point) => flat[point * 3]!),
            points.map((point) => flat[point * 3 + 1]!),
          ),
        );
      });
    }
  });

  return {
    outlines: paths.outlines.join(""),
    details: paths.details.join(""),
    hidden: paths.hidden.join(""),
    cuts: cuts.join(""),
    hatching: hatching.join(""),
    spots: view.findSpots
      ? spotsOf(owners, width, solids.length).map(
          (spot) =>
            spot && [
              (spot[0] + firstColumn) / CELLS_PER_UNIT,
              (spot[1] + firstRow) / CELLS_PER_UNIT,
            ],
        )
      : [],
  };
}

/** For each owner, the cell of its own that is nearest to the middle of them. */
function spotsOf(
  owners: Int16Array,
  width: number,
  ownerCount: number,
): Array<readonly [number, number] | null> {
  const across = new Float64Array(ownerCount);
  const down = new Float64Array(ownerCount);
  const counts = new Float64Array(ownerCount);
  for (let cell = 0; cell < owners.length; cell += 1) {
    const owner = owners[cell]!;
    if (owner < 0) continue;
    across[owner]! += cell % width;
    down[owner]! += Math.floor(cell / width);
    counts[owner]! += 1;
  }
  const nearest = new Float64Array(ownerCount).fill(Infinity);
  const nearestCell = new Int32Array(ownerCount).fill(-1);
  for (let cell = 0; cell < owners.length; cell += 1) {
    const owner = owners[cell]!;
    if (owner < 0) continue;
    const dx = (cell % width) - across[owner]! / counts[owner]!;
    const dy = Math.floor(cell / width) - down[owner]! / counts[owner]!;
    const distance = dx * dx + dy * dy;
    if (distance >= nearest[owner]!) continue;
    nearest[owner] = distance;
    nearestCell[owner] = cell;
  }
  return Array.from(nearestCell, (cell) =>
    cell < 0 ? null : [(cell % width) + 0.5, Math.floor(cell / width) + 0.5],
  );
}
