import { weldVertices } from "@t3tools/shared/build3dMesh";
import { msg } from "gt-react";
import * as THREE from "three";
import type { BuiltPartEntry } from "./build3dGeometry";
import { layDown } from "./build3dPrintSide";
import {
  inferPartFabrication,
  type Build3DPart,
  type Build3DPartFabrication,
  type Build3DSpec,
} from "./build3dSchema";
import { clearSize, TABLE_ELEVATION, type TableShade, type ViewSize } from "./build3dTabletop";

/** The table space a part takes up lying down, in millimetres. */
export interface TrayPart {
  readonly width: number;
  readonly depth: number;
}

interface Spot {
  readonly x: number;
  readonly z: number;
}

export interface TrayPlacement extends TrayPart {
  readonly left: number;
  readonly back: number;
  /** The centre of each part, in the order the parts were given. */
  readonly spots: ReadonlyArray<Spot>;
}

interface Packing extends TrayPart {
  readonly spots: ReadonlyArray<Spot>;
}

/** Tray widths to try, in multiples of a square that would hold the parts. */
const TRAY_SHAPES = [0.8, 1, 1.2, 1.45, 1.75, 2.1, 2.6, 3.2, 4];
/** How far a tray may grow past what its parts need, to fill the view. */
const MAX_STRETCH = 1.35;

/** Packs parts into a strip `limit` wide, each as far back and then as far left as it fits. */
function packParts(parts: ReadonlyArray<TrayPart>, limit: number, gap: number): Packing {
  // The front of what is packed so far: steps from left to right, each reaching to the next one.
  let steps = [{ x: 0, z: 0 }];
  let width = 0;
  let depth = 0;
  const spots: Spot[] = [];
  const largestFirst = parts
    .map((part, index) => ({ ...part, index }))
    .toSorted((a, b) => b.depth - a.depth || b.width - a.width);
  for (const part of largestFirst) {
    const across = part.width + gap;
    const spot = steps
      .filter((step) => step.x === 0 || step.x + part.width <= limit)
      .map((step) => ({
        x: step.x,
        z: Math.max(
          ...steps
            .filter(
              (other, i) => other.x < step.x + across && (steps[i + 1]?.x ?? Infinity) > step.x,
            )
            .map((other) => other.z),
        ),
      }))
      .reduce((best, next) => (next.z < best.z ? next : best));
    const end = spot.x + across;
    const beyond = steps.findLast((step) => step.x <= end)!;
    steps = [
      ...steps.filter((step) => step.x < spot.x),
      { x: spot.x, z: spot.z + part.depth + gap },
      { x: end, z: beyond.z },
      ...steps.filter((step) => step.x > end),
    ];
    width = Math.max(width, spot.x + part.width);
    depth = Math.max(depth, spot.z + part.depth);
    spots[part.index] = { x: spot.x + part.width / 2, z: spot.z + part.depth / 2 };
  }
  return { width, depth, spots };
}

interface TrayGrid {
  readonly columnWidths: number[];
  readonly rowDepths: number[];
  readonly cells: ReadonlyArray<{
    readonly tray: number;
    readonly column: number;
    readonly row: number;
    readonly span: number;
  }>;
}

/**
 * Puts trays in a grid. Narrow trays share the left columns, deep ones share a row, and the widest
 * takes up the cells left over in the last row.
 */
