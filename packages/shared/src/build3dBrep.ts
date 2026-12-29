import {
  closeMesh,
  nextCorner,
  pairEdges,
  triangleOf,
  type ClosedMesh,
  type Point3,
} from "./build3dMesh.ts";

type Point2 = readonly [number, number];

/** A surface that faces lie on. A normal points away from the axis, middle or tube. */
export type BrepSurface =
  | { readonly kind: "plane"; readonly origin: Point3; readonly axis: Point3 }
  | {
      readonly kind: "cylinder";
      readonly origin: Point3;
      readonly axis: Point3;
      readonly radius: number;
    }
  | {
      readonly kind: "cone";
      readonly origin: Point3;
      readonly axis: Point3;
      /** At the origin. */
      readonly radius: number;
      /** How much the radius grows per mm along the axis. */
      readonly growth: number;
    }
  | { readonly kind: "sphere"; readonly origin: Point3; readonly radius: number }
  | {
      readonly kind: "torus";
      readonly origin: Point3;
      readonly axis: Point3;
      /** From the axis to the middle of the tube. */
      readonly radius: number;
      readonly tube: number;
    };

export type BrepCurve =
  | { readonly kind: "line" }
  /** Runs counterclockwise around its axis. */
  | {
      readonly kind: "circle";
      readonly center: Point3;
      readonly axis: Point3;
      readonly radius: number;
    }
  /** Runs counterclockwise around its axis. */
  | {
      readonly kind: "ellipse";
      readonly center: Point3;
      readonly axis: Point3;
      /** Which way it is the longest. */
      readonly along: Point3;
      /** Half the length and half the width. */
      readonly radii: readonly [number, number];
    }
  /** Passes through the points in these directions, evenly in the given lengths. */
  | {
      readonly kind: "spline";
      readonly points: ReadonlyArray<Point3>;
      readonly directions: ReadonlyArray<Point3>;
      readonly lengths: ReadonlyArray<number>;
    };

export interface BrepEdge {
  readonly start: number;
  readonly end: number;
  readonly curve: BrepCurve;
}

export interface BrepFace {
  readonly surface: BrepSurface;
  /** Whether the outside of the solid is where the surface's normal points. */
  readonly outward: boolean;
  /** The middle of the face, which tells the two sides of a round surface apart. */
  readonly middle: Point3;
  /** Edges counterclockwise as seen from outside, the outline before any holes. */
  readonly loops: ReadonlyArray<
    ReadonlyArray<{ readonly edge: number; readonly forward: boolean }>
  >;
}

export interface BrepSolid {
  readonly faces: ReadonlyArray<number>;
  /** Closed hollows inside. */
  readonly voids: ReadonlyArray<ReadonlyArray<number>>;
}

export interface Brep {
  readonly points: ReadonlyArray<Point3>;
  readonly edges: ReadonlyArray<BrepEdge>;
  readonly faces: ReadonlyArray<BrepFace>;
  readonly solids: ReadonlyArray<BrepSolid>;
}

const add = (a: Point3, b: Point3): Point3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Point3, by: number): Point3 => [a[0] * by, a[1] * by, a[2] * by];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const lengthOf = (a: Point3) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
const unit = (a: Point3): Point3 => scale(a, 1 / (lengthOf(a) || 1));
const between = (a: Point3, b: Point3, share: number): Point3 => add(a, scale(sub(b, a), share));
const angleBetween = (a: Point3, b: Point3) => Math.atan2(lengthOf(cross(a, b)), dot(a, b));

/** Two directions square to an axis and to each other. */
export function sideways(axis: Point3): readonly [Point3, Point3] {
  const least = axis.map(Math.abs);
  const helper: Point3 =
    least[0]! <= least[1]! && least[0]! <= least[2]!
      ? [1, 0, 0]
      : least[1]! <= least[2]!
        ? [0, 1, 0]
        : [0, 0, 1];
  const first = unit(sub(helper, scale(axis, dot(helper, axis))));
  return [first, cross(axis, first)];
}

/** How far a point is off a surface, and where the surface's normal points there. */
export function offSurface(
  surface: BrepSurface,
  point: Point3,
): { readonly distance: number; readonly normal: Point3 } {
  const from = sub(point, surface.origin);
  if (surface.kind === "plane") {
    return { distance: dot(from, surface.axis), normal: surface.axis };
  }
  if (surface.kind === "sphere") {
    return { distance: lengthOf(from) - surface.radius, normal: unit(from) };
  }
  const along = dot(from, surface.axis);
  const radial = sub(from, scale(surface.axis, along));
  const away = lengthOf(radial);
  const outwards = away > 1e-9 ? scale(radial, 1 / away) : sideways(surface.axis)[0];
  if (surface.kind === "cylinder") return { distance: away - surface.radius, normal: outwards };
  if (surface.kind === "cone") {
    const slant = Math.hypot(1, surface.growth);
    return {
      distance: (away - surface.radius - surface.growth * along) / slant,
      normal: scale(sub(outwards, scale(surface.axis, surface.growth)), 1 / slant),
    };
  }
  const fromTube = add(scale(outwards, away - surface.radius), scale(surface.axis, along));
  return { distance: lengthOf(fromTube) - surface.tube, normal: unit(fromTube) };
}

/** Solves a small set of linear equations, or null when they leave something open. */
function solve(rows: number[][]): number[] | null {
  const size = rows.length;
  for (let column = 0; column < size; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(rows[row]![column]!) > Math.abs(rows[pivot]![column]!)) pivot = row;
    }
    [rows[column], rows[pivot]] = [rows[pivot]!, rows[column]!];
    const lead = rows[column]![column]!;
    if (Math.abs(lead) < 1e-14) return null;
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = rows[row]![column]! / lead;
      for (let at = column; at <= size; at += 1) rows[row]![at]! -= factor * rows[column]![at]!;
    }
  }
  return rows.map((row, index) => row[size]! / row[index]!);
}

/**
 * Points of one shape are this close to it, in mm. The engines count much finer, but round what
 * they do in two dimensions.
 */
const EXACT = 1e-6;
/** How far directions that are meant to be the same may be apart. */
const ALIKE = 1e-6;

/** Closer points than this are one, for this and for most other CAD programs. */
const TOUCHING = 1e-5;

type SurfaceOf<Kind extends BrepSurface["kind"]> = Extract<BrepSurface, { readonly kind: Kind }>;

/**
 * Where two surfaces that run smoothly into each other touch, as a surface that cuts straight
 * through both. They only graze there, so their own distances cannot pin the place down.
 */
function seamBetween(one: BrepSurface, other: BrepSurface): BrepSurface | null {
  const isNear = (value: number, wanted: number) => Math.abs(value - wanted) <= EXACT * 4;
  const isSquare = (a: Point3, b: Point3) => Math.abs(dot(a, b)) < ALIKE;
  const isAlongside = (a: Point3, b: Point3) => lengthOf(cross(a, b)) < ALIKE;
  const offAxis = (point: Point3, { origin, axis }: { origin: Point3; axis: Point3 }) =>
    lengthOf(cross(sub(point, origin), axis));
  const find = <A extends BrepSurface["kind"], B extends BrepSurface["kind"]>(
    kindA: A,
    kindB: B,
    seam: (a: SurfaceOf<A>, b: SurfaceOf<B>) => BrepSurface | null,
  ): BrepSurface | null => {
    if (one.kind === kindA && other.kind === kindB) {
      return seam(one as SurfaceOf<A>, other as SurfaceOf<B>);
    }
    return other.kind === kindA && one.kind === kindB
      ? seam(other as SurfaceOf<A>, one as SurfaceOf<B>)
      : null;
  };
  return (
    find("cylinder", "plane", (round, flat) =>
      isSquare(round.axis, flat.axis) &&
      isNear(Math.abs(dot(sub(round.origin, flat.origin), flat.axis)), round.radius)
        ? { kind: "plane", origin: round.origin, axis: unit(cross(round.axis, flat.axis)) }
        : null,
    ) ??
    find("cone", "plane", (round, flat) => {
      const steepness = Math.abs(dot(round.axis, flat.axis)) * Math.hypot(1, round.growth);
      const top = add(round.origin, scale(round.axis, -round.radius / round.growth));
      return Math.abs(steepness - Math.abs(round.growth)) < ALIKE &&
        isNear(dot(sub(top, flat.origin), flat.axis), 0)
        ? { kind: "plane", origin: round.origin, axis: unit(cross(round.axis, flat.axis)) }
        : null;
    }) ??
    find("torus", "plane", (ring, flat) =>
      isAlongside(ring.axis, flat.axis) &&
      isNear(Math.abs(dot(sub(ring.origin, flat.origin), flat.axis)), ring.tube) &&
      ring.radius > EXACT
        ? { kind: "cylinder", origin: ring.origin, axis: ring.axis, radius: ring.radius }
        : null,
    ) ??
    find("torus", "cylinder", (ring, round) => {
      const away = offAxis(ring.origin, round);
      const isAlong =
        isSquare(ring.axis, round.axis) &&
        isNear(ring.tube, round.radius) &&
        isNear(away, ring.radius) &&
        isNear(dot(sub(ring.origin, round.origin), ring.axis), 0);
      const isAround =
        isAlongside(ring.axis, round.axis) &&
        isNear(away, 0) &&
        (isNear(round.radius, ring.radius + ring.tube) ||
          isNear(round.radius, Math.abs(ring.radius - ring.tube)));
      return isAlong || isAround ? { kind: "plane", origin: ring.origin, axis: round.axis } : null;
    }) ??
    find("sphere", "cylinder", (ball, round) =>
      isNear(ball.radius, round.radius) && isNear(offAxis(ball.origin, round), 0)
        ? { kind: "plane", origin: ball.origin, axis: round.axis }
        : null,
    ) ??
    find("sphere", "torus", (ball, ring) => {
      const across = sub(ball.origin, ring.origin);
      return isNear(ball.radius, ring.tube) &&
        isNear(dot(across, ring.axis), 0) &&
        isNear(lengthOf(across), ring.radius) &&
        ring.radius > EXACT
        ? { kind: "plane", origin: ring.origin, axis: unit(cross(ring.axis, across)) }
        : null;
    }) ??
    find("torus", "torus", (a, b) => {
      const across = sub(b.origin, a.origin);
      const apart = lengthOf(across);
      return isAlongside(a.axis, b.axis) &&
        isNear(dot(across, a.axis), 0) &&
        isNear(a.tube, b.tube) &&
        apart > EXACT &&
        (isNear(apart, a.radius + b.radius) || isNear(apart, Math.abs(a.radius - b.radius)))
        ? { kind: "plane", origin: a.origin, axis: unit(cross(a.axis, across)) }
        : null;
    })
  );
}

