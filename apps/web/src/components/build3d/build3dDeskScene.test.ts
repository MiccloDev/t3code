// @effect-diagnostics nodeBuiltinImport:off - reads the model file the app ships.
import * as NodeFS from "node:fs";
import * as THREE from "three";
import { expect, it } from "vite-plus/test";
import { findPlugSide, placeDeskProps, PROP_RADIUS } from "./build3dDeskScene";

/** Where the things on the desk stand in the model file, in millimetres. */
function readHomes(): Parameters<typeof placeDeskProps>[0] {
  const file = NodeFS.readFileSync(new URL("./desk/desk.glb", import.meta.url));
  const { nodes } = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12)));
  return new Map(
    nodes.map(
      ({ name, translation: [x, , z] = [0, 0, 0] }: { name: string; translation?: number[] }) => [
        name,
        { x: x! * 1000, z: z! * 1000 },
      ],
    ),
  );
}

it.each([
  { model: "a die", halfWidth: 6, halfDepth: 6 },
  { model: "a cassette player", halfWidth: 52, halfDepth: 30 },
  { model: "a keyboard", halfWidth: 220, halfDepth: 95 },
  { model: "a monitor stand", halfWidth: 430, halfDepth: 270 },
])("stands $model on the desk without touching anything", ({ halfWidth, halfDepth }) => {
  const homes = readHomes();
  for (const aspect of [0.5, 1.2, 1.9]) {
    const props = placeDeskProps(homes, { halfWidth, halfDepth }, aspect);
    expect(props.map(({ name }) => name)).toEqual(Object.keys(PROP_RADIUS));
    const shown = props.filter(({ visible }) => visible);
    const touching = shown.flatMap(({ name, x, z }, index) => {
      const beside = Math.max(0, Math.abs(x) - halfWidth);
      const beyond = Math.max(0, Math.abs(z) - halfDepth);
      return [
        ...(Math.hypot(beside, beyond) < PROP_RADIUS[name] ? [`${name} and the model`] : []),
        ...shown
          .slice(index + 1)
          .filter(
            (other) =>
              Math.hypot(other.x - x, other.z - z) < PROP_RADIUS[name] + PROP_RADIUS[other.name],
          )
          .map((other) => `${name} and ${other.name}`),
      ];
    });
    expect(touching).toEqual([]);
  }
});

it.each([
  {
    place: "on top, beside keys that stand higher",
    jack: [29, 110, -11, 37, 126, -2],
    out: [0, 1, 0],
  },
  { place: "just under the top", jack: [-20, 100, -4, -12, 122, 4], out: [0, 1, 0] },
  { place: "in the right side", jack: [30, 60, -4, 43, 68, 4], out: [1, 0, 0] },
  { place: "in the front", jack: [-20, 8, 2, -12, 16, 15], out: [0, 0, 1] },
])("plugs the headphones into a jack $place", ({ jack, out }) => {
  const block = ([x0, y0, z0, x1, y1, z1]: number[]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(x1! - x0!, y1! - y0!, z1! - z0!));
    mesh.position.set((x0! + x1!) / 2, (y0! + y1!) / 2, (z0! + z1!) / 2);
    mesh.updateMatrixWorld();
    return mesh;
  };
  const player = block([-44, 0, -16, 44, 124, 16]);
  const keys = block([-36, 118, -12, 20, 130, 0]);
  const antenna = block([38, 120, -9, 42, 210, -5]);
  expect(findPlugSide(block(jack), [player, keys, antenna]).out.toArray()).toEqual(out);
});
