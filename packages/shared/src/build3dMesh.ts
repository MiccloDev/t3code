const WELD_PER_MM = 200;

export interface WeldedVertices {
  /** The number of the place each vertex is at. */
  readonly places: Uint32Array;
  /** One of the vertices at each place. */
  readonly vertexAt: Uint32Array;
}

/** Finds vertices at the same place, which meshes repeat along seams and creases. */
export function weldVertices(positions: ArrayLike<number>): WeldedVertices {
  const vertexCount = Math.floor(positions.length / 3);
  const places = new Uint32Array(vertexCount);
  const vertexAt = new Uint32Array(vertexCount);
  const gridOfPlace = new Int32Array(vertexCount * 3);
  const slots = new Int32Array(2 ** Math.ceil(Math.log2(vertexCount * 2 + 2))).fill(-1);
  const mask = slots.length - 1;
  let count = 0;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const x = Math.round(positions[vertex * 3]! * WELD_PER_MM);
    const y = Math.round(positions[vertex * 3 + 1]! * WELD_PER_MM);
    const z = Math.round(positions[vertex * 3 + 2]! * WELD_PER_MM);
    let hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    let slot = (hash ^ (hash >>> 13)) & mask;
    let place = slots[slot]!;
    while (
      place >= 0 &&
      (gridOfPlace[place * 3] !== x ||
        gridOfPlace[place * 3 + 1] !== y ||
        gridOfPlace[place * 3 + 2] !== z)
    ) {
      slot = (slot + 1) & mask;
      place = slots[slot]!;
    }
    if (place < 0) {
      place = count;
      count += 1;
      slots[slot] = place;
      vertexAt[place] = vertex;
      gridOfPlace[place * 3] = x;
      gridOfPlace[place * 3 + 1] = y;
      gridOfPlace[place * 3 + 2] = z;
    }
    places[vertex] = place;
  }
  return { places, vertexAt: vertexAt.slice(0, count) };
}

export interface JoinedTriangles {
  /** A unit normal per triangle, or zeros for one without an area. */
  readonly normals: Float64Array;
  /** Four numbers per edge: the two places it joins and the two triangles that share it. */
  readonly edges: Uint32Array;
}

/**
 * Finds the edges that triangles share. An edge that belongs to only one triangle is a seam left by
 * a cut across a flat face, so it is not listed.
 */
export function joinTriangles(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  { places, vertexAt }: WeldedVertices,
): JoinedTriangles {
  const triangleCount = Math.floor((indices?.length ?? positions.length / 3) / 3);
  const normals = new Float64Array(triangleCount * 3);
  const edges = new Uint32Array(triangleCount * 6);
  let edgeCount = 0;
  // Edges still waiting for their second triangle, by the lower of the two places they join. An edge
  // goes by the corner it starts at.
  const newestOpen = new Int32Array(vertexAt.length).fill(-1);
  const olderOpen = new Int32Array(triangleCount * 3);
  const higherPlace = new Uint32Array(triangleCount * 3);

  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const corner = triangle * 3;
    const a = indices ? indices[corner]! : corner;
    const b = indices ? indices[corner + 1]! : corner + 1;
    const c = indices ? indices[corner + 2]! : corner + 2;
    const ux = positions[b * 3]! - positions[a * 3]!;
    const uy = positions[b * 3 + 1]! - positions[a * 3 + 1]!;
    const uz = positions[b * 3 + 2]! - positions[a * 3 + 2]!;
    const vx = positions[c * 3]! - positions[a * 3]!;
    const vy = positions[c * 3 + 1]! - positions[a * 3 + 1]!;
    const vz = positions[c * 3 + 2]! - positions[a * 3 + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const doubleArea = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (doubleArea < 1e-4) continue;
    normals[corner] = nx / doubleArea;
    normals[corner + 1] = ny / doubleArea;
    normals[corner + 2] = nz / doubleArea;

    for (let side = 0; side < 3; side += 1) {
      const start = places[side === 0 ? a : side === 1 ? b : c]!;
      const end = places[side === 0 ? b : side === 1 ? c : a]!;
      if (start === end) continue;
      const low = Math.min(start, end);
      const high = Math.max(start, end);
      let newer = -1;
      let open = newestOpen[low]!;
      while (open >= 0 && higherPlace[open] !== high) {
        newer = open;
        open = olderOpen[open]!;
      }
      if (open < 0) {
        higherPlace[corner + side] = high;
        olderOpen[corner + side] = newestOpen[low]!;
        newestOpen[low] = corner + side;
        continue;
      }
      if (newer < 0) newestOpen[low] = olderOpen[open]!;
      else olderOpen[newer] = olderOpen[open]!;
      edges[edgeCount * 4] = low;
      edges[edgeCount * 4 + 1] = high;
      edges[edgeCount * 4 + 2] = Math.floor(open / 3);
      edges[edgeCount * 4 + 3] = triangle;
      edgeCount += 1;
    }
  }
  return { normals, edges: edges.slice(0, edgeCount * 4) };
}