/** Holds a point back in directions that hardly any surface pins down. */
const DRAG = 1e-4;

/** Moves a point as little as possible to lie on all the surfaces, or null if it cannot. */
function settle(start: Point3, surfaces: ReadonlyArray<BrepSurface>, limit: number): Point3 | null {
  const guides = [...surfaces];
  surfaces.forEach((one, index) => {
    for (const other of surfaces.slice(index + 1)) {
      const seam = one === other ? null : seamBetween(one, other);
      if (seam) guides.push(seam);
    }
  });
  let point = start;
  for (let round = 0; round < 12; round += 1) {
    const rows = [
      [DRAG, 0, 0, 0],
      [0, DRAG, 0, 0],
      [0, 0, DRAG, 0],
    ];
    for (const guide of guides) {
      const { distance, normal } = offSurface(guide, point);
      for (let row = 0; row < 3; row += 1) {
        for (let column = 0; column < 3; column += 1) {
          rows[row]![column]! += normal[row]! * normal[column]!;
        }
        rows[row]![3]! -= normal[row]! * distance;
      }
    }
    const step = solve(rows);
    if (!step) return null;
    const move = Math.hypot(...step);
    point = add(point, scale(step as unknown as Point3, Math.min(1, limit / (move || 1))));
    if (!(lengthOf(sub(point, start)) <= limit)) return null;
    if (move < 1e-11) break;
  }
  return surfaces.every((surface) => Math.abs(offSurface(surface, point).distance) <= EXACT)
    ? point
    : null;
}

/** Triangles that lie in one plane next to each other. */
interface Facet {
  readonly normal: Point3;
  readonly offset: number;
  readonly middle: Point3;
  readonly vertices: ReadonlyArray<number>;
  readonly triangles: ReadonlyArray<number>;
}

function findFacets(mesh: ClosedMesh): {
  readonly facets: ReadonlyArray<Facet>;
  readonly facetOf: Int32Array;
} {
  const { points, corners, twins } = mesh;
  const count = corners.length / 3;
  const areas: Point3[] = [];
  for (let triangle = 0; triangle < count; triangle += 1) {
    const [a, b, c] = [0, 1, 2].map((side) => points[corners[triangle * 3 + side]!]!);
    areas.push(cross(sub(b!, a!), sub(c!, a!)));
  }
  const facets: Facet[] = [];
  const facetOf = new Int32Array(count).fill(-1);
  // The largest triangle knows its plane best, and slivers belong to whichever plane they are in.
  const bySize = areas.map((_, triangle) => triangle);
  bySize.sort((a, b) => lengthOf(areas[b]!) - lengthOf(areas[a]!));
  for (const first of bySize) {
    if (facetOf[first]! >= 0) continue;
    const seedNormal = unit(areas[first]!);
    const seedOffset = dot(seedNormal, points[corners[first * 3]!]!);
    const triangles = [first];
    facetOf[first] = facets.length;
    for (let at = 0; at < triangles.length; at += 1) {
      for (let side = 0; side < 3; side += 1) {
        const other = triangleOf(twins[triangles[at]! * 3 + side]!);
        if (facetOf[other]! >= 0) continue;
        const area = areas[other]!;
        const size = lengthOf(area);
        if (size > 1e-7 && dot(area, seedNormal) < size * 0.5) continue;
        const isFlat = [0, 1, 2].every((corner) => {
          const point = points[corners[other * 3 + corner]!]!;
          return Math.abs(dot(seedNormal, point) - seedOffset) <= EXACT;
        });
        if (!isFlat) continue;
        facetOf[other] = facets.length;
        triangles.push(other);
      }
    }
    const vertices = [
      ...new Set(triangles.flatMap((at) => [0, 1, 2].map((n) => corners[at * 3 + n]!))),
    ];
    const total = vertices.reduce<Point3>((sum, vertex) => add(sum, points[vertex]!), [0, 0, 0]);
    const middle = scale(total, 1 / vertices.length);
    const normal = unit(triangles.reduce<Point3>((sum, at) => add(sum, areas[at]!), [0, 0, 0]));
    facets.push({
      normal,
      offset: dot(normal, middle),
      middle,
      vertices,
      triangles,
    });
  }
  return { facets, facetOf };
}

/** The line where two facets next to each other meet. */
interface Ridge {
  readonly facets: readonly [number, number];
  readonly from: Point3;
  readonly to: Point3;
}

function findRidges(
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  facetOf: Int32Array,
): ReadonlyArray<ReadonlyArray<Ridge>> {
  const { points, corners, twins } = mesh;
  const ridges = new Map<number, { readonly pair: [number, number]; from: Point3; to: Point3 }>();
  for (let corner = 0; corner < corners.length; corner += 1) {
    const facet = facetOf[triangleOf(corner)]!;
    const other = facetOf[triangleOf(twins[corner]!)]!;
    if (facet >= other) continue;
    const from = points[corners[corner]!]!;
    const to = points[corners[nextCorner(corner)]!]!;
    const key = facet * facets.length + other;
    const known = ridges.get(key);
    if (!known) {
      ridges.set(key, { pair: [facet, other], from, to });
      continue;
    }
    for (const point of [from, to]) {
      const length = lengthOf(sub(known.to, known.from));
      if (lengthOf(sub(point, known.from)) > length) known.to = point;
      else if (lengthOf(sub(point, known.to)) > length) known.from = point;
    }
  }
  const byFacet: Ridge[][] = facets.map(() => []);
  for (const { pair, from, to } of ridges.values()) {
    const ridge: Ridge = { facets: pair, from, to };
    byFacet[pair[0]]!.push(ridge);
    byFacet[pair[1]]!.push(ridge);
  }
  return byFacet;
}

/** Where a side of a polygon meets the next one. */
interface Joint {
  readonly to: number;
  readonly at: Point2;
  /** How far the normal turns to the next side, counterclockwise. */
  readonly turn: number;
  /** Whether the joint is at the counterclockwise end of the side. */
  readonly ahead: boolean;
}

interface Circle {
  readonly center: Point2;
  readonly radius: number;
}

interface Arc extends Circle {
  readonly sides: ReadonlyArray<number>;
  /** 1 when the outside is away from the middle, -1 when it is a hole. */
  readonly bulge: 1 | -1;
}

function circleThrough(points: ReadonlyArray<Point2>): Circle | null {
  const middle: Point2 = [
    points.reduce((sum, [x]) => sum + x, 0) / points.length,
    points.reduce((sum, [, y]) => sum + y, 0) / points.length,
  ];
  const rows = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  for (const point of points) {
    const terms = [point[0] - middle[0], point[1] - middle[1], 1];
    const square = terms[0]! ** 2 + terms[1]! ** 2;
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        rows[row]![column]! += terms[row]! * terms[column]!;
      }
      rows[row]![3]! += terms[row]! * square;
    }
  }
  const found = solve(rows);
  if (!found) return null;
  const [x, y] = [found[0]! / 2, found[1]! / 2];
  const radius = Math.sqrt(found[2]! + x * x + y * y);
  return radius < 5_000 ? { center: [middle[0] + x, middle[1] + y], radius } : null;
}

/** A side of a finer polygon than this is part of something round. */
const ROUND_STEP = (30.5 * Math.PI) / 180;
/** Two sides may turn a corner this coarsely, if they run on smoothly into what comes next. */
const COARSE_STEP = (46.5 * Math.PI) / 180;

