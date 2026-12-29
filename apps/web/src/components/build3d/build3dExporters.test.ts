import { compileBuild3DModel } from "@t3tools/shared/build3dAssembly";
import JSZip from "jszip";
import { expect, it } from "vite-plus/test";
import {
  exportPlateTo3MF,
  exportPrintablePartsZip,
  exportSinglePartToSTL,
} from "./build3dExporters";
import { DEFAULT_PRINT_OPTIONS, layoutPlates } from "./build3dPrinters";

/** A frame in the air, on two slanted feet that are attached to it. */
const FRAME_ON_FEET = `
  const foot = { name: "Foot", solid: cad.box([10, 60, 10]), rot: [20, 0, 0], parentId: "frame" };
  return { title: "Frame", fabrication: "3d-print", parts: [
    { id: "frame", name: "Frame", solid: cad.box([80, 40, 6]), pos: [0, 90, 0] },
    { ...foot, id: "left", pos: [-30, -50, 0] },
    { ...foot, id: "right", pos: [30, -50, 0] },
    { id: "screw", name: "Screw", solid: cad.cylinder(2, 8), fabrication: "hardware" },
  ] };
`;

/** The box around everything in an STL file. */
async function measureStl(file: Blob) {
  const view = new DataView(await file.arrayBuffer());
  return [0, 1, 2].map((axis) => {
    const values = Array.from({ length: view.getUint32(80, true) * 3 }, (_, corner) =>
      view.getFloat32(84 + Math.floor(corner / 3) * 50 + 12 + (corner % 3) * 12 + axis * 4, true),
    );
    return [Math.min(...values), Math.max(...values)].map((value) => Math.round(value) + 0);
  });
}

it("lays every part flat on the bed in files for printing", async () => {
  const model = await compileBuild3DModel({ kind: "cad", cadScript: FRAME_ON_FEET });
  const [spec, meshes] = [model.spec!, model.meshesByPartId];
  const frameBox = [
    [-40, 40],
    [-20, 20],
    [0, 6],
  ];
  const footBox = [
    [-5, 5],
    [-30, 30],
    [0, 10],
  ];

  const single = exportSinglePartToSTL(spec, spec.parts[1]!, meshes);
  expect([single.filename, await measureStl(single.blob)]).toEqual(["frame-foot.stl", footBox]);

  const archive = await exportPrintablePartsZip(spec, meshes, true);
  const zip = await JSZip.loadAsync(await archive.blob.arrayBuffer());
  const files = Object.values(zip.files).map(async (file) => [
    file.name,
    await measureStl(await file.async("blob")),
  ]);
  expect(await Promise.all(files)).toEqual([
    ["frame.stl", frameBox],
    ["foot.stl", footBox],
    ["foot-2.stl", footBox],
  ]);

  const [plate] = layoutPlates(spec, meshes, DEFAULT_PRINT_OPTIONS).plates;
  const { filename, blob } = await exportPlateTo3MF(plate!, meshes, [200, 100, 200]);
  expect(filename).toBe("frame-plate-1.3mf");
  const text = (await JSZip.loadAsync(await blob.arrayBuffer())).file("3D/3dmodel.model")!;
  const items = (await text.async("string")).matchAll(/ transform="1 0 0 0 1 0 0 0 1 ([^"]*)"/g);
  const places = Array.from(items, ([, place]) => place!.split(" ").map(Number));
  expect(places.map(([, , z]) => z)).toEqual([0, 0, 0]);
  const middle = [0, 1].map((axis) => {
    const sides = plate!.spec.parts.flatMap(({ id }, index) => {
      const [low, high] = (id === "frame" ? frameBox : footBox)[axis]!;
      return [places[index]![axis]! + low!, places[index]![axis]! + high!];
    });
    return (Math.min(...sides) + Math.max(...sides)) / 2;
  });
  expect(middle).toEqual([100, 50]);
});