function gridTrays(
  packed: ReadonlyArray<Packing>,
  columns: number,
  pad: number,
  gap: number,
): TrayGrid {
  const rows = Math.ceil(packed.length / columns);
  const spare = rows * columns - packed.length;
  const order = packed.map((_, tray) => tray).sort((a, b) => packed[a]!.width - packed[b]!.width);
  const widest = spare > 0 ? order.pop()! : null;
  const fullColumns = widest === null ? columns : columns - spare - 1;
  const columnWidths = Array.from({ length: columns }, () => 0);
  const rowDepths = Array.from({ length: rows }, () => 0);
  const cells = columnWidths.flatMap((_, column) =>
    order
      .splice(0, column < fullColumns ? rows : rows - 1)
      .sort((a, b) => packed[b]!.depth - packed[a]!.depth)
      .map((tray, row) => ({ tray, column, row, span: 1 })),
  );
  for (const { tray, column, row } of cells) {
    columnWidths[column] = Math.max(columnWidths[column]!, packed[tray]!.width + pad * 2);
    rowDepths[row] = Math.max(rowDepths[row]!, packed[tray]!.depth + pad * 2);
  }
  if (widest !== null) {
    const span = spare + 1;
    const has = sum(columnWidths.slice(fullColumns)) + spare * gap;
    const more = Math.max(0, packed[widest]!.width + pad * 2 - has) / span;
    for (let column = fullColumns; column < columns; column += 1) columnWidths[column]! += more;
    rowDepths[rows - 1] = Math.max(rowDepths[rows - 1]!, packed[widest]!.depth + pad * 2);
    cells.push({ tray: widest, column: fullColumns, row: rows - 1, span });
  }
  return { columnWidths, rowDepths, cells };
}

function sum(values: ReadonlyArray<number>): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Arranges trays so their parts show as large as possible in a view that sees `aspect` times as
 * much table across as it does front to back.
 */
export function layoutTrays(
  trays: ReadonlyArray<ReadonlyArray<TrayPart>>,
  aspect: number,
): ReadonlyArray<TrayPlacement> {
  const areaOf = (parts: ReadonlyArray<TrayPart>) =>
    sum(parts.map((part) => part.width * part.depth));
  const unit = Math.sqrt(sum(trays.map(areaOf)));
  const partGap = unit * 0.045;
  const pad = unit * 0.06;
  const columnGap = unit * 0.075;
  const rowGap = unit * 0.13;

  const shapes = trays.map((parts) => {
    const square = Math.sqrt(areaOf(parts));
    return TRAY_SHAPES.map((shape) => packParts(parts, square * shape, partGap));
  });
  const consider = (shape: ReadonlyArray<number>, columns: number) => {
    const grid = gridTrays(
      shape.map((option, tray) => shapes[tray]![option]!),
      columns,
      pad,
      columnGap,
    );
    const width = sum(grid.columnWidths) + (grid.columnWidths.length - 1) * columnGap;
    const depth = sum(grid.rowDepths) + (grid.rowDepths.length - 1) * rowGap;
    return { shape, columns, grid, width, depth, scale: Math.min(aspect / width, 1 / depth) };
  };

  // Start with every tray in the same proportions, then reshape one at a time while it helps.
  let best = consider(
    trays.map(() => 0),
    1,
  );
  const keep = (next: typeof best) => {
    if (next.scale > best.scale * 1.0001) best = next;
  };
  for (let columns = 1; columns <= trays.length; columns += 1) {
    TRAY_SHAPES.forEach((_, option) => {
      keep(
        consider(
          trays.map(() => option),
          columns,
        ),
      );
    });
  }
  for (let pass = 0; pass < 2; pass += 1) {
    trays.forEach((_, tray) => {
      TRAY_SHAPES.forEach((__, option) => {
        keep(consider(best.shape.with(tray, option), best.columns));
      });
    });
  }

  const { grid, shape } = best;
  const grow = (sizes: ReadonlyArray<number>, wanted: number, has: number) => {
    const extra = Math.min(Math.max(0, wanted - has), sum(sizes) * (MAX_STRETCH - 1));
    return sizes.map((size) => size + extra / sizes.length);
  };
  const columnWidths = grow(grid.columnWidths, best.depth * aspect, best.width);
  const rowDepths = grow(grid.rowDepths, best.width / aspect, best.depth);

  const placed: TrayPlacement[] = [];
  for (const { tray, column, row, span } of grid.cells) {
    const packing = shapes[tray]![shape[tray]!]!;
    const left = sum(columnWidths.slice(0, column)) + column * columnGap;
    const back = sum(rowDepths.slice(0, row)) + row * rowGap;
    const width = sum(columnWidths.slice(column, column + span)) + (span - 1) * columnGap;
    const depth = rowDepths[row]!;
    placed[tray] = {
      left,
      back,
      width,
      depth,
      spots: packing.spots.map(({ x, z }) => ({
        x: left + (width - packing.width) / 2 + x,
        z: back + (depth - packing.depth) / 2 + z,
      })),
    };
  }
  return placed;
}