/** Finds the sides of a polygon that stand for parts of circles. */
function findArcs(options: {
  readonly sides: Iterable<number>;
  readonly jointsOf: (side: number) => ReadonlyArray<Joint>;
  readonly fits: (side: number, circle: Circle, bulge: 1 | -1) => boolean;
}): Arc[] {
  const { jointsOf, fits } = options;
  const isOn = ({ center, radius }: Circle, [x, y]: Point2) =>
    Math.abs(Math.hypot(x - center[0], y - center[1]) - radius) <= EXACT * 2;
  const bulgeAt = (joint: Joint) => (joint.turn > 0 === joint.ahead ? 1 : -1);

  const grow = (seed: number, start: Circle, bulge: 1 | -1) => {
    let circle = start;
    // Each side, with how far the outline turned to get to it.
    const sides = new Map([[seed, 0]]);
    const points: Point2[] = [];
    const ends: Array<{ readonly side: number; readonly turn: number }> = [];
    for (const side of sides.keys()) {
      for (const joint of jointsOf(side)) {
        if (bulgeAt(joint) !== bulge || !isOn(circle, joint.at)) continue;
        if (!points.some(([x, y]) => Math.hypot(x - joint.at[0], y - joint.at[1]) < 1e-3)) {
          points.push(joint.at);
          if (points.length > 3) circle = circleThrough(points) ?? circle;
        }
        if (sides.has(joint.to)) continue;
        if (Math.abs(joint.turn) <= COARSE_STEP && fits(joint.to, circle, bulge)) {
          sides.set(joint.to, Math.abs(joint.turn));
        } else {
          ends.push({ side, turn: Math.abs(joint.turn) });
        }
      }
    }
    // Half the angle that a side takes up, or nothing when something cut it short.
    const halves = new Map(
      Array.from(sides.keys(), (side) => {
        const own = jointsOf(side)
          .filter((joint) => bulgeAt(joint) === bulge && isOn(circle, joint.at))
          .map((joint) => joint.at);
        const width = Math.max(
          0,
          ...own.flatMap((a) => own.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]))),
        );
        return [side, Math.asin(Math.min(1, width / (2 * circle.radius)))];
      }),
    );
    const [widest = 0, second = 0] = [...halves.values()].sort((a, b) => b - a);
    const isTurn = (turn: number, wanted: number) =>
      wanted > 0 && Math.abs(turn - wanted) <= wanted * 0.05 + 0.002;
    const smoothEnds = ends.filter(({ side, turn }) => isTurn(turn, halves.get(side)!)).length;
    // Any straight side between two equal corners is on some circle, but it has no equal next to it.
    const hasEqual = second > widest * 0.998;
    // What cut a side short also took away the side after it.
    const isLast = (side: number) =>
      jointsOf(side).filter(
        (joint) => bulgeAt(joint) === bulge && Math.abs(joint.turn) <= COARSE_STEP,
      ).length < 2;
    const cuts = Array.from(sides).filter(
      ([side, turn]) => halves.get(side) === 0 && isTurn(turn, widest * 2) && isLast(side),
    ).length;
    const isKnown = hasEqual || smoothEnds >= (cuts > 0 ? 1 : 2);
    const signs = points.length - 3 + smoothEnds + (isKnown ? cuts : 0);
    // The walls of a box with cut corners are on a circle too, but nobody drew one that coarsely.
    const rise = circle.radius * (1 - Math.cos(widest));
    const isRound =
      sides.size > 1 &&
      isKnown &&
      rise <= 0.3 + circle.radius * 0.001 &&
      points.every((point) => isOn(circle, point)) &&
      Array.from(sides.keys()).every((side) => fits(side, circle, bulge)) &&
      (widest * 2 <= ROUND_STEP
        ? signs >= 1
        : smoothEnds >= 1 && signs >= 1 && widest * 2 <= COARSE_STEP);
    return isRound ? { ...circle, sides: [...sides.keys()], bulge } : null;
  };

  const arcs: Arc[] = [];
  const used = new Set<number>();
  for (const seed of options.sides) {
    if (used.has(seed)) continue;
    let best: Arc | null = null;
    const joints = jointsOf(seed);
    for (const ahead of joints) {
      for (const behind of joints) {
        if (!ahead.ahead || behind.ahead || bulgeAt(ahead) !== bulgeAt(behind)) continue;
        const bulge = bulgeAt(ahead);
        const beyond = [ahead, behind].flatMap((joint) =>
          jointsOf(joint.to).filter(
            (far) =>
              far.to !== seed &&
              far.ahead === joint.ahead &&
              bulgeAt(far) === bulge &&
              Math.hypot(far.at[0] - joint.at[0], far.at[1] - joint.at[1]) > 1e-3,
          ),
        );
        const guesses = beyond.map((far) => circleThrough([behind.at, ahead.at, far.at]));
        // The next side turns twice as far as this one does by itself, and a smooth end as far.
        const [turn, back] = [Math.abs(ahead.turn), Math.abs(behind.turn)];
        const half =
          Math.abs(turn - back) < turn * 0.02
            ? (turn + back) / 4
            : Math.abs(turn - back * 2) < turn * 0.02
              ? back
              : Math.abs(back - turn * 2) < back * 0.02
                ? turn
                : 0;
        if (half > 0) {
          const [x, y] = [ahead.at[0] - behind.at[0], ahead.at[1] - behind.at[1]];
          const inwards = (bulge * 0.5) / Math.tan(half);
          guesses.push({
            center: [
              (ahead.at[0] + behind.at[0]) / 2 - y * inwards,
              (ahead.at[1] + behind.at[1]) / 2 + x * inwards,
            ],
            radius: Math.hypot(x, y) / (2 * Math.sin(half)),
          });
        }
        for (const guess of guesses) {
          if (!guess || !fits(seed, guess, bulge)) continue;
          const arc = grow(seed, guess, bulge);
          if (arc && arc.sides.length > (best?.sides.length ?? 0)) best = arc;
        }
      }
    }
    if (!best) continue;
    arcs.push(best);
    for (const side of best.sides) used.add(side);
  }
  return arcs;
}

/** The parts of a closed outline that stand for arcs. Side n leads from point n to the next. */
export function arcsInOutline(outline: ReadonlyArray<Point2>): ReadonlyArray<Arc> {
  const at = (index: number) => outline[(index + outline.length) % outline.length]!;
  const headingOf = (side: number) =>
    Math.atan2(at(side + 1)[1] - at(side)[1], at(side + 1)[0] - at(side)[0]);
  return findArcs({
    sides: outline.keys(),
    jointsOf: (side) =>
      [true, false].map((ahead) => {
        const to = (side + (ahead ? 1 : -1) + outline.length) % outline.length;
        const turn = wrapAngle(headingOf(to) - headingOf(side));
        return { to, at: at(ahead ? side + 1 : side), turn, ahead };
      }),
    fits: (side, { center, radius }) =>
      [at(side), at(side + 1)].every(
        ([x, y]) => Math.hypot(x - center[0], y - center[1]) <= radius + EXACT,
      ),
  });
}

/** Facets around an axis that stand for part of a cylinder or cone. */
interface Band {
  readonly axis: Point3;
  readonly across: readonly [Point3, Point3];
  readonly center: Point2;
  /** Where along the axis the radius is given. */
  readonly height: number;
  readonly radius: number;
  readonly growth: number;
  /** The middle of its facets along the axis. */
  readonly level: number;
  readonly bulge: 1 | -1;
  readonly facets: ReadonlyArray<number>;
}

const wrapAngle = (angle: number) => angle - Math.PI * 2 * Math.round(angle / (Math.PI * 2));

function findBands(
  axis: Point3,
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  ridgesOf: ReadonlyArray<ReadonlyArray<Ridge>>,
): Band[] {
  const across = sideways(axis);
  const { points } = mesh;
  const flatten = (point: Point3): Point2 => [dot(point, across[0]), dot(point, across[1])];
  const slopes = facets.map(({ normal }) => {
    const slope = dot(normal, axis);
    return Math.abs(slope) < ALIKE ? 0 : slope;
  });
  const turnOf = facets.map(({ normal }) =>
    Math.atan2(dot(normal, across[1]), dot(normal, across[0])),
  );
  const isLinked = ({ facets: [a, b] }: Ridge) => {
    const turn = Math.abs(wrapAngle(turnOf[a]! - turnOf[b]!));
    if (Math.abs(slopes[a]!) > 0.9999 || turn > COARSE_STEP) return false;
    // A wide side of a cone is a little flatter than a narrow one.
    return Math.abs(slopes[a]! - slopes[b]!) < ALIKE + 0.4 * (1 - Math.cos(turn));
  };

  const bands: Band[] = [];
  const seen = new Uint8Array(facets.length);
  for (let first = 0; first < facets.length; first += 1) {
    if (seen[first] || !ridgesOf[first]!.some(isLinked)) continue;
    const linked = [first];
    seen[first] = 1;
    for (const facet of linked) {
      for (const ridge of ridgesOf[facet]!) {
        const other = ridge.facets[0] === facet ? ridge.facets[1] : ridge.facets[0];
        if (seen[other] || !isLinked(ridge)) continue;
        seen[other] = 1;
        linked.push(other);
      }
    }
    if (linked.length < 2) continue;

    const height =
      linked.reduce((sum, facet) => sum + dot(facets[facet]!.middle, axis), 0) / linked.length;
    // Sides next to the linked ones end an arc, so their joints count too.
    const joints = new Map<number, Joint[]>();
    const jointsOf = (facet: number) => {
      const known = joints.get(facet);
      if (known) return known;
      const own: Joint[] = [];
      const middle = flatten(facets[facet]!.middle);
      const tangent: Point2 = [-Math.sin(turnOf[facet]!), Math.cos(turnOf[facet]!)];
      for (const ridge of ridgesOf[facet]!) {
        if (!isLinked(ridge)) continue;
        const other = ridge.facets[0] === facet ? ridge.facets[1] : ridge.facets[0];
        const [low, high] = [dot(ridge.from, axis), dot(ridge.to, axis)];
        const at =
          slopes[facet] === 0 || Math.abs(high - low) < 1e-3
            ? between(ridge.from, ridge.to, 0.5)
            : between(ridge.from, ridge.to, (height - low) / (high - low));
        const spot = flatten(at);
        own.push({
          to: other,
          at: spot,
          turn: wrapAngle(turnOf[other]! - turnOf[facet]!),
          ahead: (spot[0] - middle[0]) * tangent[0] + (spot[1] - middle[1]) * tangent[1] > 0,
        });
      }
      joints.set(facet, own);
      return own;
    };
    // How far a side is from the middle at the height the joints are at.
    const reach = (facet: number, { center }: Circle, bulge: number) => {
      const { normal, offset } = facets[facet]!;
      const [x, y] = [dot(normal, across[0]), dot(normal, across[1])];
      const away = offset - slopes[facet]! * height - x * center[0] - y * center[1];
      return (bulge * away) / Math.hypot(x, y);
    };
    const growthOf = (facet: number, circle: Circle, bulge: number) => {
      const slope = slopes[facet]!;
      if (slope === 0) return 0;
      return (
        ((-bulge * slope) / Math.sqrt(1 - slope * slope)) *
        (circle.radius / reach(facet, circle, bulge))
      );
    };
    const arcs = findArcs({
      sides: linked,
      jointsOf,
      fits: (facet, circle, bulge) => {
        const near = reach(facet, circle, bulge);
        if (!(near > circle.radius * 0.9)) return false;
        const growth = growthOf(facet, circle, bulge);
        return facets[facet]!.vertices.every((vertex) => {
          const [x, y] = flatten(points[vertex]!);
          const rise = dot(points[vertex]!, axis) - height;
          const away = Math.hypot(x - circle.center[0], y - circle.center[1]);
          return away <= circle.radius + growth * rise + EXACT;
        });
      },
    });
    for (const arc of arcs) {
      const growths = arc.sides.map((facet) => growthOf(facet, arc, arc.bulge));
      const growth = growths.reduce((sum, each) => sum + each, 0) / growths.length;
      if (growths.some((each) => Math.abs(each - growth) > ALIKE * (1 + growth * growth))) continue;
      bands.push({
        axis,
        across,
        center: arc.center,
        height,
        radius: arc.radius,
        growth,
        level:
          arc.sides.reduce((sum, facet) => sum + dot(facets[facet]!.middle, axis), 0) /
          arc.sides.length,
        bulge: arc.bulge,
        facets: arc.sides,
      });
    }
  }
  return bands;
}

