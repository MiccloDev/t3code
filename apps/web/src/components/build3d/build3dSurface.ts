import { joinTriangles, weldVertices } from "@t3tools/shared/build3dMesh";

const CREASE_COS = Math.cos((38 * Math.PI) / 180);
/** Shorter edges only show how finely a small curve was divided. */
const MIN_EDGE_MM = 0.4;

export interface CreasedSurface {
  /** Three corners per triangle. */
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** Two ends per line. */
  readonly edges: Float32Array;
}

/** Shades a mesh smoothly except where it creases, and outlines the creases. */
export function creaseSurface(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
): CreasedSurface {
  const welded = weldVertices(positions);
  const { places, vertexAt } = welded;
  const { normals: faceNormals, edges: joined } = joinTriangles(positions, indices, welded);
  const cornerCount = faceNormals.length;

  const edges: number[] = [];
  for (let edge = 0; edge < joined.length; edge += 4) {
    const one = joined[edge + 2]! * 3;
    const other = joined[edge + 3]! * 3;
    const bend =
      faceNormals[one]! * faceNormals[other]! +
      faceNormals[one + 1]! * faceNormals[other + 1]! +
      faceNormals[one + 2]! * faceNormals[other + 2]!;
    if (bend >= CREASE_COS) continue;
    const from = vertexAt[joined[edge]!]! * 3;
    const to = vertexAt[joined[edge + 1]!]! * 3;
    const length = Math.hypot(
      positions[to]! - positions[from]!,
      positions[to + 1]! - positions[from + 1]!,
      positions[to + 2]! - positions[from + 2]!,
    );
    if (length < MIN_EDGE_MM) continue;
    edges.push(positions[from]!, positions[from + 1]!, positions[from + 2]!);
    edges.push(positions[to]!, positions[to + 1]!, positions[to + 2]!);
  }

  const corners = new Float32Array(cornerCount * 3);
  const placeOfCorner = new Uint32Array(cornerCount);
  const facesAtPlace = new Uint32Array(vertexAt.length + 1);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const vertex = indices ? indices[corner]! : corner;
    corners[corner * 3] = positions[vertex * 3]!;
    corners[corner * 3 + 1] = positions[vertex * 3 + 1]!;
    corners[corner * 3 + 2] = positions[vertex * 3 + 2]!;
    const place = places[vertex]!;
    placeOfCorner[corner] = place;
    facesAtPlace[place + 1]! += 1;
  }
  for (let place = 0; place < vertexAt.length; place += 1) {
    facesAtPlace[place + 1]! += facesAtPlace[place]!;
  }
  const filled = facesAtPlace.slice();
  const faces = new Uint32Array(cornerCount);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const place = placeOfCorner[corner]!;
    faces[filled[place]!] = corner - (corner % 3);
    filled[place]! += 1;
  }

  const normals = new Float32Array(cornerCount * 3);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const face = corner - (corner % 3);
    const place = placeOfCorner[corner]!;
    const fx = faceNormals[face]!;
    const fy = faceNormals[face + 1]!;
    const fz = faceNormals[face + 2]!;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let at = facesAtPlace[place]!; at < facesAtPlace[place + 1]!; at += 1) {
      const other = faces[at]!;
      const ox = faceNormals[other]!;
      const oy = faceNormals[other + 1]!;
      const oz = faceNormals[other + 2]!;
      if (fx * ox + fy * oy + fz * oz <= CREASE_COS) continue;
      x += ox;
      y += oy;
      z += oz;
    }
    const length = Math.sqrt(x * x + y * y + z * z) || 1;
    normals[corner * 3] = x / length;
    normals[corner * 3 + 1] = y / length;
    normals[corner * 3 + 2] = z / length;
  }
  return { positions: corners, normals, edges: new Float32Array(edges) };
}