export interface PlaneCut {
  /** Three numbers per corner: the places its edge joins, and how far along from the first it is. */
  readonly corners: ReadonlyArray<number>;
  /** Two corners per line. */
  readonly ends: ReadonlyArray<number>;
}

/** Outlines a closed mesh where it passes through height 0, given the height of each place. */
export function cutTriangles(triangles: ArrayLike<number>, heights: ArrayLike<number>): PlaneCut {
  const corners: number[] = [];
  const ends: number[] = [];
  const cornerOnEdge = new Map<number, number>();
  const cornerBetween = (from: number, to: number): number => {
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    const edge = low * heights.length + high;
    const known = cornerOnEdge.get(edge);
    if (known !== undefined) return known;
    corners.push(low, high, heights[low]! / (heights[low]! - heights[high]!));
    cornerOnEdge.set(edge, corners.length / 3 - 1);
    return corners.length / 3 - 1;
  };
  for (let at = 0; at < triangles.length; at += 3) {
    const a = triangles[at]!;
    const b = triangles[at + 1]!;
    const c = triangles[at + 2]!;
    // A place exactly on the plane counts as above it, so that every outline closes.
    const aAbove = heights[a]! >= 0;
    const bAbove = heights[b]! >= 0;
    const cAbove = heights[c]! >= 0;
    if (aAbove === bAbove && bAbove === cAbove) continue;
    if (aAbove === bAbove) ends.push(cornerBetween(c, a), cornerBetween(c, b));
    else if (aAbove === cAbove) ends.push(cornerBetween(b, a), cornerBetween(b, c));
    else ends.push(cornerBetween(a, b), cornerBetween(a, c));
  }
  return { corners, ends };
}

/** Joins lines that meet end to end. A line that comes back round ends on the point it began at. */
export function joinLines(
  ends: ReadonlyArray<number>,
  pointCount: number,
  visit: (points: ReadonlyArray<number>) => void,
): void {
  const linesAt = new Int32Array(pointCount * 2).fill(-1);
  const meeting = new Uint8Array(pointCount);
  ends.forEach((point, at) => {
    if (meeting[point]! < 2) linesAt[point * 2 + meeting[point]!] = at >> 1;
    if (meeting[point]! < 3) meeting[point]! += 1;
  });
  const used = new Uint8Array(ends.length / 2);
  const follow = (start: number, first: number) => {
    const points = [start];
    let point = start;
    let line = first;
    while (!used[line]) {
      used[line] = 1;
      point = ends[line * 2] === point ? ends[line * 2 + 1]! : ends[line * 2]!;
      points.push(point);
      if (meeting[point] !== 2) break;
      line = linesAt[point * 2] === line ? linesAt[point * 2 + 1]! : linesAt[point * 2]!;
    }
    visit(points);
  };
  ends.forEach((point, at) => {
    if (meeting[point] !== 2 && !used[at >> 1]) follow(point, at >> 1);
  });
  ends.forEach((point, at) => {
    if (!used[at >> 1]) follow(point, at >> 1);
  });
}