/** Facets that all stand for one round surface. */
interface RoundPatch {
  readonly surface: BrepSurface;
  readonly facets: ReadonlyArray<number>;
}

const onAxis = ({ axis, across, center }: Band, height: number): Point3 =>
  add(add(scale(across[0], center[0]), scale(across[1], center[1])), scale(axis, height));

function bandSurface(band: Band): BrepSurface {
  const { axis, radius, growth } = band;
  const origin = onAxis(band, band.height);
  return growth === 0
    ? { kind: "cylinder", origin, axis, radius }
    : { kind: "cone", origin, axis, radius, growth };
}

/** Joins bands around one axis whose outline is part of a circle: rounded edges and balls. */
function stackBands(
  bands: ReadonlyArray<Band>,
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  ridgesOf: ReadonlyArray<ReadonlyArray<Ridge>>,
): RoundPatch[] {
  const { points } = mesh;
  const bandOf = new Map<number, number>();
  bands.forEach((band, index) => {
    for (const facet of band.facets) bandOf.set(facet, index);
  });
  const isCoaxial = (a: Band, b: Band) =>
    a.axis === b.axis &&
    a.bulge === b.bulge &&
    Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) < EXACT * 4;

  // Sides of the outline are bands, or flat ends that are square to the axis.
  const jointsOfBand = (index: number): Joint[] => {
    const band = bands[index]!;
    const joints = new Map<number, Joint>();
    const normalOf = ({ growth, bulge }: Band) => Math.atan2(-growth * bulge, bulge);
    const turn = normalOf(band);
    for (const facet of band.facets) {
      for (const ridge of ridgesOf[facet]!) {
        const other = ridge.facets[0] === facet ? ridge.facets[1] : ridge.facets[0];
        const next = bandOf.get(other);
        if (next === index) continue;
        let at: Point2;
        let to: number;
        let nextTurn: number;
        if (next !== undefined && isCoaxial(band, bands[next]!)) {
          const neighbour = bands[next]!;
          const spread = band.growth - neighbour.growth;
          if (joints.has(next) || Math.abs(spread) < 1e-6) continue;
          const start = band.radius - band.growth * band.height;
          const nextStart = neighbour.radius - neighbour.growth * neighbour.height;
          const height = (nextStart - start) / spread;
          at = [start + band.growth * height, height];
          to = next;
          nextTurn = normalOf(neighbour);
        } else {
          const slope = dot(facets[other]!.normal, band.axis);
          to = -1 - other;
          if (Math.abs(slope) < 0.99999 || joints.has(to)) continue;
          const height = facets[other]!.offset * Math.sign(slope);
          at = [band.radius + band.growth * (height - band.height), height];
          nextTurn = (Math.sign(slope) * Math.PI) / 2;
        }
        joints.set(to, {
          to,
          at,
          turn: wrapAngle(nextTurn - turn),
          ahead: (at[1] - band.level) * band.bulge > 0,
        });
      }
    }
    return [...joints.values()];
  };

  const known = new Map<number, Joint[]>();
  const arcs = findArcs({
    sides: bands.keys(),
    jointsOf: (side) => {
      if (side < 0) return [];
      const joints = known.get(side) ?? jointsOfBand(side);
      known.set(side, joints);
      return joints;
    },
    fits: (side, { center, radius }) =>
      side >= 0 &&
      bands[side]!.facets.every((facet) =>
        facets[facet]!.vertices.every((vertex) => {
          const band = bands[side]!;
          const height = dot(points[vertex]!, band.axis);
          const away = band.radius + band.growth * (height - band.height);
          return Math.hypot(away - center[0], height - center[1]) <= radius + EXACT * 2;
        }),
      ),
  });

  const patches: RoundPatch[] = [];
  const stacked = new Set<number>();
  for (const arc of arcs) {
    if (arc.sides.length < 2) continue;
    for (const side of arc.sides) stacked.add(side);
    const band = bands[arc.sides[0]!]!;
    const [radius, height] = arc.center;
    const origin = onAxis(band, height);
    const tube = arc.radius;
    patches.push({
      surface:
        Math.abs(radius) < EXACT * 4
          ? { kind: "sphere", origin, radius: tube }
          : { kind: "torus", origin, axis: band.axis, radius, tube },
      facets: arc.sides.flatMap((side) => bands[side]!.facets),
    });
  }
  bands.forEach((band, index) => {
    if (!stacked.has(index)) patches.push({ surface: bandSurface(band), facets: band.facets });
  });
  return patches;
}

/** Finds balls whose triangles do not run in bands around an axis. */
function findBalls(
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  facetOf: Int32Array,
  ridgesOf: ReadonlyArray<ReadonlyArray<Ridge>>,
  taken: Uint8Array,
): RoundPatch[] {
  const { points, corners, twins } = mesh;
  const ballThrough = (vertices: Iterable<number>) => {
    const spots = Array.from(vertices, (vertex) => points[vertex]!);
    const middle = scale(
      spots.reduce<Point3>((sum, spot) => add(sum, spot), [0, 0, 0]),
      1 / spots.length,
    );
    const rows = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0]);
    for (const spot of spots) {
      const terms = [...sub(spot, middle), 1];
      const square = dot(sub(spot, middle), sub(spot, middle));
      for (let row = 0; row < 4; row += 1) {
        for (let column = 0; column < 4; column += 1) {
          rows[row]![column]! += terms[row]! * terms[column]!;
        }
        rows[row]![4]! += terms[row]! * square;
      }
    }
    const found = solve(rows);
    if (!found) return null;
    const center = scale([found[0]!, found[1]!, found[2]!], 0.5);
    const radius = Math.sqrt(found[3]! + dot(center, center));
    return radius < 5_000 ? { center: add(middle, center), radius } : null;
  };

  const patches: RoundPatch[] = [];
  const isBall = (facet: number) => !taken[facet] && facets[facet]!.vertices.length <= 6;
  for (let corner = 0; corner < corners.length; corner += 1) {
    if (!isBall(facetOf[triangleOf(corner)]!)) continue;
    const around = new Set<number>();
    const ring = new Set<number>([corners[corner]!]);
    let at = corner;
    let isOpen = false;
    do {
      const facet = facetOf[triangleOf(at)]!;
      isOpen ||= !isBall(facet);
      around.add(facet);
      ring.add(corners[nextCorner(at)]!);
      at = nextCorner(twins[at]!);
    } while (at !== corner);
    if (isOpen || around.size < 4) continue;
    let ball = ballThrough(ring);
    if (!ball) continue;
    const sides = new Set(around);
    const vertices = new Set(ring);
    const isOn = (vertex: number) =>
      Math.abs(lengthOf(sub(points[vertex]!, ball!.center)) - ball!.radius) <= EXACT * 2;
    if (![...ring].every(isOn)) continue;
    for (const facet of sides) {
      for (const { facets: pair } of ridgesOf[facet]!) {
        const other = pair[0] === facet ? pair[1] : pair[0];
        if (sides.has(other) || !isBall(other)) continue;
        const outside = facets[other]!.vertices;
        const turn = angleBetween(facets[other]!.normal, facets[facet]!.normal);
        if (turn > COARSE_STEP || !outside.every(isOn)) continue;
        sides.add(other);
        const before = vertices.size;
        for (const vertex of outside) vertices.add(vertex);
        if (vertices.size > before && vertices.size < 60) ball = ballThrough(vertices) ?? ball;
      }
    }
    if (sides.size < 6 || ![...vertices].every(isOn)) continue;
    for (const facet of sides) taken[facet] = 1;
    patches.push({
      surface: { kind: "sphere", origin: ball.center, radius: ball.radius },
      facets: [...sides],
    });
  }
  return patches;
}

