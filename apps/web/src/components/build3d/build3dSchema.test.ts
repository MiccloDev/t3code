import { compileBuild3DModel } from "@t3tools/shared/build3dAssembly";
import * as THREE from "three";
import { describe, expect, it } from "vite-plus/test";
import { exportBuild3DToBuild123dPython } from "./build3dExporters";
import {
  buildAssemblyScene,
  computeMeshVolumeMm3,
  computePartStressScore,
  layoutPrintPlates,
  resizeMeshes,
} from "./build3dGeometry";
import { computeSpecMetrics } from "./build3dMetrics";
import {
  extractBuild3DRevisions,
  parseBuild3DSpec,
  validateBuild3DSpec,
  type Build3DSpec,
} from "./build3dSchema";
import { SAMPLE_CASSETTE_PLAYER_SPEC } from "./sampleCassettePlayer";

describe("build3dSchema", () => {
  it("parses valid t3-3d specs including params, parentId, patterns, triggers, and build steps", () => {
    const spec = parseBuild3DSpec(JSON.stringify(SAMPLE_CASSETTE_PLAYER_SPEC));
    expect(spec).not.toBeNull();
    expect(spec?.title).toBe("Mixtape • C60");
    expect(spec?.parts.length).toBe(SAMPLE_CASSETTE_PLAYER_SPEC.parts.length);
    const door = spec?.parts.find((p) => p.id === "cassette-door");
    expect(door?.motion?.type).toBe("hinge");
    const windowGlass = spec?.parts.find((p) => p.id === "door-window-glass");
    expect(windowGlass?.parentId).toBe("cassette-door");
    const play = spec?.parts.find((p) => p.id === "btn-play");
    expect(play?.motion?.triggers?.length).toBe(2);
    expect(spec?.build?.steps.length).toBeGreaterThan(0);

    const validation = validateBuild3DSpec(spec!);
    expect(validation.ok).toBe(true);
    expect(validation.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  it("extracts versioned revisions from assistant messages only, including streaming partials", () => {
    const json1 = JSON.stringify({
      title: "Bracket v1",
      parts: [
        {
          id: "base",
          name: "Base",
          shape: "box",
          size: [40, 10, 20],
          position: [0, 5, 0],
          color: "#334155",
        },
      ],
    });
    const json2 = JSON.stringify({
      title: "Bracket v2",
      parts: [
        {
          id: "base",
          name: "Base",
          shape: "box",
          size: [50, 12, 24],
          position: [0, 6, 0],
          color: "#334155",
        },
      ],
    });

    const revisions = extractBuild3DRevisions([
      { id: "u1", role: "user", text: "```t3-3d\n" + json1 + "\n```" },
      { id: "a1", role: "assistant", text: "Here is v1:\n```t3-3d\n" + json1 + "\n```" },
      { id: "a2", role: "assistant", text: "Updated:\n```t3-3d\n" + json2 + "\n```" },
      {
        id: "a3",
        role: "assistant",
        text: 'One bad value:\n```t3-3d\n{"title":"Bracket v3","parts":[{"id":"base","name":"Base","shape":"box","size":[60,12,24],"position":[0,6,0],"color":"#334155"},{"id":"badge","name":"Badge","shape":"box","size":[fifty,9,1],"position":[0,13,0],"color":"#334155"}],"build":{"steps":[{"title":"Glue the badge","partIds":["badge"]}]}}\n```',
      },
      {
        id: "a4",
        role: "assistant",
        text: 'Streaming:\n```t3-3d\n{"title":"Bracket v4","parts":[{"id":"base","name":"Base","shape":"box","size":[60,12,24],"position":[0,6,0],"color":"#334155"},{"id":"arm"',
      },
    ]);

    expect(revisions).toHaveLength(4);
    expect(revisions[0]?.version).toBe(1);
    expect(revisions[1]?.version).toBe(2);
    expect(revisions[2]?.spec.parts.map((part) => part.id)).toEqual(["base"]);
    expect(revisions[2]?.spec.build?.steps).toHaveLength(1);
    expect(validateBuild3DSpec(revisions[2]!.spec).diagnostics).toMatchObject([
      { severity: "error", code: "unread-part", message: expect.stringContaining('"Badge"') },
    ]);
    expect(revisions[3]?.isStreaming).toBe(true);
    expect(revisions[3]?.spec.parts).toHaveLength(1);
  });

  it.each([true, false])(
    "lays parts on the print plate by their outline, wherever their solid was drawn (auto-orient %s)",
    (autoOrient) => {
      const centres = [
        [0, 0, 0],
        [90, 60, 15],
        [15, -60, -5],
      ];
      const compiledMeshes = new Map(
        centres.map(([x, y, z], index) => {
          const block = new THREE.BoxGeometry(30, 60, 10).translate(x!, y!, z!);
          block.computeBoundingBox();
          const { min, max } = block.boundingBox!;
          const mesh = {
            positions: block.getAttribute("position").array as Float32Array,
            indices: Uint32Array.from(block.getIndex()!.array),
            volumeMm3: 18000,
            surfaceAreaMm2: 5400,
            localBounds: { min: min.toArray(), max: max.toArray() },
          };
          return [`block-${index}`, mesh] as const;
        }),
      );
      const spec: Build3DSpec = {
        title: "Blocks",
        units: "mm",
        fabrication: "3d-print",
        parts: [...compiledMeshes.keys()].map((id) => ({
          id,
          name: id,
          shape: "box",
          size: [30, 60, 10],
          position: [0, 0, 0],
          color: "#13646a",
        })),
      };
      const [plate] = layoutPrintPlates(spec, [256, 256, 256], {
        compiledMeshes,
        autoOrient,
      }).plates;
      const laid = buildAssemblyScene(plate!.spec, compiledMeshes).entries.map(({ mesh }) =>
        new THREE.Box3().setFromObject(mesh),
      );
      const bed = new THREE.Box3(
        new THREE.Vector3(-128, -0.01, -128),
        new THREE.Vector3(128, 10.01, 128),
      );
      expect(laid.map((box) => bed.containsBox(box))).toEqual([true, true, true]);
      expect(
        laid.flatMap((box, i) => laid.slice(i + 1).map((other) => box.intersectsBox(other))),
      ).toEqual([false, false, false]);
    },
  );

  it("lays parts on the bed the way they print with the least support, without balancing them", async () => {
    const cadScript = `const print = { fabrication: "3d-print" };
      return { parts: [
        { ...print, id: "slanted", solid: cad.box([40, 3, 20]).rotate(0, 0, 25) },
        { ...print, id: "hub", solid: cad.cylinder(11, 4).add(cad.cylinder(4, 8)).rotate(90, 0, 0) },
        { ...print, id: "shell", solid: cad.box([94, 140, 36]).cut(cad.box([90, 136, 20]).move(0, 0, 10), cad.box([90, 136, 10]).move(0, 0, -14)) },
      ] };`;
    const { spec, meshesByPartId: compiledMeshes } = await compileBuild3DModel({
      kind: "cad",
      cadScript,
    });
    const { plates } = layoutPrintPlates(spec!, [256, 256, 256], { compiledMeshes });
    const heights = plates
      .flatMap((plate) => buildAssemblyScene(plate.spec, compiledMeshes).entries)
      .map(({ part, mesh }) => {
        const { min, max } = new THREE.Box3().setFromObject(mesh, true);
        return [part.id, Math.round(max.y - min.y)];
      });
    expect(Object.fromEntries(heights)).toEqual({ slanted: 3, hub: 8, shell: 36 });
  });

  it("stretches only the parts that were resized since the build", async () => {
    const cadScript = `return { parts: [
      { id: "tray", solid: cad.box([40, 10, 20]).cut(cad.box([30, 10, 10]).move(0, 4, 0)) },
      { id: "knob", solid: cad.cylinder(5, 10) },
    ] };`;
    const model = await compileBuild3DModel({ kind: "cad", cadScript });
    const [tray, knob] = model.spec!.parts;
    const spec = { ...model.spec!, parts: [{ ...tray!, size: [80, 10, 60] as const }, knob!] };
    const resized = resizeMeshes(model, spec);
    expect(resized.get("tray")).toMatchObject({
      volumeMm3: expect.closeTo(model.meshesByPartId.get("tray")!.volumeMm3 * 6, 0),
      localBounds: { min: [-40, -5, -30], max: [40, 5, 30] },
    });
    expect(resized.get("knob")).toBe(model.meshesByPartId.get("knob"));
    // A mesh that is another object gets drawn anew.
    expect(resizeMeshes(model, { ...spec }).get("tray")).toBe(resized.get("tray"));
  });

  it("computes bounding dimensions, hierarchical scene graph, multi-plate packing, and build123d code", async () => {
    const parsed = parseBuild3DSpec(JSON.stringify(SAMPLE_CASSETTE_PLAYER_SPEC))!;
    const metrics = computeSpecMetrics(parsed);
    expect(metrics.widthMm).toBeGreaterThan(80);
    expect(metrics.heightMm).toBeGreaterThan(120);
    expect(metrics.estimatedFilamentGrams).toBeGreaterThan(0);

    // Parent-child scene graph attaches glass window under door group
    const built = buildAssemblyScene(parsed);
    const doorEntry = built.entries.find((e) => e.part.id === "cassette-door")!;
    const glassEntry = built.entries.find((e) => e.part.id === "door-window-glass")!;
    expect(glassEntry.group.parent).toBe(doorEntry.group);
    expect(computeMeshVolumeMm3(doorEntry.mesh.geometry)).toBeGreaterThan(1000);

    // Print plate excludes hardware, decals, and laser-cut acrylic automatically
    const plateResult = layoutPrintPlates(parsed, [256, 256, 256]);
    expect(plateResult.excludedNonPrintableCount).toBeGreaterThan(0);
    expect(plateResult.plates[0]?.fitsBed).toBe(true);

    const door = parsed.parts.find((p) => p.id === "cassette-door")!;
    expect(computePartStressScore(door, 100)).toBeGreaterThan(computePartStressScore(door, 10));

    const py = exportBuild3DToBuild123dPython(parsed);
    const pyText = await py.blob.text();
    expect(py.filename).toBe("mixtape-c60_build123d.py");
    expect(pyText).toContain("RectangleRounded");
    expect(pyText).toContain(" - (Pos(");
    expect(pyText).toContain("export_step");
  });
});