export const FABRICATION_LABELS: Readonly<Record<Build3DPartFabrication, string>> = {
  "3d-print": msg("3D Print"),
  "laser-cut": msg("Laser Cut"),
  cnc: "CNC",
  hardware: msg("Buy / Hardware"),
  decal: msg("Decals"),
};

/** The tray a part goes in: the group its author named, or else how it is made. */
export function trayNameOf(part: Build3DPart, spec: Build3DSpec): string {
  return part.group?.trim() || inferPartFabrication(part, spec.fabrication);
}

const UP = new THREE.Vector3(0, 1, 0);
const QUARTER_TURN = Math.PI / 2;

/** The most identical pieces of one part that are laid out one by one. */
const MAX_PIECES = 24;
/** How much table stays clear behind a part, as a share of its height, so it hides less. */
const CLEAR_BEHIND = 0.4;

/** A part, or one of the identical pieces that make it up, such as one of four bolts. */
interface TrayPiece {
  readonly entry: BuiltPartEntry;
  /** The piece in the part's own space. */
  readonly box: THREE.Box3;
  /** Where the piece's vertices are in the part's mesh and edges; null when it is the whole part. */
  readonly vertices: { readonly mesh: number[]; readonly edges: number[] } | null;
}

function positionsOf(geometry: THREE.BufferGeometry): THREE.BufferAttribute {
  return geometry.getAttribute("position") as THREE.BufferAttribute;
}

/** Tells identical, separate pieces of a part from one another. */
function findPieces(entry: BuiltPartEntry): ReadonlyArray<TrayPiece> {
  const { geometry } = entry.mesh;
  const positions = positionsOf(geometry);
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const whole = [{ entry, box: geometry.boundingBox!.clone(), vertices: null }];
  if (entry.decal || geometry.getIndex() || positions.count > 60_000) return whole;

  const { places, vertexAt } = weldVertices(positions.array);
  const joined = vertexAt.map((_, place) => place);
  const rootOf = (place: number) => {
    let root = place;
    while (joined[root] !== root) root = joined[root] = joined[joined[root]!]!;
    return root;
  };
  places.forEach((place, vertex) => {
    if (vertex % 3 !== 0) joined[rootOf(place)] = rootOf(places[vertex - (vertex % 3)]!);
  });
  const pieceCount = joined.reduce((total, root, place) => total + (root === place ? 1 : 0), 0);
  if (pieceCount < 2 || pieceCount > MAX_PIECES) return whole;

  const pieces = new Map<
    number,
    { box: THREE.Box3; vertices: { mesh: number[]; edges: number[] } }
  >();
  const point = new THREE.Vector3();
  places.forEach((place, vertex) => {
    const root = rootOf(place);
    const piece = pieces.get(root) ?? {
      box: new THREE.Box3(),
      vertices: { mesh: [], edges: [] },
    };
    piece.box.expandByPoint(point.fromBufferAttribute(positions, vertex));
    piece.vertices.mesh.push(vertex);
    pieces.set(root, piece);
  });
  const found = Array.from(pieces.values(), (piece) => ({ entry, ...piece }));
  const size = found[0]!.box.getSize(new THREE.Vector3());
  const alike = found.every(({ box }, index) => {
    const other = box.getSize(new THREE.Vector3());
    return (
      other.distanceTo(size) < 0.05 + size.length() * 0.01 &&
      found.every(({ box: next }, at) => at <= index || !next.intersectsBox(box))
    );
  });
  if (!alike) return whole;
  const edges = positionsOf(entry.edges.geometry);
  for (let vertex = 0; vertex < (edges?.count ?? 0); vertex += 1) {
    point.fromBufferAttribute(edges, vertex);
    found
      .reduce((near, piece) =>
        piece.box.distanceToPoint(point) < near.box.distanceToPoint(point) ? piece : near,
      )
      .vertices.edges.push(vertex);
  }
  return found;
}