/** The axis that most of the facets left over go around, or null when there is none. */
function findRingAxis(
  facets: ReadonlyArray<Facet>,
  ridgesOf: ReadonlyArray<ReadonlyArray<Ridge>>,
  taken: Uint8Array,
): Point3 | null {
  const votes = new Map<string, { readonly axis: Point3; count: number }>();
  let best: { readonly axis: Point3; readonly count: number } | null = null;
  facets.forEach(({ normal }, facet) => {
    if (taken[facet] || ridgesOf[facet]!.length > 8) return;
    const beside = ridgesOf[facet]!.flatMap(({ facets: [a, b] }) => {
      const other = a === facet ? b : a;
      const turn = angleBetween(normal, facets[other]!.normal);
      const isRound = !taken[other] && turn > 0.004 && turn <= COARSE_STEP;
      return isRound ? [{ step: sub(facets[other]!.normal, normal), turn }] : [];
    });
    beside.forEach((one, index) => {
      for (const other of beside.slice(index + 1)) {
        // Steps the same way on both sides of a facet are steps around an axis.
        const isEven = Math.abs(one.turn - other.turn) < one.turn * 0.02;
        if (!isEven || dot(one.step, other.step) > -0.7 * one.turn * other.turn) continue;
        const across = unit(cross(other.step, one.step));
        const lead = across.find((value) => Math.abs(value) > 1e-3) ?? 1;
        const axis = scale(across, Math.sign(lead));
        const key = axis.map((value) => Math.round(value * 1e4)).join();
        const vote = votes.get(key) ?? { axis, count: 0 };
        vote.count += 1;
        votes.set(key, vote);
        if (!best || vote.count > best.count) best = vote;
      }
    });
  });
  const found = best as { readonly axis: Point3; readonly count: number } | null;
  return found && found.count >= 6 ? found.axis : null;
}

function findRoundPatches(
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  facetOf: Int32Array,
): RoundPatch[] {
  const ridgesOf = findRidges(mesh, facets, facetOf);
  // An axis runs along ridges that are side by side, or straight out of a flat end.
  const axes: Point3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const addAxis = (direction: Point3) => {
    if (axes.some((axis) => lengthOf(cross(axis, direction)) < ALIKE)) return;
    if (axes.length < 200) axes.push(direction);
  };
  const candidates: Array<{ readonly direction: Point3; readonly length: number }> = [];
  facets.forEach(({ normal, vertices }, facet) => {
    if (vertices.length >= 8) candidates.push({ direction: normal, length: 1e3 });
    const directions = ridgesOf[facet]!.filter(({ facets: [a, b] }) => {
      const turn = angleBetween(facets[a]!.normal, facets[b]!.normal);
      return turn > 0.004 && turn <= COARSE_STEP;
    }).map(({ from, to }) => ({
      direction: unit(sub(to, from)),
      length: lengthOf(sub(to, from)),
    }));
    directions.sort((a, b) => b.length - a.length);
    const [first, ...others] = directions;
    if (!first) return;
    const isBeside = others.some(
      ({ direction }) => lengthOf(cross(direction, first.direction)) < ALIKE,
    );
    if (isBeside) candidates.push(first);
  });
  candidates.sort((a, b) => b.length - a.length);
  for (const { direction } of candidates) addAxis(direction);

  const taken = new Uint8Array(facets.length);
  const findAround = (around: ReadonlyArray<Point3>) => {
    const patches = around.flatMap((axis) =>
      stackBands(findBands(axis, mesh, facets, ridgesOf), mesh, facets, ridgesOf),
    );
    // A rounded corner also looks like thin slices of cylinders. The larger patch is the real one.
    patches.sort((a, b) => b.facets.length - a.facets.length);
    return patches.filter((patch) => {
      if (patch.facets.some((facet) => taken[facet])) return false;
      for (const facet of patch.facets) taken[facet] = 1;
      return true;
    });
  };
  const chosen = findAround(axes);
  // Rings that are turned some other way and have no flat end only show their axis themselves.
  for (let more = 0; more < 40; more += 1) {
    const axis = findRingAxis(facets, ridgesOf, taken);
    const rings = axis ? findAround([axis]) : [];
    if (rings.length === 0) break;
    chosen.push(...rings);
  }
  const found = uniteSame(
    [...chosen, ...findBalls(mesh, facets, facetOf, ridgesOf, taken)],
    facets,
  );
  const isStray = strayTest(mesh, facets, taken);
  const strays = facets.flatMap((_, facet) => (taken[facet] ? [] : [facet]));
  const adopt = (patch: RoundPatch): RoundPatch => {
    const own = strays.filter(isStray(patch));
    for (const facet of own) taken[facet] = 1;
    return own.length > 0 ? { ...patch, facets: [...patch.facets, ...own] } : patch;
  };
  const complete = found.map(adopt);
  // Of a rounded edge that is mostly hidden, the rounded corner next to it still tells the rest.
  for (const corner of complete.slice()) {
    if (corner.surface.kind !== "torus" && corner.surface.kind !== "sphere") continue;
    const slack = slackOf(corner, facets);
    for (const facet of corner.facets) {
      for (const ridge of ridgesOf[facet]!) {
        const other = ridge.facets[0] === facet ? ridge.facets[1] : ridge.facets[0];
        if (taken[other]) continue;
        const surface = cylindersBeside(corner.surface, facets[other]!, ridge).find((beside) =>
          isStray({ surface: beside, facets: [] }, slack)(other),
        );
        if (surface) complete.push(adopt({ surface, facets: [other] }));
      }
    }
  }
  return complete.flatMap((patch) => piecesOf(patch, ridgesOf));
}

const slackOf = ({ surface, facets: own }: RoundPatch, facets: ReadonlyArray<Facet>) =>
  Math.max(...own.map((facet) => Math.abs(offSurface(surface, facets[facet]!.middle).distance)));

/** 1 when the outside of the solid is on the outside of its round surface, -1 when it is a hole. */
const sideOf = ({ surface }: RoundPatch, { normal, middle }: Facet) =>
  Math.sign(dot(normal, offSurface(surface, middle).normal));

/** Points that only one surface of a kind goes through. */
function spotsOn(surface: BrepSurface): Point3[] {
  if (surface.kind === "plane") return [];
  if (surface.kind === "sphere") {
    const directions: Point3[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [-1, 0, 0],
    ];
    return directions.map((direction) => add(surface.origin, scale(direction, surface.radius)));
  }
  const [first, second] = sideways(surface.axis);
  const at = (away: number, height: number) =>
    [first, second, scale(first, -1)].map((direction) =>
      add(surface.origin, add(scale(direction, away), scale(surface.axis, height))),
    );
  if (surface.kind === "torus") {
    return [...at(surface.radius + surface.tube, 0), ...at(surface.radius, surface.tube)];
  }
  const growth = surface.kind === "cone" ? surface.growth : 0;
  return [...at(surface.radius, 0), ...at(surface.radius + growth, 1)];
}

/** Joins patches of one and the same surface, which other shapes had cut apart. */
function uniteSame(patches: ReadonlyArray<RoundPatch>, facets: ReadonlyArray<Facet>): RoundPatch[] {
  const united: RoundPatch[] = [];
  for (const patch of patches) {
    const spots = spotsOn(patch.surface);
    const side = sideOf(patch, facets[patch.facets[0]!]!);
    const same = united.findIndex(
      (other) =>
        other.surface.kind === patch.surface.kind &&
        spots.every((spot) => Math.abs(offSurface(other.surface, spot).distance) <= EXACT * 4) &&
        sideOf(other, facets[other.facets[0]!]!) === side,
    );
    if (same < 0) united.push(patch);
    else united[same] = { ...patch, facets: [...united[same]!.facets, ...patch.facets] };
  }
  return united;
}

/** The parts of a patch that hang together, so that each can be wrong by itself. */
function piecesOf(patch: RoundPatch, ridgesOf: ReadonlyArray<ReadonlyArray<Ridge>>): RoundPatch[] {
  const left = new Set(patch.facets);
  const pieces: RoundPatch[] = [];
  for (const first of left) {
    left.delete(first);
    const piece = [first];
    for (const facet of piece) {
      for (const { facets: pair } of ridgesOf[facet]!) {
        const other = pair[0] === facet ? pair[1] : pair[0];
        if (left.delete(other)) piece.push(other);
      }
    }
    pieces.push({ ...patch, facets: piece });
  }
  return pieces;
}

/** The rounded edge that runs on straight from a rounded corner, and the wall below a ring. */
function cylindersBeside(
  corner: SurfaceOf<"torus"> | SurfaceOf<"sphere">,
  { normal }: Facet,
  { from, to }: Ridge,
): ReadonlyArray<SurfaceOf<"cylinder">> {
  const { origin } = corner;
  if (corner.kind === "sphere") {
    const axis = unit(cross(normal, sub(to, from)));
    return [{ kind: "cylinder", origin, axis, radius: corner.radius }];
  }
  const { axis, radius, tube } = corner;
  const middle = sub(between(from, to, 0.5), origin);
  const outwards = unit(sub(normal, scale(axis, dot(normal, axis))));
  const isInner = dot(outwards, middle) < 0;
  const isInside = lengthOf(sub(middle, scale(axis, dot(middle, axis)))) < radius;
  return [
    {
      kind: "cylinder",
      origin: add(origin, scale(outwards, isInner ? -radius : radius)),
      axis: unit(cross(axis, outwards)),
      radius: tube,
    },
    { kind: "cylinder", origin, axis, radius: isInside ? Math.abs(radius - tube) : radius + tube },
  ];
}

