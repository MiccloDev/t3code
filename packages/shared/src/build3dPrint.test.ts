import { expect, it } from "vite-plus/test";
import { compileBuild3DModel } from "./build3dAssembly.ts";
import { measureMesh, pairEdges } from "./build3dMesh.ts";
import { placeParts, write3mf, writeStl } from "./build3dPrint.ts";

const round = (values: ReadonlyArray<number>) => values.map((value) => Math.round(value) + 0);

/** The objects of a 3MF model where they are placed, each with the color that slicers show. */
function read3mf(model: string) {
  const all = (text: string, pattern: RegExp) =>
    Array.from(text.matchAll(pattern), (hit) => hit.slice(1));
  const colors = new Map(
    all(model, /<m:colorgroup id="(\d+)"><m:color color="([^"]*)"\/>/g).map(([id, color]) => [
      id,
      color,
    ]),
  );
  const places = new Map(
    all(model, /<item objectid="(\d+)" transform="1 0 0 0 1 0 0 0 1 ([^"]*)"/g).map(
      ([id, place]) => [id, place!.split(" ").map(Number)] as const,
    ),
  );
  const objects =
    /<object id="(\d+)" type="model" name="([^"]*)" pid="(\d+)" pindex="0">([^]*?)<\/object>/g;
  return all(model, objects).map(([id, name, color, mesh]) => {
    const vertices = all(mesh!, /<vertex x="([^"]*)" y="([^"]*)" z="([^"]*)"/g);
    const corners = all(mesh!, /<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g);
    const positions = vertices.flatMap((at) =>
      at.map((value, axis) => Number(value) + places.get(id)![axis]!),
    );
    const indices = Uint32Array.from(corners.flat(), Number);
    const { volumeMm3, localBounds } = measureMesh(Float32Array.from(positions), indices);
    return {
      name,
      color: colors.get(color),
      isClosed: pairEdges(indices, vertices.length) !== null,
      volume: Math.round(volumeMm3),
      box: [round(localBounds.min), round(localBounds.max)],
    };
  });
}

it("places closed, colored parts in files for slicers, which have Z up", async () => {
  const cadScript = `
    const plate = cad.box([40, 4, 20]);
    const cover = cad.brep.box([40, 4, 20]).fillet(1);
    return { title: "Size <1> & 2", parts: [
      { id: "plate", name: "Plate \\"A\\"", solid: plate, pos: [0, 20, 30], rot: [0, 0, 90], color: "#fa0" },
      { id: "cover", name: "Cover", solid: cover, pos: [30, 2, 0], color: "#23262b80" },
      { id: "spare", name: "Spare", solid: plate, pos: [-50, 2, 0], color: "#ffaa00" },
    ] };
  `;
  const { spec, meshesByPartId } = await compileBuild3DModel({ kind: "cad", cadScript });
  const parts = placeParts(spec!, meshesByPartId);
  const model = write3mf(spec!.title, parts, [128, 128, 0])["3D/3dmodel.model"]!;
  expect(model).toContain(">Size &lt;1&gt; &amp; 2</metadata>");
  const objects = read3mf(model);
  const cover = objects[1]!.volume;
  expect(cover).toBeGreaterThan(3000);
  expect(objects).toEqual([
    {
      name: "Plate &quot;A&quot;",
      color: "#FFAA00",
      isClosed: true,
      volume: 3200,
      box: [
        [126, 88, 0],
        [130, 108, 40],
      ],
    },
    {
      name: "Cover",
      color: "#23262B",
      isClosed: true,
      volume: cover,
      box: [
        [138, 118, 0],
        [178, 138, 4],
      ],
    },
    {
      name: "Spare",
      color: "#FFAA00",
      isClosed: true,
      volume: 3200,
      box: [
        [58, 118, 0],
        [98, 138, 4],
      ],
    },
  ]);
  // OrcaSlicer gives every color group its own filament.
  expect(model.match(/<m:colorgroup/g)).toHaveLength(2);

  const stl = new DataView(writeStl(parts).buffer);
  const triangles = stl.getUint32(80, true);
  expect(stl.byteLength).toBe(84 + triangles * 50);
  const corners = Array.from({ length: triangles * 3 }, (_, corner) => corner);
  const positions = corners.flatMap((corner) => {
    const at = 84 + Math.floor(corner / 3) * 50 + 12 + (corner % 3) * 12;
    return [0, 4, 8].map((axis) => stl.getFloat32(at + axis, true));
  });
  const { volumeMm3, localBounds } = measureMesh(
    Float32Array.from(positions),
    Uint32Array.from(corners),
  );
  expect(volumeMm3).toBeCloseTo(3200 * 2 + cover, -1);
  expect([localBounds.min, localBounds.max].map(round)).toEqual([
    [-70, -40, 0],
    [50, 10, 40],
  ]);
});