/** The box around a piece once it is turned, which can be by any angle. */
function turnedBox({ entry, vertices }: TrayPiece, turn: THREE.Quaternion): THREE.Box3 {
  const positions = positionsOf(entry.mesh.geometry);
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  const count = vertices?.mesh.length ?? positions.count;
  for (let index = 0; index < count; index += 1) {
    point.fromBufferAttribute(positions, vertices?.mesh[index] ?? index);
    box.expandByPoint(point.applyQuaternion(turn));
  }
  return box;
}

/** Turns a part the way it is made: printed parts as they print, everything else lying flat. */
function layPartFlat(
  piece: TrayPiece,
  spec: Build3DSpec,
  landscape: boolean,
): { readonly turn: THREE.Quaternion; readonly bounds: THREE.Box3 } {
  const { entry, box } = piece;
  const { part, decal, compiledMesh } = entry;
  const turn = new THREE.Quaternion();
  const { x, y, z } = box.getSize(new THREE.Vector3());
  if (inferPartFabrication(part, spec.fabrication) === "3d-print" && compiledMesh) {
    turn.copy(layDown(part, compiledMesh));
  } else if (z <= y && z <= x) {
    turn.setFromEuler(new THREE.Euler(-QUARTER_TURN, 0, 0));
  } else if (x < y && x < z) {
    turn.setFromEuler(new THREE.Euler(0, 0, QUARTER_TURN));
  }
  const bounds = turnedBox(piece, turn);
  const { x: width, z: depth } = bounds.getSize(new THREE.Vector3());
  if (!decal && width >= depth !== landscape) {
    const sideways = new THREE.Quaternion().setFromAxisAngle(UP, QUARTER_TURN);
    turn.premultiply(sideways);
    bounds.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(sideways));
  }
  return { turn, bounds };
}

/** Puts a piece where its tray wants it. Pieces of one part move apart inside its geometry. */
function placePiece(piece: TrayPiece, turn: THREE.Quaternion, at: THREE.Vector3): void {
  const { entry, vertices } = piece;
  entry.baseRotation.setFromQuaternion(turn);
  entry.group.rotation.copy(entry.baseRotation);
  if (!vertices) {
    entry.basePosition.copy(at);
    entry.group.position.copy(at);
    return;
  }
  entry.basePosition.set(0, 0, 0);
  entry.group.position.set(0, 0, 0);
  const move = at.clone().applyQuaternion(turn.clone().invert());
  for (const [object, own] of [
    [entry.mesh, vertices.mesh],
    [entry.edges, vertices.edges],
  ] as const) {
    const positions = positionsOf(object.geometry);
    const point = new THREE.Vector3();
    for (const vertex of own) {
      point.fromBufferAttribute(positions, vertex).add(move);
      positions.setXYZ(vertex, point.x, point.y, point.z);
    }
    positions.needsUpdate = true;
    object.geometry.boundingBox = null;
    object.geometry.computeBoundingSphere();
  }
  piece.box.translate(move);
}

function traySlab(
  width: number,
  depth: number,
  corner: number,
  thickness: number,
): THREE.BufferGeometry {
  const bevel = thickness * 0.3;
  const right = width / 2 - bevel;
  const front = depth / 2 - bevel;
  const shape = new THREE.Shape()
    .moveTo(-right + corner, -front)
    .lineTo(right - corner, -front)
    .absarc(right - corner, -front + corner, corner, -QUARTER_TURN, 0, false)
    .lineTo(right, front - corner)
    .absarc(right - corner, front - corner, corner, 0, QUARTER_TURN, false)
    .lineTo(-right + corner, front)
    .absarc(-right + corner, front - corner, corner, QUARTER_TURN, Math.PI, false)
    .lineTo(-right, -front + corner)
    .absarc(-right + corner, -front + corner, corner, Math.PI, Math.PI * 1.5, false);
  const slab = new THREE.ExtrudeGeometry(shape, {
    depth: thickness - bevel * 2,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 2,
    curveSegments: 10,
  });
  slab.rotateX(-QUARTER_TURN);
  slab.computeBoundingBox();
  return slab.translate(0, -slab.boundingBox!.max.y, 0);
}