/** Finds the pieces of a round surface that something else cut off from the rest. */
function strayTest({ points }: ClosedMesh, facets: ReadonlyArray<Facet>, taken: Uint8Array) {
  return (patch: RoundPatch, slack = slackOf(patch, facets)) => {
    const { surface } = patch;
    const tightest =
      surface.kind === "torus" ? surface.tube : surface.kind === "plane" ? 1 : surface.radius;
    const turn = Math.acos(Math.max(0, 1 - slack / tightest)) * 1.1 + 0.01;
    // Next to a flat face a rounded edge hardly curves away, and its chords stay on that face.
    const above = EXACT * 2 + slack ** 2 / (2 * tightest);
    // What is left of a patch may be its shallow end: a ring's facets are deeper where it is wide.
    const deepest = slack * (surface.kind === "torus" || surface.kind === "sphere" ? 2.5 : 1.5);
    const known = patch.facets[0];
    const side = known === undefined ? 1 : sideOf(patch, facets[known]!);
    return (facet: number) => {
      if (taken[facet]) return false;
      const { normal, middle, vertices } = facets[facet]!;
      const isInside = (point: Point3) => {
        const { distance } = offSurface(surface, point);
        return distance <= above && distance >= -deepest - EXACT * 2;
      };
      return (
        isInside(middle) &&
        angleBetween(scale(offSurface(surface, middle).normal, side), normal) <= turn &&
        vertices.every((vertex) => isInside(points[vertex]!))
      );
    };
  };
}

/** Where the cut through a ring may start, in radians. */
const CUTS = Array.from({ length: 26 }, (_, index) => (index * 7 * Math.PI) / 180 - 1e-3);

/** Tells apart the parts of a round surface that goes all the way around, which a face cannot. */
function splitRound(
  surface: Exclude<BrepSurface, { readonly kind: "plane" }>,
  around: ReadonlyArray<Facet>,
  ridges: ReadonlyArray<{
    readonly between: readonly [Facet, Facet];
    readonly ends: readonly [Point3, Point3];
  }>,
): (facet: Facet) => number {
  if (surface.kind === "sphere") {
    const directions = around.map(({ middle }) => unit(sub(middle, surface.origin)));
    const mean = unit(directions.reduce<Point3>((sum, at) => add(sum, at), [0, 0, 0]));
    if (directions.every((direction) => dot(direction, mean) > 0.3)) return () => 0;
    return ({ middle }) =>
      sub(middle, surface.origin).reduce(
        (label, value, side) => label + (value > 0 ? 2 ** side : 0),
        0,
      );
  }
  const [first, second] = sideways(surface.axis);
  const turnOf = ({ middle }: Facet) => {
    const from = sub(middle, surface.origin);
    return Math.atan2(dot(from, second), dot(from, first));
  };
  const riseOf = ({ normal, middle }: Facet) => {
    const from = sub(middle, surface.origin);
    const outwards = unit(sub(from, scale(surface.axis, dot(from, surface.axis))));
    return Math.atan2(dot(normal, surface.axis), dot(normal, outwards));
  };
  const isClosed = (angles: number[]) => {
    const sorted = [...angles].sort((a, b) => a - b);
    return sorted.every((angle, index) => {
      const next = index + 1 < sorted.length ? sorted[index + 1]! : sorted[0]! + Math.PI * 2;
      return next - angle < COARSE_STEP;
    });
  };
  const isRing = isClosed(around.map(turnOf));
  const isTube = surface.kind === "torus" && isClosed(around.map(riseOf));
  const isAhead = (facet: Facet, cut: number) => wrapAngle(turnOf(facet) - cut) >= 0;
  // A ring is cut straight across, where nothing else cuts into it.
  const across = ridges.filter(({ ends: [from, to] }) => {
    const beside = unit(cross(surface.axis, sub(from, surface.origin)));
    return Math.abs(dot(sub(to, surface.origin), beside)) > EXACT * 4;
  });
  const cut = isRing
    ? (CUTS.find((at) =>
        across.every(({ between: [a, b] }) => isAhead(a, at) === isAhead(b, at)),
      ) ?? CUTS[0]!)
    : 0;
  return (facet) =>
    (isRing && isAhead(facet, cut) ? 1 : 0) + (isTube && riseOf(facet) >= 0 ? 2 : 0);
}

/** The plane that cuts a round surface in two along an edge of the mesh. */
function seamAlong(surface: BrepSurface, from: Point3, to: Point3): BrepSurface | null {
  if (surface.kind === "plane") return null;
  const { origin } = surface;
  const [a, b] = [sub(from, origin), sub(to, origin)];
  if (surface.kind === "sphere") return { kind: "plane", origin, axis: unit(cross(a, b)) };
  const beside = unit(cross(surface.axis, lengthOf(a) > lengthOf(b) ? a : b));
  if (Math.abs(dot(a, beside)) + Math.abs(dot(b, beside)) <= EXACT * 4) {
    return { kind: "plane", origin, axis: beside };
  }
  return Math.abs(dot(sub(b, a), surface.axis)) <= EXACT * 4
    ? { kind: "plane", origin: from, axis: surface.axis }
    : null;
}

/** How sharply an outline may turn before the turn is a corner of its own. */
const CORNER = (47 * Math.PI) / 180;

/** Leaves out points that ended up behind the one before them when they were put in place. */
function onlyForwards(chain: ReadonlyArray<Point3>): ReadonlyArray<Point3> {
  const isBack = (point: Point3, index: number) =>
    index > 0 &&
    index + 1 < chain.length &&
    dot(sub(point, chain[index - 1]!), sub(chain[index + 1]!, point)) < 0;
  const at = chain.findIndex(isBack);
  return at < 0 ? chain : onlyForwards(chain.filter((_, index) => index !== at));
}

function fitCurve(
  steps: ReadonlyArray<Point3>,
  surfaces: readonly [BrepSurface, BrepSurface],
  limit: number,
): BrepCurve | null {
  const chain = onlyForwards(steps);
  const start = chain[0]!;
  const end = chain.at(-1)!;
  const isClosed = lengthOf(sub(end, start)) < 1e-7;
  const isOnBoth = (point: Point3) =>
    surfaces.every((surface) => Math.abs(offSurface(surface, point).distance) <= EXACT);
  const middles = chain.slice(1).map((point, index) => between(chain[index]!, point, 0.5));
  // Any three points are on a circle, so a curve has to prove itself in between.
  const isBetween = (onCurve: (point: Point3) => Point3) =>
    chain
      .slice(1)
      .every((point, index) =>
        [0.25, 0.5, 0.75].every((share) => isOnBoth(onCurve(between(chain[index]!, point, share)))),
      );

  const along = unit(sub(end, start));
  const isStraight = (point: Point3) => lengthOf(cross(sub(point, start), along)) <= EXACT;
  if (!isClosed && chain.every(isStraight) && middles.every(isOnBoth)) return { kind: "line" };

  const asCircle = (origin: Point3, axis: Point3): BrepCurve | null => {
    const center = add(origin, scale(axis, dot(sub(start, origin), axis)));
    const radius = lengthOf(sub(start, center));
    const isOn = (point: Point3) => {
      const from = sub(point, center);
      return Math.abs(dot(from, axis)) <= EXACT && Math.abs(lengthOf(from) - radius) <= EXACT;
    };
    const isRound =
      radius > 1e-4 &&
      chain.every(isOn) &&
      isBetween((point) => add(center, scale(unit(sub(point, center)), radius)));
    if (!isRound) return null;
    // The first step tells which way a circle runs, however far around it goes.
    const isAhead = dot(cross(sub(start, center), sub(middles[0]!, center)), axis) > 0;
    return { kind: "circle", center, axis: isAhead ? axis : scale(axis, -1), radius };
  };
  for (const surface of surfaces) {
    if (surface.kind === "plane" || surface.kind === "sphere") continue;
    const circle = asCircle(surface.origin, surface.axis);
    if (circle) return circle;
  }

  const dense: Point3[] = [start];
  for (const [index, middle] of middles.entries()) {
    const settled = settle(middle, surfaces, limit);
    if (!settled) return null;
    dense.push(settled, chain[index + 1]!);
  }
  const quarter = Math.round((dense.length - 1) / (isClosed ? 3 : 2));
  const [a, b, c] = [start, dense[quarter]!, isClosed ? dense[quarter * 2]! : end];
  const axis = unit(cross(sub(b, a), sub(c, b)));
  const [first, second] = sideways(axis);
  const flat = [a, b, c].map((point): Point2 => [dot(point, first), dot(point, second)]);
  const circle = circleThrough(flat);
  const round =
    circle && asCircle(add(scale(first, circle.center[0]), scale(second, circle.center[1])), axis);
  if (round) return round;
  // A flat slice of a cylinder: a slanted cut, or two rounded edges that meet in a corner.
  const slice = surfaces.find((surface) => surface.kind === "cylinder");
  const flatCut = surfaces.find((surface) => surface.kind === "plane");
  const cut = flatCut ? flatCut.axis : axis;
  const lean = slice ? dot(slice.axis, cut) : 0;
  if (slice && Math.abs(lean) > 1e-3 && Math.abs(lean) < 1 - ALIKE) {
    const facing = scale(cut, Math.sign(lean));
    const center = add(
      slice.origin,
      scale(slice.axis, dot(sub(start, slice.origin), facing) / Math.abs(lean)),
    );
    const longest = unit(sub(slice.axis, scale(facing, Math.abs(lean))));
    const widest = cross(facing, longest);
    const radii = [slice.radius / Math.abs(lean), slice.radius] as const;
    const onEllipse = (point: Point3) => {
      const from = sub(point, center);
      const inPlane = [dot(from, longest), dot(from, widest)] as const;
      const size = Math.hypot(inPlane[0] / radii[0], inPlane[1] / radii[1]);
      return add(center, add(scale(longest, inPlane[0] / size), scale(widest, inPlane[1] / size)));
    };
    if (
      chain.every((point) => lengthOf(sub(onEllipse(point), point)) <= EXACT * 2) &&
      isBetween(onEllipse)
    ) {
      const isAhead = dot(cross(sub(start, center), sub(dense[1]!, center)), facing) > 0;
      return {
        kind: "ellipse",
        center,
        axis: isAhead ? facing : scale(facing, -1),
        along: longest,
        radii,
      };
    }
  }

  let points: ReadonlyArray<Point3> = dense;
  for (let round = 0; round < 6; round += 1) {
    const crossings = points.map((point, index) => {
      const before = points[index - 1] ?? (isClosed ? points.at(-2)! : point);
      const after = points[index + 1] ?? (isClosed ? points[1]! : point);
      const onwards = unit(sub(after, before));
      const crossing = cross(
        offSurface(surfaces[0], point).normal,
        offSurface(surfaces[1], point).normal,
      );
      return lengthOf(crossing) < 1e-3
        ? null
        : scale(unit(crossing), dot(crossing, onwards) < 0 ? -1 : 1);
    });
    // Where the surfaces only touch, the curve goes on the way it bends next to that.
    const directions = crossings.map((direction, index) => {
      if (direction) return direction;
      const beside = index + 1 < points.length ? index + 1 : index - 1;
      const other = crossings[beside];
      const chord = unit(sub(points[Math.max(index, beside)]!, points[Math.min(index, beside)]!));
      return other ? sub(scale(chord, 2 * dot(chord, other)), other) : chord;
    });
    const lengths: number[] = [];
    const finer: Point3[] = [start];
    let isClose = true;
    for (let at = 1; at < points.length; at += 1) {
      const [from, to] = [points[at - 1]!, points[at]!];
      const bend = angleBetween(directions[at - 1]!, directions[at]!);
      const length = lengthOf(sub(to, from)) * (1 + (bend * bend) / 24);
      const guess = add(
        between(from, to, 0.5),
        scale(sub(directions[at - 1]!, directions[at]!), length / 8),
      );
      lengths.push(length);
      if (isOnBoth(guess)) {
        finer.push(to);
        continue;
      }
      const middle = settle(between(from, to, 0.5), surfaces, limit);
      if (!middle) return null;
      isClose = false;
      finer.push(middle, to);
    }
    if (isClose) return { kind: "spline", points, directions, lengths };
    points = finer;
  }
  return null;
}

