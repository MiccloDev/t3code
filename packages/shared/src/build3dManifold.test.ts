import { describe, expect, it } from "vite-plus/test";
import {
  compileDeclarativeSpecWithManifold,
  executeCadScriptWithManifold,
  sliceAssemblyLayerContours,
  validateCompiledBuild3D,
} from "./build3dManifold.ts";
import {
  extractBuild3DRevisions,
  parseBuild3DSpec,
  resolveSpecWorldTransforms,
} from "./build3d.ts";
import { computeAssemblyMassProperties } from "./build3dAnalysis.ts";
import { renderCompiledBuild3DPreviewHtml } from "./build3dPicture.ts";

describe("build3dManifold WASM CAD kernel", () => {
  it("makes a part again only when a parameter reaches its shape", async () => {
    const script = `
      const grip = cad.param("grip", 10, { min: 5, max: 20, step: 1 });
      const frame = cad.sketch(0, 0).hLine(40).vLine(30).hLine(-40).close()
        .hole((hole) => hole.moveTo(10, 10).hLine(grip).vLine(8).hLine(-grip).close());
      const drilled = () => cad.box([60, 10, 40]).cut(cad.cylinder(6, 20));
      return { parts: [
        { id: "base", solid: drilled(), pos: [0, 5, 0] },
        { id: "lid", solid: drilled(), pos: [0, 50 + grip, 0] },
        { id: "handle", solid: cad.box([grip, 30, 10]), pos: [0, 25, 0] },
        { id: "frame", solid: frame.extrude(4), pos: [60, 15, 0] },
      ] };`;
    const before = await executeCadScriptWithManifold(script);
    const after = await executeCadScriptWithManifold(script, { paramOverrides: { grip: 12 } });
    const parts = after.parts.map(({ part, mesh }, index) => ({
      id: part.id,
      kept: mesh === before.parts[index]!.mesh,
      volume: Math.round(mesh.volumeMm3),
      y: part.position[1],
    }));
    const drilledVolume = Math.round(before.parts[0]!.mesh.volumeMm3);
    expect(parts).toEqual([
      { id: "base", kept: true, volume: drilledVolume, y: 5 },
      { id: "lid", kept: true, volume: drilledVolume, y: 62 },
      { id: "handle", kept: false, volume: 12 * 30 * 10, y: 25 },
      { id: "frame", kept: false, volume: (40 * 30 - 12 * 8) * 4, y: 15 },
    ]);
  });

  it("compiles declarative specs with cutouts and patterns into watertight meshes with exact volume", async () => {
    const spec = parseBuild3DSpec(
      JSON.stringify({
        title: "Manifold Block",
        fabrication: "3d-print",
        parts: [
          {
            id: "plate",
            name: "Drilled Plate",
            shape: "rounded-rect",
            size: [40, 40, 10],
            cornerRadius: 6,
            bevel: 1,
            position: [0, 20, 0],
            color: "#13646a",
            cutouts: [
              {
                shape: "cylinder",
                op: "subtract",
                size: [10, 14, 10],
                position: [0, 0, 0],
                rotation: [90, 0, 0],
              },
            ],
          },
        ],
      }),
    )!;

    const result = await compileDeclarativeSpecWithManifold(spec);
    expect(result.ok).toBe(true);
    expect(result.parts).toHaveLength(1);
    const mesh = result.parts[0]!.mesh;
    expect(mesh.positions.length).toBeGreaterThan(100);
    expect(mesh.indices.length % 3).toBe(0);
    expect(mesh.volumeMm3).toBeGreaterThan(10_000);
    expect(mesh.volumeMm3).toBeLessThan(15_500);
  });

  it("builds the same solid whichever way round its outlines are listed", async () => {
    const outline = [
      [-20, -20],
      [20, -20],
      [20, 20],
      [-20, 20],
    ];
    const hole = outline.map(([x, y]) => [x! / 2, y! / 2]);
    const profile = [
      [10, 0],
      [10, 8],
      [6, 12],
    ];
    const volumes = async (turn: (points: number[][]) => number[][]) => {
      const part = { position: [0, 0, 0], color: "#13646a", size: [40, 40, 5] };
      const spec = parseBuild3DSpec(
        JSON.stringify({
          title: "Outlines",
          parts: [
            {
              ...part,
              id: "frame",
              name: "Frame",
              shape: "extrude",
              points: turn(outline),
              holes: [turn(hole)],
            },
            { ...part, id: "plate", name: "Plate", shape: "rounded-rect", holes: [turn(hole)] },
            { ...part, id: "knob", name: "Knob", shape: "lathe", profile: turn(profile) },
          ],
        }),
      )!;
      const script = `
        const draw = (sketch, points) => {
          points.forEach(([x, y], index) => (index ? sketch.lineTo(x, y) : sketch.moveTo(x, y)));
          return sketch;
        };
        const pts = ${JSON.stringify(turn(outline))};
        const hole = ${JSON.stringify(turn(hole))};
        return { title: "Outlines", parts: [
          { id: "sketch", name: "Sketch", solid: draw(cad.sketch(), pts).hole((inner) => draw(inner, hole)).extrude(5) },
          { id: "loft", name: "Loft", solid: cad.loft([{ y: 0, pts }, { y: 10, pts: hole }]) },
        ] };`;
      const built = [
        await compileDeclarativeSpecWithManifold(spec),
        await executeCadScriptWithManifold(script),
      ];
      expect(built.map((result) => result.error)).toEqual([null, null]);
      return built.flatMap((result) => result.parts.map(({ mesh }) => Math.round(mesh.volumeMm3)));
    };
    const anticlockwise = await volumes((points) => points);
    expect(anticlockwise[0]).toBe(6_000);
    expect(anticlockwise.every((volume) => volume > 0)).toBe(true);
    expect(await volumes((points) => points.toReversed())).toEqual(anticlockwise);
  });

  it("names a part whose cutouts leave nothing of it", async () => {
    const block = { shape: "box", size: [20, 20, 20], position: [0, 10, 0], color: "#13646a" };
    const spec = parseBuild3DSpec(
      JSON.stringify({
        title: "Blocks",
        parts: [
          { ...block, id: "block", name: "Block" },
          {
            ...block,
            id: "gone",
            name: "Gone",
            rotation: [0, 30, 0],
            cutouts: [{ shape: "box", size: [30, 30, 30], position: [0, 0, 0] }],
          },
        ],
      }),
    )!;
    const built = await compileDeclarativeSpecWithManifold(spec);
    const { report } = await validateCompiledBuild3D(built);
    expect(report.diagnostics).toMatchObject([
      { severity: "error", code: "empty-part", partIds: ["gone"] },
    ]);
    expect(report.ok).toBe(false);
    expect(report.summary).toMatchObject({ widthMm: 20, heightMm: 20, depthMm: 20 });
    const meshes = new Map(built.parts.map(({ part, mesh }) => [part.id, mesh]));
    expect(computeAssemblyMassProperties(spec, meshes)).toMatchObject({
      centerOfMass: [0, 10, 0],
      stable: true,
    });
  });

  it("executes programmatic t3-cad scripts with loft, sweep, gear, shell, knurl, alignBottom, exact collision check, and preview HTML", async () => {
    const script = `
      const body = cad.shell(cad.roundedBox([60, 40, 30], 5), 3, "front")
        .cut(cad.slot(18, 4, 10).move(0, 0, -14))
        .alignBottom(0);
      const inner = cad.roundedBox([40, 24, 12], 2).move(0, 20, 0);
      const knob = cad.knurledCylinder(10, 8, 12, 1.0);
      const gear = cad.gear({ teeth: 16, module: 1.5, thickness: 5, boreRadius: 3 });
      const boss = cad.screwBoss(4, 1.6, 8).alignBottom(0);
      const handle = cad.sweep([[0, 0, 0], [12, 8, 0], [12, 22, 0], [0, 28, 0]], 3);
      const grip = cad.loft([
        { y: 0, w: 30, d: 24, r: 6 },
        { y: 20, w: 36, d: 28, r: 8 },
        { y: 40, w: 26, d: 20, r: 7 },
      ]).smooth(45, 1);
      return {
        title: "Parametric CAD Test",
        fabrication: "assembly",
        parts: [
          { id: "body", name: "Shelled Housing", solid: body, color: "#efe1be", fabrication: "3d-print" },
          { id: "inner", name: "Inner Module", solid: inner, color: "#233539", fabrication: "hardware" },
          { id: "knob", name: "Knurled Knob", solid: knob, pos: [34, 20, 0], rot: [0, 0, 90], color: "#f26934", fabrication: "3d-print" },
          { id: "gear", name: "Spur Gear", solid: gear, pos: [0, 20, 12], color: "#cca052", material: "brass", fabrication: "cnc" },
          { id: "boss", name: "Screw Boss", solid: boss, pos: [-20, 4, -8], color: "#efe1be", fabrication: "3d-print" },
          { id: "handle", name: "Swept Handle", solid: handle, pos: [-34, 6, 0], color: "#13646a", fabrication: "3d-print" },
          { id: "grip", name: "Lofted Grip", solid: grip, pos: [0, 40, 0], color: "#233539", material: "rubber", fabrication: "3d-print" },
        ],
      };
    `;

    const result = await executeCadScriptWithManifold(script);
    expect(result.ok).toBe(true);
    expect(result.spec?.title).toBe("Parametric CAD Test");
    expect(result.parts).toHaveLength(7);
    for (const entry of result.parts) {
      expect(entry.mesh.volumeMm3).toBeGreaterThan(50);
      expect(entry.mesh.indices.length).toBeGreaterThan(36);
    }

    // Exact Manifold validation must NOT false-positive on inner module inside hollowed shell!
    const validation = await validateCompiledBuild3D(result);
    expect(validation.report.ok).toBe(true);
    expect(
      validation.overlaps.some((o) => o.partIds.includes("body") && o.partIds.includes("inner")),
    ).toBe(false);
    expect(validation.estimatedPlaGrams).toBeGreaterThan(5);
    expect(validation.report.summary?.minY).toBeCloseTo(0, 1);

    const title = `Radio <img src="x">`;
    const html = renderCompiledBuild3DPreviewHtml(
      { ...result, spec: { ...result.spec!, title } },
      validation,
    );
    expect(html).toContain("Radio &lt;img");
    expect(html).not.toContain("<img");
  });

  it("keeps attached parts where they were drawn when their parent is drawn away from the origin", async () => {
    const result = await executeCadScriptWithManifold(`
      const hinge = { type: "hinge", axis: [1, 0, 0], minDeg: 0, maxDeg: 90 };
      return {
        title: "Door",
        parts: [
          { id: "door", name: "Door", solid: cad.box([40, 60, 4]).move(10, 30, 20), color: "#13646a" },
          { id: "window", name: "Window", parentId: "door", solid: cad.box([20, 30, 2]).move(10, 35, 20), color: "#dff1f2" },
          { id: "knob", name: "Knob", parentId: "door", solid: cad.sphere(3), pos: [28, 30, 25], color: "#cca052" },
          { id: "flap", name: "Flap", parentId: "door", solid: cad.box([12, 8, 2]).move(10, 8, 23), color: "#13646a",
            motion: { ...hinge, pivot: [10, 12, 23], calloutPoint: [10, 5, 24] } },
        ],
      };
    `);
    expect(result.error).toBeNull();
    const world = resolveSpecWorldTransforms(
      result.spec!,
      new Map(result.parts.map(({ part, mesh }) => [part.id, mesh.localBounds])),
    );
    const centre = (id: string) => world.get(id)!.worldCenter.map((value) => Math.round(value));
    expect(centre("door")).toEqual([10, 30, 20]);
    expect(centre("window")).toEqual([10, 35, 20]);
    expect(centre("knob")).toEqual([28, 30, 25]);
    expect(centre("flap")).toEqual([10, 8, 23]);
    // Both points are given in the flap's own coordinates, so they move along with its origin.
    const { motion } = world.get("flap")!.part;
    expect(motion).toMatchObject({ pivot: [0, 4, 0], calloutPoint: [0, -3, 1] });
  });

  it("keeps parts from cad.part where they are drawn, whatever they are attached to", async () => {
    const script = (attached: boolean) => `
      const on = (parentId) => (${attached} ? { parentId } : {});
      cad.part({ id: "stand", solid: cad.block([-40, 40], [0, 10], [-30, 30], { corner: 4 }) });
      cad.part({ id: "panel", solid: cad.block([-30, 30], [-20, 20], [-2, 2]), pos: [0, 40, 5], rot: [-35, 20, 0], ...on("stand") });
      cad.part({ id: "dial", solid: cad.cylinder(6, 8), pos: [12, 44, 11], rot: [55, 20, 10], ...on("panel"),
        motion: { type: "dial", axis: "z" } });
      cad.part({ id: "lid", solid: cad.block([-10, 10], [60, 64], [0, 20]), ...on("panel"),
        motion: { type: "hinge", axis: "x", pivot: [0, 60, 0], maxDeg: 90, calloutPoint: [0, 64, 18] } });
      cad.part({ id: "fan", solid: cad.block([20, 22], [30, 50], [30, 32]), ...on("dial"),
        motion: { type: "spin", axis: "z", pivot: [21, 30, 31] } });`;
    const tidy = (value: number) => Math.round(value * 1e4) / 1e4 + 0;
    const build = async (attached: boolean) => {
      const { error, spec, parts } = await executeCadScriptWithManifold(script(attached));
      expect(error).toBeNull();
      const world = resolveSpecWorldTransforms(
        spec!,
        new Map(parts.map(({ part, mesh }) => [part.id, mesh.localBounds])),
      );
      const place = (id: string, [x, y, z]: readonly number[]) => {
        const m = id ? world.get(id)!.matrix : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        return [0, 1, 2].map((row) => m[row]! * x! + m[row + 4]! * y! + m[row + 8]! * z!);
      };
      return spec!.parts.map(({ id, parentId = "", motion }) => {
        const { matrix } = world.get(id)!;
        const fromOrigin = (point: readonly number[]) =>
          point.map((value, axis) => tidy(value + matrix[12 + axis]!));
        return {
          id,
          matrix: Array.from(matrix, tidy),
          axis: motion && place(parentId, motion.axis).map(tidy),
          pivot: motion?.type === "hinge" && fromOrigin(place(parentId, motion.pivot)),
          callout: motion?.calloutPoint && fromOrigin(place(id, motion.calloutPoint)),
          origin: fromOrigin([0, 0, 0]),
        };
      });
    };
    const drawn = await build(false);
    const attached = await build(true);
    expect(attached).toEqual(drawn);
    expect(drawn).toMatchObject([
      { id: "stand", origin: [0, 5, 0] },
      { id: "panel", origin: [0, 40, 5] },
      { id: "dial", origin: [12, 44, 11], pivot: [12, 44, 11], axis: [0, 0, 1] },
      { id: "lid", axis: [1, 0, 0], pivot: [0, 60, 0], callout: [0, 64, 18] },
      { id: "fan", origin: [21, 30, 31] },
    ]);
  });

  it("grows a build by adding to its script, up to cutting into a part made earlier", async () => {
    const start = `
      cad.describe({ title: "Radio", hardware: "4 M3 screws" });
      const shell = cad.part({ id: "shell", solid: cad.block([0, 40], [0, 20], [0, 10]) });`;
    const more = `
      shell.solid = shell.solid.cut(cad.block([5, 15], [5, 15], [5, 10]));
      cad.part({ id: "key", parentId: "shell", solid: cad.block([6, 14], [6, 14], [5, 12]), motion: { type: "press", axis: "-z", distance: 2 } });
      cad.part({ id: "tray", solid: cad.block([0, 40], [0, 5], [12, 20]), motion: { type: "slide", axis: "z", distance: 9 } });
      cad.describe({ steps: ["Press the key in.", { title: "Close it", partIds: ["shell"] }], notes: ["One.", "Two."] });`;
    expect((await executeCadScriptWithManifold(start)).spec).toMatchObject({
      title: "Radio",
      parts: [{ id: "shell", position: [20, 10, 5] }],
    });
    const { spec, parts, ignored } = await executeCadScriptWithManifold(start + more);
    expect(ignored).toEqual([]);
    expect(parts.map(({ mesh }) => Math.round(mesh.volumeMm3))).toEqual([7_500, 448, 1_600]);
    expect(spec).toMatchObject({
      title: "Radio",
      build: {
        hardware: ["4 M3 screws"],
        notes: "One.\nTwo.",
        steps: [{ detail: "Press the key in." }, { title: "Close it", partIds: ["shell"] }],
      },
      parts: [
        { id: "shell" },
        { id: "key", motion: { type: "slide", axis: [0, 0, -1], springBack: true } },
        { id: "tray", motion: { type: "slide", axis: [0, 0, 1], springBack: false } },
      ],
    });
  });

  it("tells an agent what in its script nothing reads", async () => {
    const { ok, ignored } = await executeCadScriptWithManifold(`
      cad.describe({ title: "Lamp", steps: [{ title: "Fit the arm", partIds: ["arms"] }] });
      cad.part({ id: "base", colour: "#fff", solid: cad.block([0, 9], [0, 9], [0, 9], { fillet: 2 }) });
      cad.part({ id: "arm", color: "teal", solid: cad.text3d("20 日"), motion: { type: "hinge", axis: "up", min: 0, max: 90 } });
      cad.part({ id: "head", solid: cad.box([5, 5, 5]), motion: { type: "swivel", axis: "y", min: 0 } });
      cad.part({ id: "screen", solid: cad.box([5, 5, 1]), display: { value: "Off", pages: [{ text: "On" }] } });
      cad.part({ id: "key", solid: cad.box([5, 5, 5]), motion: { type: "press", triggers: ["screen", "head"].map((targetPartId) => ({ targetPartId, mode: "next" })) } });
    `);
    expect(ok).toBe(true);
    expect(ignored).toEqual([
      'cad.block has no option "fillet", so it was ignored. It has: corner, bevel, axis.',
      'cad.text3d cannot draw "日", so it was left out of "20 日".',
      'partIds has "arms", which is not a part: step 1.',
      "colour does not exist, so it was ignored: base.",
      'color must be a hex colour such as "#e9e2d3", so it was ignored: arm.',
      'motion.axis must be "x", "y", "z", "-x", "-y", "-z" or [x, y, z], so it was ignored: arm.',
      "motion.min does not exist, so it was ignored: arm, head.",
      "motion.max does not exist, so it was ignored: arm.",
      "motion.type must be one of slide, press, hinge, dial, spin, so it was ignored: head.",
      "display.pages.text does not exist, so it was ignored: screen.",
      '"next" does nothing to "head", which has no other display.pages: key.',
      expect.stringContaining("Fields that exist there: id, name,"),
      expect.stringContaining("Fields that exist there: type, axis, distance,"),
      "Fields that exist there: title, value, subtitle, bars, accentColor.",
    ]);
  });

  it("draws the symbols on buttons, narrow letters closer and several lines", async () => {
    const { ignored, parts } = await executeCadScriptWithManifold(`
      for (const text of ["1M5", "1.5", "1M5\\n1.5", "▶ ■ ● ⏸ ⏏ ⏻ ✓ • × ·"])
        cad.part({ id: "text " + text, solid: cad.text3d(text) });
    `);
    expect(ignored).toEqual([]);
    const [wide, narrow, both] = parts.map(({ mesh }) => mesh.localBounds.max);
    expect(narrow![0] / wide![0]).toBeLessThan(0.8);
    expect(both![0]).toBeCloseTo(wide![0]);
    expect(both![1] / wide![1]).toBeGreaterThan(2);
  });

  it("draws solids where their coordinates say and keeps notches under a soft edge", async () => {
    const outline = "[[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]]";
    const { error, parts } = await executeCadScriptWithManifold(`
      const add = (id, solid) => cad.part({ id, solid, pos: [0, 0, 0] });
      add("block", cad.block([10, 30], [0, 8], [-4, 6], { corner: 3, axis: "y", bevel: 1 }));
      add("rod", cad.rod(2, [5, 5, 5], [5, 25, 5], { bore: 1 }));
      add("front", cad.extrude(${outline}, [2, 8], { bevel: 1 }));
      add("floor", cad.extrude(${outline}, [2, 8], { axis: "y", bevel: 1 }));
      add("side", cad.extrude(${outline}, [2, 8], { axis: "x" }));
      add("ring", cad.lathe([[8, 1], [10, 1], [10, 4], [8, 4]]));
      add("grille", cad.hexGrille(40, 30, 2, 2, 1));
      add("sketch", cad.sketch(0, 0).lineTo(40, 0).lineTo(40, 10).lineTo(10, 10).lineTo(10, 30).lineTo(0, 30).close().extrude(6, { bevel: 1 }));
    `);
    expect(error).toBeNull();
    const boundsOf = Object.fromEntries(
      parts.map(({ part, mesh: { localBounds } }) => [
        part.id,
        [localBounds.min, localBounds.max].map((corner) =>
          corner.map((value) => Math.round(value * 10) / 10 + 0),
        ),
      ]),
    );
    expect(boundsOf).toMatchObject({
      block: [
        [10, 0, -4],
        [30, 8, 6],
      ],
      rod: [
        [3, 5, 3],
        [7, 25, 7],
      ],
      front: [
        [0, 0, 2],
        [40, 30, 8],
      ],
      floor: [
        [0, 2, 0],
        [40, 8, 30],
      ],
      side: [
        [2, 0, 0],
        [8, 30, 40],
      ],
      ring: [
        [-10, 1, -10],
        [10, 4, 10],
      ],
      grille: [
        [-17.5, -12.9, -1],
        [17.5, 12.9, 1],
      ],
    });
    const volumeOf = new Map(parts.map(({ part, mesh }) => [part.id, mesh.volumeMm3]));
    expect(volumeOf.get("side")).toBeCloseTo(3_600);
    for (const id of ["front", "floor", "sketch"]) {
      expect(volumeOf.get(id)).toBeGreaterThan(3_600 * 0.95);
      expect(volumeOf.get(id)).toBeLessThan(3_600);
    }
    expect(volumeOf.get("ring")! / (Math.PI * (100 - 64) * 3)).toBeCloseTo(1, 2);
  });

  it("extracts both t3-3d and t3-cad revisions in document order", () => {
    const revisions = extractBuild3DRevisions([
      {
        id: "m1",
        role: "assistant",
        text: [
          "```t3-cad",
          'return { title: "Sculpted Case", fabrication: "3d-print", parts: [{ id: "a", solid: cad.box([10,10,10]) }] };',
          "```",
        ].join("\n"),
      },
    ]);
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.kind).toBe("cad");
    expect(revisions[0]?.spec.title).toBe("Sculpted Case");
    expect(revisions[0]?.cadScript).toContain("cad.box");
  });

  it("counts a build an agent repeats, whole or still being written, as the version it repeats", () => {
    const script = (width: number) =>
      `return { title: "Case ${width}", parts: [{ id: "a", solid: cad.box([${width}, 10, 10]) }] };`;
    const reply = (id: string, text: string) => ({ id, role: "assistant", text });
    const shown = reply("shown", `\`\`\`t3-cad\n${script(10)}\n\`\`\``);
    const versions = (...messages: Parameters<typeof extractBuild3DRevisions>[0]) =>
      extractBuild3DRevisions(messages).map(({ version, messageId }) => [version, messageId]);

    expect(versions(shown, reply("again", `Done.\n\n${shown.text}`))).toEqual([[1, "shown"]]);
    expect(versions(shown, reply("typing", shown.text.slice(0, 40)))).toEqual([[1, "shown"]]);
    expect(
      versions(shown, reply("wider", `\`\`\`t3-cad\n${script(12)}\n\`\`\``), {
        ...shown,
        id: "back",
      }),
    ).toEqual([
      [1, "shown"],
      [2, "wider"],
      [3, "back"],
    ]);
  });

  it("supports cad.param overrides, splineSweep, beveledPocket, thread, bolt, hexGrille, snapClip, text3d, split caps and layer contours", async () => {
    const script = `
      const w = cad.param("width", 60, { min: 40, max: 100, step: 5, label: "Width", unit: "mm" });
      const body = cad.roundedBox([w, 30, 20], 3)
        .cut(
          cad.beveledPocket(24, 14, 5, 3, 1.0).move(-10, 0, 8),
          cad.chamferedHole(4, 12, 0.8).rotate(90, 0, 0).move(14, 0, 6),
          cad.hexGrille(18, 14, 8, 2.2, 1.0).move(14, 0, -6),
          cad.text3d("T3-01", { heightMm: 5, depthMm: 1.4 }).move(-10, 0, -9.6),
        )
        .alignBottom(0);
      const bail = cad.splineSweep([[-28, 0, 0], [-30, 14, 0], [30, 14, 0], [28, 0, 0]], 2, { mode: "fillet", cornerRadius: 6 });
      const bolt = cad.bolt({ radius: 2, length: 10 });
      const clip = cad.snapClip({ width: 5, length: 12 });
      return {
        title: "Pro CAD Kit",
        fabrication: "assembly",
        parts: [
          { id: "body", name: "Chassis", solid: body, color: "#ebe3d2", fabrication: "3d-print" },
          { id: "bail", name: "Bail", solid: bail, pos: [0, 30, 0], color: "#cfd6de", material: "metal", fabrication: "cnc" },
          { id: "bolt", name: "M4 Bolt", solid: bolt, pos: [0, 15, 14], color: "#cca052", material: "brass", fabrication: "hardware" },
          { id: "clip", name: "Snap Clip", solid: clip, pos: [0, 6, -12], color: "#f06532", fabrication: "3d-print" },
        ],
      };
    `;

    const base = await executeCadScriptWithManifold(script);
    expect(base.ok).toBe(true);
    expect(base.paramDefs).toHaveLength(1);
    expect(base.paramDefs?.[0]?.value).toBe(60);

    const wider = await executeCadScriptWithManifold(script, { paramOverrides: { width: 85 } });
    expect(wider.ok).toBe(true);
    expect(wider.paramDefs?.[0]?.value).toBe(85);
    expect(wider.parts[0]!.part.size[0]).toBeGreaterThan(84);

    // Z-layer contour slicer returns 2D horizontal print loops
    const meshesById = new Map(base.parts.map((p) => [p.part.id, p.mesh]));
    const contours = await sliceAssemblyLayerContours(base.spec!, meshesById, 10);
    expect(contours.length).toBeGreaterThan(0);
  });

  it.each([
    ["an API function", `cad.box.constructor("return globalThis")()`],
    ["a solid", `cad.box([1, 1, 1]).constructor.constructor("return globalThis")()`],
    [
      "an array the API returned",
      `cad.box([1, 1, 1]).bounds().min.constructor.constructor("return globalThis")()`,
    ],
    [
      "an API error",
      `(() => { try { cad.loft([]); } catch (error) { return error.constructor.constructor("return globalThis")(); } })()`,
    ],
  ])("keeps scripts from reaching the host through %s", async (_route, reach) => {
    const result = await executeCadScriptWithManifold(`
      return { title: typeof (${reach}).process, parts: [{ id: "a", solid: cad.box([1, 1, 1]) }] };
    `);
    expect(result).toMatchObject({ ok: true, spec: { title: "undefined" } });
  });

  it.each([
    ["an endless loop", "for (;;) {}", "The script ran for too long."],
    [
      "an endless loop that catches",
      "for (;;) try { for (;;) {} } catch {}",
      "The script ran for too long.",
    ],
    ["endless recursion", "const dig = () => dig(); dig();", "stack overflow"],
    [
      "endless recursion through the API",
      "const dig = (s) => { cad.sketch().hole(dig); }; cad.sketch().hole(dig);",
      "stack overflow",
    ],
    ["too much memory", "new ArrayBuffer(1e9);", "out of memory"],
    [
      "too many triangles",
      "cad.sphere(20, 512).smooth(45, 4);",
      "2,097,152 triangles; the limit is 500,000",
    ],
    [
      "a mistake, naming its line",
      "const a = cad.box([1, 1, 1]);\na.explode();",
      "not a function (line 2: a.explode();)",
    ],
    [
      "a misspelled size, naming its line",
      "const size = { width: 4 };\ncad.box([size.widht * 2, 1, 1]);",
      "box was given NaN: something it uses is undefined or misspelled. (line 2:",
    ],
    [
      "sizes where a block takes ranges",
      "cad.block(40, 10, 10);",
      "cad.block needs [x0, x1], [y0, y1], [z0, z1].",
    ],
    [
      "a return after its parts",
      `cad.part({ id: "a", solid: cad.box([1, 1, 1]) }); return {};`,
      "Delete the return.",
    ],
    ["a part without a solid", `cad.part({ id: "a" });`, "cad.part needs a solid made with cad.*."],
  ])("stops a script with %s and runs the next one", async (_problem, script, message) => {
    expect((await executeCadScriptWithManifold(script)).error).toContain(message);

    const next = await executeCadScriptWithManifold(`
      const plate = cad.sketch(-10, -10).lineTo(10, -10).lineTo(10, 10).lineTo(-10, 10)
        .hole((hole) => hole.lineTo(5, 0).lineTo(5, 5).lineTo(0, 5));
      return { parts: [{ id: "a", solid: plate.close().extrude(10) }] };
    `);
    expect(next.parts[0]?.mesh.volumeMm3).toBeCloseTo((20 * 20 - 5 * 5) * 10);
  });
});