export interface TrayStage {
  /** The middle of each tray's front edge, where its name goes. */
  readonly labels: ReadonlyMap<string, THREE.Vector3>;
  /** Lays everything out for a view of this size and returns the points it has to show. */
  readonly arrange: (view: ViewSize) => ReadonlyArray<THREE.Vector3>;
}

/** Sorts a model's parts into trays by how they are made. */
export function createTrayStage(
  root: THREE.Group,
  entries: ReadonlyArray<BuiltPartEntry>,
  spec: Build3DSpec,
  shade: TableShade,
): TrayStage {
  const trays = new Map<string, TrayPiece[]>();
  for (const entry of entries) {
    root.add(entry.group);
    // Cutouts can leave nothing of a part.
    if (positionsOf(entry.mesh.geometry).count === 0) continue;
    const name = trayNameOf(entry.part, spec);
    trays.set(name, [...(trays.get(name) ?? []), ...findPieces(entry)]);
  }
  const slabs = new THREE.Group();
  root.add(slabs);
  const surfaces = [
    new THREE.MeshBasicMaterial({ color: 0xccd0d1 }),
    new THREE.MeshBasicMaterial({ color: 0x8f9394 }),
  ];
  const labels = new Map<string, THREE.Vector3>();
  let arrangedFor = 0;
  let shown: ReadonlyArray<THREE.Vector3> = [];

  return {
    labels,
    arrange: (view) => {
      if (trays.size === 0) return [];
      const clear = clearSize(view);
      const aspect = (clear.width / clear.height) * Math.sin(TABLE_ELEVATION);
      // While a view is dragged to a new size, the trays only move now and then.
      if (Math.abs(aspect - arrangedFor) < arrangedFor * 0.04) return shown;
      arrangedFor = aspect;
      const laid = Array.from(trays, ([name, pieces]) => ({
        name,
        parts: pieces.map((piece) => {
          const { turn, bounds } = layPartFlat(piece, spec, aspect >= 1);
          const size = bounds.getSize(new THREE.Vector3());
          const behind = size.y * CLEAR_BEHIND;
          return { piece, turn, bounds, behind, width: size.x, depth: size.z + behind };
        }),
      }));
      const placements = layoutTrays(
        laid.map(({ parts }) => parts),
        aspect,
      );
      const corner = Math.min(
        ...placements.map(({ width, depth }) => Math.min(width, depth) * 0.12),
        Math.sqrt(sum(placements.map(({ width, depth }) => width * depth))) * 0.015,
      );
      for (const slab of slabs.children) (slab as THREE.Mesh).geometry.dispose();
      slabs.clear();
      labels.clear();
      shown = placements.flatMap(({ left, back, width, depth, spots }, tray) => {
        const slab = new THREE.Mesh(traySlab(width, depth, corner, corner * 0.24), surfaces);
        slab.position.set(left + width / 2, 0, back + depth / 2);
        slab.receiveShadow = true;
        slabs.add(slab);
        labels.set(laid[tray]!.name, new THREE.Vector3(left + width / 2, 0, back + depth));
        const corners = [
          new THREE.Vector3(left, 0, back),
          new THREE.Vector3(left + width, 0, back),
          new THREE.Vector3(left, 0, back + depth),
          new THREE.Vector3(left + width, 0, back + depth),
        ];
        for (const [index, { x, z }] of spots.entries()) {
          const { piece, turn, bounds, behind } = laid[tray]!.parts[index]!;
          const middle = bounds.getCenter(new THREE.Vector3());
          const at = new THREE.Vector3(x - middle.x, -bounds.min.y, z + behind / 2 - middle.z);
          placePiece(piece, turn, at);
          const high = bounds.translate(at);
          for (const edgeX of [high.min.x, high.max.x]) {
            corners.push(new THREE.Vector3(edgeX, high.max.y, high.min.z));
          }
        }
        return corners;
      });

      shade.bake({
        left: 0,
        back: 0,
        width: Math.max(...placements.map(({ left, width }) => left + width)),
        depth: Math.max(...placements.map(({ back, depth }) => back + depth)),
      });
      return shown;
    },
  };
}