/** Joins points that belong in one spot, or returns null when the mesh would not stay whole. */
function joinPoints(
  { points, corners }: ClosedMesh,
  pairs: ReadonlyArray<readonly [number, number]>,
  spotOf: (vertex: number) => Point3,
): ClosedMesh | null {
  const joinedTo = new Map<number, number>();
  const targetOf = (vertex: number): number => {
    const next = joinedTo.get(vertex);
    return next === undefined ? vertex : targetOf(next);
  };
  for (const [a, b] of pairs) {
    const [from, to] = [targetOf(a), targetOf(b)];
    if (from !== to) joinedTo.set(from, to);
  }
  const moved = points.slice();
  for (const target of new Set(joinedTo.values())) {
    if (!joinedTo.has(target)) moved[target] = spotOf(target);
  }
  const kept: number[] = [];
  for (let at = 0; at < corners.length; at += 3) {
    const before = [corners[at]!, corners[at + 1]!, corners[at + 2]!];
    const [a, b, c] = before.map(targetOf) as [number, number, number];
    if (a === b || b === c || c === a) continue;
    const [was, is] = [before.map((v) => points[v]!), [a, b, c].map((v) => moved[v]!)].map(
      ([p, q, r]) => cross(sub(q!, p!), sub(r!, p!)),
    );
    if (dot(was!, is!) < 0) return null;
    kept.push(a, b, c);
  }
  const joined = Uint32Array.from(kept);
  const twins = pairEdges(joined, moved.length);
  return twins && { points: moved, corners: joined, twins };
}

type Built =
  | { readonly brep: Brep }
  | { readonly misfits: ReadonlySet<RoundPatch> }
  | { readonly joined: ClosedMesh };

