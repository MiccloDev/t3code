import { resolveSpecWorldTransforms, type Build3DSpec } from "./build3d.ts";
import type { CompiledManifoldMesh } from "./build3dManifold.ts";
import { closeMesh, zUp, type Point3 } from "./build3dMesh.ts";

/** A part where it goes in a file for a printer, in millimeters with Z up. */
export interface PlacedPart {
  readonly name: string;
  readonly color: string;
  /** The middle of the part's underside. */
  readonly origin: Point3;
  /** From the origin. */
  readonly points: ReadonlyArray<Point3>;
  readonly corners: ArrayLike<number>;
}

/** Programs other than browsers want all six digits of a color, and no transparency. */
export function fullColor(color: string): string {
  const digits = color.length < 7 ? color.slice(1, 4).replaceAll(/./g, "$&$&") : color.slice(1, 7);
  return `#${digits.toUpperCase()}`;
}

/** Places the meshes of a build, each without gaps between its triangles. */
export function placeParts(
  spec: Build3DSpec,
  meshes: ReadonlyMap<string, CompiledManifoldMesh>,
): ReadonlyArray<PlacedPart> {
  const world = resolveSpecWorldTransforms(spec);
  return spec.parts.flatMap((part) => {
    const mesh = meshes.get(part.id);
    const m = world.get(part.id)?.matrix;
    if (!mesh || !m) return [];
    const { positions, indices } = mesh;
    const places = Array.from({ length: positions.length / 3 }, (_, vertex) => {
      const [x, y, z] = [0, 1, 2].map((axis) => positions[vertex * 3 + axis]!);
      const at = (row: number) => m[row]! * x! + m[row + 4]! * y! + m[row + 8]! * z! + m[row + 12]!;
      return zUp([at(0), at(1), at(2)]);
    });
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const place of places) {
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis]!, place[axis]!);
        high[axis] = Math.max(high[axis]!, place[axis]!);
      }
    }
    const origin: Point3 = [(low[0]! + high[0]!) / 2, (low[1]! + high[1]!) / 2, low[2]!];
    const points = places.map(([x, y, z]): Point3 => [x - origin[0], y - origin[1], z - origin[2]]);
    const closed = closeMesh(points, indices);
    return [
      {
        name: part.name,
        color: part.color,
        origin,
        points: closed?.points ?? points,
        corners: closed?.corners ?? indices,
      },
    ];
  });
}

const STL_HEADER_BYTES = 84;
const STL_TRIANGLE_BYTES = 50;

/** Writes all parts into one binary STL file. */
export function writeStl(parts: ReadonlyArray<PlacedPart>): Uint8Array<ArrayBuffer> {
  const triangles = parts.reduce((sum, { corners }) => sum + corners.length / 3, 0);
  const file = new DataView(new ArrayBuffer(STL_HEADER_BYTES + triangles * STL_TRIANGLE_BYTES));
  file.setUint32(STL_HEADER_BYTES - 4, triangles, true);
  let at = STL_HEADER_BYTES;
  for (const { origin, points, corners } of parts) {
    for (let corner = 0; corner < corners.length; corner += 3) {
      const [a, b, c] = [0, 1, 2].map((side) => points[corners[corner + side]!]!);
      const [ux, uy, uz] = [0, 1, 2].map((axis) => b![axis]! - a![axis]!);
      const [vx, vy, vz] = [0, 1, 2].map((axis) => c![axis]! - a![axis]!);
      const normal = [uy! * vz! - uz! * vy!, uz! * vx! - ux! * vz!, ux! * vy! - uy! * vx!];
      const size = Math.hypot(...normal) || 1;
      for (const [axis, value] of normal.entries()) {
        file.setFloat32(at + axis * 4, value / size, true);
      }
      for (const [side, point] of [a!, b!, c!].entries()) {
        for (const [axis, value] of point.entries()) {
          file.setFloat32(at + (side * 3 + axis + 3) * 4, value + origin[axis]!, true);
        }
      }
      at += STL_TRIANGLE_BYTES;
    }
  }
  return new Uint8Array(file.buffer);
}

const xmlEscapes: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const escapeXml = (text: string) =>
  text
    // XML has no way to write these.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[&<>"]/g, (letter) => xmlEscapes[letter]!);
const short = (value: number) => Math.round(value * 1e5) / 1e5;
const XML = `<?xml version="1.0" encoding="UTF-8"?>\n`;

/**
 * The files inside a 3MF archive, by path. `shift` moves all parts, as slicers measure from the
 * corner of the bed. Has no slicer settings: people keep their own, and Bambu Studio only asks
 * which filament to use for which color when a file has none.
 */
export function write3mf(
  title: string,
  parts: ReadonlyArray<PlacedPart>,
  shift: Point3 = [0, 0, 0],
): Readonly<Record<string, string>> {
  const colors = [...new Set(parts.map(({ color }) => fullColor(color)))];
  const objects = parts.map((part, index) => ({
    ...part,
    id: colors.length + index + 1,
    colorId: colors.indexOf(fullColor(part.color)) + 1,
  }));
  const model = [
    `${XML}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">`,
    `<metadata name="Title">${escapeXml(title)}</metadata>`,
    `<resources>`,
    // OrcaSlicer gives every color group its own filament and ignores all other kinds of colors.
    ...colors.map(
      (color, index) =>
        `<m:colorgroup id="${index + 1}"><m:color color="${color}"/></m:colorgroup>`,
    ),
    ...objects.flatMap(({ id, name, colorId, points, corners }) => [
      `<object id="${id}" type="model" name="${escapeXml(name)}" pid="${colorId}" pindex="0">`,
      `<mesh>`,
      `<vertices>`,
      ...points.map(([x, y, z]) => `<vertex x="${short(x)}" y="${short(y)}" z="${short(z)}"/>`),
      `</vertices>`,
      `<triangles>`,
      ...Array.from(
        { length: corners.length / 3 },
        (_, at) =>
          `<triangle v1="${corners[at * 3]}" v2="${corners[at * 3 + 1]}" v3="${corners[at * 3 + 2]}"/>`,
      ),
      `</triangles>`,
      `</mesh>`,
      `</object>`,
    ]),
    `</resources>`,
    `<build>`,
    ...objects.map(({ id, origin }) => {
      const place = origin.map((value, axis) => short(value + shift[axis]!)).join(" ");
      return `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${place}"/>`;
    }),
    `</build>`,
    `</model>`,
  ].join("\n");
  return {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
    "3D/3dmodel.model": model,
  };
}
