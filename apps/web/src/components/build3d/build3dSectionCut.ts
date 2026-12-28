import { cutTriangles, joinLines, weldVertices } from "@t3tools/shared/build3dMesh";
import * as THREE from "three";
import type { BuiltPartEntry } from "./build3dGeometry";
import { getSectionCutHatchTexture } from "./build3dMaterials";

const HATCH_MM = 14;

type CutPart = Pick<BuiltPartEntry, "part" | "mesh" | "baseMaterial">;

export interface SectionCut {
  readonly group: THREE.Group;
  /** Lists the part of each triangle in `userData.partIds`. */
  readonly faces: THREE.Mesh;
  /** Fills the parts where the plane goes through them, or stops doing so without a plane. */
  readonly update: (
    parts: ReadonlyArray<CutPart>,
    plane: THREE.Plane | null,
    outlineColor: number,
  ) => void;
  readonly dispose: () => void;
}

interface Triangles {
  readonly points: Float32Array;
  /** Three points per triangle. */
  readonly corners: Uint32Array;
}

const trianglesByGeometry = new WeakMap<THREE.BufferGeometry, Triangles>();

function trianglesOf(geometry: THREE.BufferGeometry): Triangles {
  const known = trianglesByGeometry.get(geometry);
  if (known) return known;
  const positions = geometry.getAttribute("position").array;
  const { places, vertexAt } = weldVertices(positions);
  const points = new Float32Array(vertexAt.length * 3);
  vertexAt.forEach((vertex, place) => {
    for (let axis = 0; axis < 3; axis += 1)
      points[place * 3 + axis] = positions[vertex * 3 + axis]!;
  });
  const index = geometry.getIndex()?.array;
  const corners = index ? Uint32Array.from(index, (vertex) => places[vertex]!) : places;
  const triangles = { points, corners };
  trianglesByGeometry.set(geometry, triangles);
  return triangles;
}

/** The closed outlines of a part where a plane goes through it, in world space. */
function outlinesOf(mesh: THREE.Mesh, plane: THREE.Plane): THREE.Vector3[][] {
  const { geometry, matrixWorld } = mesh;
  const local = plane.clone().applyMatrix4(matrixWorld.clone().invert());
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (!local.intersectsBox(geometry.boundingBox!)) return [];
  const { points, corners: triangles } = trianglesOf(geometry);
  const heights = new Float64Array(points.length / 3);
  for (let point = 0; point < heights.length; point += 1) {
    heights[point] =
      local.normal.x * points[point * 3]! +
      local.normal.y * points[point * 3 + 1]! +
      local.normal.z * points[point * 3 + 2]! +
      local.constant;
  }
  const { corners, ends } = cutTriangles(triangles, heights);
  const places: THREE.Vector3[] = [];
  const far = new THREE.Vector3();
  for (let at = 0; at < corners.length; at += 3) {
    places.push(
      new THREE.Vector3()
        .fromArray(points, corners[at]! * 3)
        .lerp(far.fromArray(points, corners[at + 1]! * 3), corners[at + 2]!)
        .applyMatrix4(matrixWorld),
    );
  }
  const outlines: THREE.Vector3[][] = [];
  joinLines(ends, places.length, (outline) => {
    // Where the plane goes through a point of the mesh, all edges at that point are cut in one place.
    const apart = outline
      .map((corner) => places[corner]!)
      .filter((place, at, all) => at > 0 && place.distanceToSquared(all[at - 1]!) > 1e-10);
    if (apart.length > 2) outlines.push(apart);
  });
  return outlines;
}

function isInside(point: THREE.Vector2, outline: ReadonlyArray<THREE.Vector2>): boolean {
  let inside = false;
  outline.forEach((to, at) => {
    const from = outline.at(at - 1)!;
    if (from.y > point.y === to.y > point.y) return;
    const x = from.x + ((point.y - from.y) * (to.x - from.x)) / (to.y - from.y);
    if (x > point.x) inside = !inside;
  });
  return inside;
}