function buildFaces(
  mesh: ClosedMesh,
  facets: ReadonlyArray<Facet>,
  facetOf: Int32Array,
  patches: ReadonlyArray<RoundPatch>,
): Built {
  const { points, corners, twins } = mesh;
  const surfaces: Array<{
    readonly surface: BrepSurface;
    readonly patch: RoundPatch | null;
    /** How far the mesh is off the surface it stands for. */
    readonly slack: number;
  }> = facets.map(({ normal, offset, middle }) => ({
    surface: {
      kind: "plane",
      origin: sub(middle, scale(normal, dot(middle, normal) - offset)),
      axis: normal,
    },
    patch: null,
    slack: 0,
  }));
  const surfaceOf = facets.map((_, facet) => facet);
  const partOf = new Uint8Array(facets.length);
  for (const patch of patches) {
    const slack = Math.max(
      ...patch.facets.map((facet) =>
        Math.abs(offSurface(patch.surface, facets[facet]!.middle).distance),
      ),
    );
    for (const facet of patch.facets) surfaceOf[facet] = surfaces.length;
    surfaces.push({ surface: patch.surface, patch, slack });
  }

  const count = corners.length / 3;
  /** Numbers the groups of triangles that a test connects. */
  const group = (isSame: (a: number, b: number) => boolean) => {
    const groupOf = new Int32Array(count).fill(-1);
    const groups: number[][] = [];
    for (let first = 0; first < count; first += 1) {
      if (groupOf[first]! >= 0) continue;
      const members = [first];
      groupOf[first] = groups.length;
      for (const triangle of members) {
        for (let side = 0; side < 3; side += 1) {
          const other = triangleOf(twins[triangle * 3 + side]!);
          if (groupOf[other]! >= 0 || !isSame(triangle, other)) continue;
          groupOf[other] = groups.length;
          members.push(other);
        }
      }
      groups.push(members);
    }
    return { groupOf, groups };
  };
  const surfaceAt = (triangle: number) => surfaceOf[facetOf[triangle]!]!;
  for (const triangles of group((a, b) => surfaceAt(a) === surfaceAt(b)).groups) {
    const { surface } = surfaces[surfaceAt(triangles[0]!)]!;
    if (surface.kind === "plane") continue;
    const around = [...new Set(triangles.map((triangle) => facetOf[triangle]!))];
    const ridges = triangles.flatMap((triangle) =>
      [0, 1, 2].flatMap((side) => {
        const corner = triangle * 3 + side;
        const pair = [triangle, triangleOf(twins[corner]!)] as const;
        const [own, other] = pair.map((at) => facetOf[at]!) as [number, number];
        if (own >= other || surfaceOf[own] !== surfaceOf[other]) return [];
        const ends = [points[corners[corner]!]!, points[corners[nextCorner(corner)]!]!] as const;
        return [{ between: [facets[own]!, facets[other]!] as const, ends }];
      }),
    );
    const partFor = splitRound(
      surface,
      around.map((facet) => facets[facet]!),
      ridges,
    );
    for (const facet of around) partOf[facet] = partFor(facets[facet]!);
  }
  const { groupOf: faceOf, groups: faceTriangles } = group(
    (a, b) => surfaceAt(a) === surfaceAt(b) && partOf[facetOf[a]!] === partOf[facetOf[b]!],
  );

  // An outline goes around a face along the mesh edges that lead to other faces.
  const isOutline = (corner: number) =>
    faceOf[triangleOf(corner)] !== faceOf[triangleOf(twins[corner]!)];
  const outlinesAt = new Uint32Array(points.length);
  for (let corner = 0; corner < corners.length; corner += 1) {
    if (isOutline(corner)) outlinesAt[corners[corner]!]! += 1;
  }
  const followOutline = (corner: number) => {
    let next = nextCorner(corner);
    while (!isOutline(next)) next = nextCorner(twins[next]!);
    return next;
  };
  const tips = new Set<number>();
  for (const { surface, facets: around } of patches) {
    if (surface.kind !== "cone") continue;
    const tip = add(surface.origin, scale(surface.axis, -surface.radius / surface.growth));
    for (const facet of around) {
      for (const vertex of facets[facet]!.vertices) {
        if (lengthOf(sub(points[vertex]!, tip)) < EXACT * 10) tips.add(vertex);
      }
    }
  }
  const isCorner = (corner: number, next: number) => {
    const vertex = corners[next]!;
    if (outlinesAt[vertex] !== 2 || tips.has(vertex)) return true;
    const arriving = sub(points[vertex]!, points[corners[corner]!]!);
    const leaving = sub(points[corners[nextCorner(next)]!]!, points[vertex]!);
    return angleBetween(arriving, leaving) > CORNER;
  };
  const outlines: number[][] = [];
  const outlinesOf: number[][] = faceTriangles.map(() => []);
  const ends = new Uint8Array(points.length);
  const seen = new Uint8Array(corners.length);
  for (let first = 0; first < corners.length; first += 1) {
    if (seen[first] || !isOutline(first)) continue;
    const outline: number[] = [];
    let hasEnd = false;
    let lowest = first;
    for (let corner = first; !seen[corner]; corner = followOutline(corner)) {
      seen[corner] = 1;
      outline.push(corner);
      const next = followOutline(corner);
      if (corners[next]! < corners[lowest]!) lowest = next;
      if (!isCorner(corner, next)) continue;
      ends[corners[next]!] = 1;
      hasEnd = true;
    }
    // Both faces along a closed outline start it from the same vertex.
    if (!hasEnd) ends[corners[lowest]!] = 1;
    outlinesOf[faceOf[triangleOf(first)]!]!.push(outlines.length);
    outlines.push(outline);
  }

  const misfits = new Set<RoundPatch>();
  const blame = (faces: Iterable<number>) => {
    for (const face of faces) {
      const { patch } = surfaces[surfaceAt(faceTriangles[face]![0]!)]!;
      if (patch) misfits.add(patch);
    }
  };
  const facesAt = new Map<number, Set<number>>();
  const seamsAt = new Map<number, BrepSurface[]>();
  for (let corner = 0; corner < corners.length; corner += 1) {
    const vertex = corners[corner]!;
    if (!outlinesAt[vertex]) continue;
    const faces = facesAt.get(vertex) ?? new Set();
    facesAt.set(vertex, faces.add(faceOf[triangleOf(corner)]!));
    const own = surfaceAt(triangleOf(corner));
    if (!isOutline(corner) || own !== surfaceAt(triangleOf(twins[corner]!))) continue;
    const next = corners[nextCorner(corner)]!;
    const seam = seamAlong(surfaces[own]!.surface, points[vertex]!, points[next]!);
    if (!seam) continue;
    for (const end of [vertex, next]) seamsAt.set(end, [...(seamsAt.get(end) ?? []), seam]);
  }
  const settleAt = (vertex: number, faces: Iterable<number>) => {
    const start = points[vertex]!;
    const used = [...new Set(Array.from(faces, (face) => surfaceAt(faceTriangles[face]![0]!)))];
    const meeting = used.map((index) => surfaces[index]!);
    if (meeting.every(({ patch }) => !patch)) return start;
    const slack = Math.max(...meeting.map((surface) => surface.slack));
    return settle(
      start,
      [...meeting.map(({ surface }) => surface), ...(seamsAt.get(vertex) ?? [])],
      slack * 12 + 1e-3,
    );
  };
  const spots = new Map<number, Point3>();
  for (const isEnd of [1, 0]) {
    for (const [vertex, faces] of facesAt) {
      if (ends[vertex] !== isEnd) continue;
      const settled = settleAt(vertex, faces);
      if (!settled) blame(faces);
      spots.set(vertex, settled ?? points[vertex]!);
    }
    if (misfits.size > 0) return { misfits };
  }

  // Steps in the mesh that only stand for its coarseness are gone once their points are in place.
  const touching: Array<readonly [number, number]> = [];
  for (let corner = 0; corner < corners.length; corner += 1) {
    const pair = [corners[corner]!, corners[nextCorner(corner)]!] as const;
    const [from, to] = pair.map((vertex) => spots.get(vertex));
    if (from && to && lengthOf(sub(from, to)) < TOUCHING) touching.push(pair);
  }
  if (touching.length > 0) {
    const joined = joinPoints(mesh, touching, (vertex) => spots.get(vertex)!);
    if (joined) return { joined };
    for (const vertex of touching.flat()) blame(facesAt.get(vertex)!);
    if (misfits.size > 0) return { misfits };
  }

  const brepPoints: Point3[] = [];
  const pointOf = new Map<number, number>();
  for (const [vertex, spot] of spots) {
    if (!ends[vertex]) continue;
    pointOf.set(vertex, brepPoints.length);
    brepPoints.push(spot);
  }
  const edges: BrepEdge[] = [];
  const edgeAt = new Map<number, { readonly edge: number; readonly forward: boolean }>();
  const loops = outlines.map((outline) => {
    const firstEnd = outline.findIndex((corner) => ends[corners[corner]!]);
    const ordered = [...outline.slice(firstEnd), ...outline.slice(0, firstEnd)];
    const loop: Array<{ readonly edge: number; readonly forward: boolean }> = [];
    let run: number[] = [];
    for (const corner of ordered) {
      run.push(corner);
      const to = corners[nextCorner(corner)]!;
      if (!ends[to]) continue;
      const known = edgeAt.get(run[0]!);
      if (known) {
        loop.push(known);
        run = [];
        continue;
      }
      const faces = [faceOf[triangleOf(corner)]!, faceOf[triangleOf(twins[corner]!)]!] as const;
      const from = corners[run[0]!]!;
      const chain = [...run.map((at) => corners[at]!), to].map((vertex) => spots.get(vertex)!);
      const [one, other] = faces.map((face) => surfaces[surfaceAt(faceTriangles[face]![0]!)]!);
      const curve = fitCurve(
        chain,
        [one!.surface, other!.surface],
        Math.max(one!.slack, other!.slack) * 12 + 1e-3,
      );
      if (!curve) blame(faces);
      // A step that turned around on its way makes the outlines there cross themselves.
      const isTurned =
        from !== to && dot(sub(points[to]!, points[from]!), sub(chain.at(-1)!, chain[0]!)) < 0;
      if (isTurned) for (const end of [from, to]) blame(facesAt.get(end)!);
      const edge = edges.length;
      edges.push({
        start: pointOf.get(from)!,
        end: pointOf.get(to)!,
        curve: curve ?? { kind: "line" },
      });
      edgeAt.set(twins[run.at(-1)!]!, { edge, forward: false });
      loop.push({ edge, forward: true });
      run = [];
    }
    return loop;
  });
  if (misfits.size > 0) return { misfits };

  const sizes: number[] = [];
  const faces = faceTriangles.map((triangles, face): BrepFace => {
    const { surface } = surfaces[surfaceAt(triangles[0]!)]!;
    let total: Point3 = [0, 0, 0];
    let size = 0;
    let facing = 0;
    for (const triangle of triangles) {
      const [a, b, c] = [0, 1, 2].map((side) => points[corners[triangle * 3 + side]!]!);
      const area = cross(sub(b!, a!), sub(c!, a!));
      const middle = scale(add(add(a!, b!), c!), 1 / 3);
      total = add(total, scale(middle, lengthOf(area)));
      size += lengthOf(area);
      facing += dot(area, offSurface(surface, middle).normal);
    }
    const own = outlinesOf[face]!.map((index) => ({
      loop: loops[index]!,
      reach: outlineReach(outlines[index]!.map((corner) => points[corners[corner]!]!)),
    }));
    own.sort((a, b) => b.reach - a.reach);
    sizes.push(size);
    return {
      surface,
      outward: facing > 0,
      middle: scale(total, 1 / (size || 1)),
      loops: own.map(({ loop }) => loop),
    };
  });
  // Readers tell inside from outside at the first face of a solid, so that is the largest one.
  const bySize = (own: ReadonlyArray<number>) => [...own].sort((a, b) => sizes[b]! - sizes[a]!);
  const solids = findSolids(mesh, faceOf, group).map(({ faces: own, voids }) => ({
    faces: bySize(own),
    voids: voids.map(bySize),
  }));
  return { brep: { points: brepPoints, edges, faces, solids } };
}

/** An outline reaches further than the holes in it. */
function outlineReach(points: ReadonlyArray<Point3>): number {
  const sides = [0, 1, 2].map((side) => {
    const values = points.map((point) => point[side]!);
    return values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b));
  });
  return Math.hypot(...sides);
}

/** Sorts faces into solids. A shell that faces inwards is a hollow in the solid around it. */
function findSolids(
  { points, corners }: ClosedMesh,
  faceOf: Int32Array,
  group: (isSame: () => boolean) => { readonly groups: ReadonlyArray<ReadonlyArray<number>> },
): BrepSolid[] {
  const shells = group(() => true).groups.map((triangles) => {
    const cornersOf = (triangle: number) =>
      [0, 1, 2].map((side) => points[corners[triangle * 3 + side]!]!) as [Point3, Point3, Point3];
    const volume = triangles.reduce((sum, triangle) => {
      const [a, b, c] = cornersOf(triangle);
      return sum + dot(a, cross(b, c)) / 6;
    }, 0);
    return {
      triangles,
      cornersOf,
      volume,
      faces: [...new Set(triangles.map((triangle) => faceOf[triangle]!))],
    };
  });
  const bodies = shells
    .filter(({ volume }) => volume > 0)
    .map((shell) => ({ ...shell, voids: [] as number[][] }));
  bodies.sort((a, b) => a.volume - b.volume);
  for (const hollow of shells) {
    if (hollow.volume > 0) continue;
    const [spot] = hollow.cornersOf(hollow.triangles[0]!);
    // The angles that a shell's triangles take up around a point add up to nothing from outside.
    const isAround = (body: (typeof bodies)[number]) => {
      let turned = 0;
      for (const triangle of body.triangles) {
        const [a, b, c] = body.cornersOf(triangle).map((corner) => sub(corner, spot));
        const [la, lb, lc] = [lengthOf(a!), lengthOf(b!), lengthOf(c!)];
        turned += Math.atan2(
          dot(a!, cross(b!, c!)),
          la * lb * lc + dot(a!, b!) * lc + dot(b!, c!) * la + dot(c!, a!) * lb,
        );
      }
      return Math.abs(turned) > Math.PI;
    };
    bodies.find(isAround)?.voids.push(hollow.faces);
  }
  return bodies.map(({ faces, voids }) => ({ faces, voids }));
}

/**
 * Rebuilds a closed mesh as solids with flat and round faces, the way CAD programs describe them,
 * or returns null when the mesh is not closed. Facets that stand for something round become the
 * cylinder, cone, ball or rounded edge they were made from.
 */
export function meshToBrep(points: ReadonlyArray<Point3>, indices: ArrayLike<number>): Brep | null {
  let mesh = closeMesh(points, indices);
  while (mesh) {
    const { facets, facetOf } = findFacets(mesh);
    let patches = findRoundPatches(mesh, facets, facetOf);
    let built = buildFaces(mesh, facets, facetOf, patches);
    while ("misfits" in built) {
      // Whatever does not meet its neighbours stays the facets it was.
      const { misfits } = built;
      patches = patches.filter((patch) => !misfits.has(patch));
      built = buildFaces(mesh, facets, facetOf, patches);
    }
    if ("brep" in built) return built.brep;
    mesh = built.joined;
  }
  return null;
}
