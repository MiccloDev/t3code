import { expect, it } from "vite-plus/test";
import { compileBuild3DModel } from "./build3dAssembly.ts";
import { exportBuild3DToDxf } from "./build3dDxf.ts";

type Pair = readonly [code: number, value: string];

/** The layers of a drawing: where each starts on the sheet, and what a laser would cut in it. */
function readDxf(text: string) {
  const lines = text.trimEnd().split("\n");
  const items: Pair[][] = [];
  for (let at = 0; at < lines.length; at += 2) {
    const pair: Pair = [Number(lines[at]), lines[at + 1]!];
    if (pair[0] === 0) items.push([pair]);
    else items.at(-1)!.push(pair);
  }
  const read = (item: ReadonlyArray<Pair>, code: number) =>
    item.find((pair) => pair[0] === code)?.[1];
  const number = (item: ReadonlyArray<Pair>, code: number) => Number(read(item, code) ?? 0);

  const layers = new Map<string, { cuts: object[]; left: number }>();
  let corners: Array<{ x: number; y: number; bend: number }> = [];
  for (const item of items) {
    const kind = read(item, 0);
    if (kind === "LAYER") layers.set(read(item, 2)!, { cuts: [], left: Infinity });
    const layer = layers.get(read(item, 8) ?? "");
    const [x, y] = [number(item, 10), number(item, 20)];
    if (kind === "CIRCLE") {
      const radius = number(item, 40);
      layer!.cuts.push({ radius });
      layer!.left = Math.min(layer!.left, x - radius);
    }
    if (kind === "POLYLINE") corners = [];
    if (kind === "VERTEX") corners.push({ x, y, bend: number(item, 42) });
    if (kind === "SEQEND") {
      let area = 0;
      for (const [index, from] of corners.entries()) {
        const to = corners[(index + 1) % corners.length]!;
        const turn = Math.atan(from.bend) * 4;
        const radius = Math.hypot(to.x - from.x, to.y - from.y) / 2 / Math.sin(turn / 2);
        area += (from.x * to.y - to.x * from.y) / 2;
        if (turn !== 0) area += (radius ** 2 * (turn - Math.sin(turn))) / 2;
        layer!.left = Math.min(layer!.left, from.x);
      }
      const arcs = corners.filter(({ bend }) => bend !== 0).length;
      layer!.cuts.push({ lines: corners.length - arcs, arcs, area: Math.round(Math.abs(area)) });
    }
  }
  return Array.from(layers, ([name, { cuts, left }]) => [name, Math.round(left), cuts]);
}

it("draws laser-cut parts side by side as true circles, arcs and lines, however they lie", async () => {
  const cadScript = `
    const plate = cad.block([0, 60], [0, 40], [0, 3], { corner: 5 }).cut(cad.rod(4, [45, 20, -1], [45, 20, 4]));
    const sheets = [
      ["Dreieck Größe", cad.extrude([[0, 0], [40, 0], [0, 30]], [0, 3])],
      ["Slot", plate.cut(cad.block([10, 30], [10, 16], [-1, 4], { corner: 3 }))],
      ["Slot", plate.rotate(35, 20, 10)],
      ["Disc", cad.rod(10, [0, 0, 0], [0, 0, 3]).cut(cad.block([7, 20], [-20, 20], [-1, 5]))],
      ["Ring", cad.rod(20, [0, 0, 0], [0, 0, 3], { bore: 12 })],
      ["Post", cad.block([0, 60], [0, 40], [0, 3]).add(cad.rod(3, [10, 10, 0], [10, 10, 30]))],
    ];
    return { parts: [
      ...sheets.map(([name, solid], at) => ({ id: "sheet-" + at, name, solid, fabrication: "laser-cut" })),
      { id: "printed", solid: cad.box([5, 5, 5]), fabrication: "3d-print" },
    ] };
  `;
  const source = { kind: "cad", cadScript } as const;
  const { spec } = await compileBuild3DModel(source);
  const { text, leftOut } = await exportBuild3DToDxf({ source, spec: spec! });
  expect(leftOut).toEqual([]);
  expect(text).toContain("$INSUNITS\n70\n4\n");
  const outline = { lines: 4, arcs: 4, area: 2379 };
  expect(readDxf(text)).toEqual([
    ["DREIECK-GROSSE", 0, [{ lines: 3, arcs: 0, area: 600 }]],
    ["SLOT", 50, [{ radius: 4 }, { lines: 2, arcs: 2, area: 112 }, outline]],
    ["SLOT-2", 120, [{ radius: 4 }, outline]],
    ["DISC", 198, [{ lines: 1, arcs: 2, area: 285 }]],
    ["RING", 225, [{ radius: 12 }, { radius: 20 }]],
    ["POST", 275, [{ lines: 4, arcs: 0, area: 2400 }]],
  ]);
});