/** The flat faces and the outlines where a plane goes through parts. */
export function cutParts(
  parts: ReadonlyArray<CutPart>,
  plane: THREE.Plane,
): {
  readonly faces: THREE.BufferGeometry;
  readonly outlines: THREE.BufferGeometry;
  /** The part that each triangle of the faces belongs to. */
  readonly partIds: ReadonlyArray<string>;
} {
  const { x: nx, y: ny, z: nz } = plane.normal;
  const alongX = Math.abs(nx) > Math.max(Math.abs(ny), Math.abs(nz));
  const alongY = !alongX && Math.abs(ny) > Math.abs(nz);
  const flatten = (point: THREE.Vector3) =>
    new THREE.Vector2(alongX ? point.z : point.x, alongX || !alongY ? point.y : point.z);
  // Seen with the flattened axes to the right and up, z faces the reader but x and y face away.
  const facesReader = (alongX ? nx : alongY ? ny : -nz) > 0;

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const triangles: number[] = [];
  const partIds: string[] = [];
  const lines: number[] = [];
  const color = new THREE.Color();
  for (const { part, mesh, baseMaterial } of parts) {
    const outlines = outlinesOf(mesh, plane);
    if (outlines.length === 0) continue;
    const flat = outlines.map((outline) => outline.map(flatten));
    const surrounding = flat.map((outline) =>
      flat.flatMap((other, at) => (other !== outline && isInside(outline[0]!, other) ? [at] : [])),
    );
    color.copy(baseMaterial.color).multiplyScalar(0.84);
    flat.forEach((outline, at) => {
      // Every second outline inwards is the edge of a hole.
      if (surrounding[at]!.length % 2 === 1) return;
      const holes = flat.flatMap((_, hole) =>
        surrounding[hole]!.length === surrounding[at]!.length + 1 && surrounding[hole]!.includes(at)
          ? [hole]
          : [],
      );
      const first = positions.length / 3;
      const flatCorners = [at, ...holes].flatMap((ring) => flat[ring]!);
      for (const corner of [at, ...holes].flatMap((ring) => outlines[ring]!)) {
        positions.push(corner.x, corner.y, corner.z);
      }
      for (const { x, y } of flatCorners) {
        uvs.push(x / HATCH_MM, y / HATCH_MM);
        colors.push(color.r, color.g, color.b);
      }
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(
        outline,
        holes.map((hole) => flat[hole]!),
      ) as Array<[number, number, number]>) {
        const turnsLeft =
          THREE.ShapeUtils.area([flatCorners[a]!, flatCorners[b]!, flatCorners[c]!]) > 0;
        if (turnsLeft === facesReader) triangles.push(first + a, first + b, first + c);
        else triangles.push(first + a, first + c, first + b);
        partIds.push(part.id);
      }
    });
    for (const outline of outlines) {
      outline.forEach((to, at) => {
        const from = outline.at(at - 1)!;
        lines.push(from.x, from.y, from.z, to.x, to.y, to.z);
      });
    }
  }

  const faces = new THREE.BufferGeometry();
  faces.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  faces.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  faces.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const normals = new Float32Array(positions.length);
  for (let at = 0; at < normals.length; at += 3) normals.set([-nx, -ny, -nz], at);
  faces.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  faces.setIndex(triangles);
  const outlineGeometry = new THREE.BufferGeometry();
  outlineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
  return { faces, outlines: outlineGeometry, partIds };
}

export function createSectionCut(): SectionCut {
  const group = new THREE.Group();
  group.visible = false;
  const faces = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshStandardMaterial({
      map: getSectionCutHatchTexture(),
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.08,
      envMapIntensity: 0.65,
    }),
  );
  faces.receiveShadow = true;
  const outlines = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ transparent: true, opacity: 0.8 }),
  );
  group.add(faces, outlines);
  const show = (parts: ReadonlyArray<CutPart>, plane: THREE.Plane) => {
    const cut = cutParts(parts, plane);
    faces.geometry.dispose();
    faces.geometry = cut.faces;
    faces.userData.partIds = cut.partIds;
    outlines.geometry.dispose();
    outlines.geometry = cut.outlines;
  };
  return {
    group,
    faces,
    update: (parts, plane, outlineColor) => {
      if (plane || group.visible) show(plane ? parts : [], plane ?? new THREE.Plane());
      group.visible = plane !== null;
      outlines.material.color.setHex(outlineColor);
    },
    dispose: () => {
      for (const { geometry, material } of [faces, outlines]) {
        geometry.dispose();
        material.dispose();
      }
    },
  };
}
