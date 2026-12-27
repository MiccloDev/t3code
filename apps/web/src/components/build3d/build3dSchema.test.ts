import { describe, expect, it } from "vite-plus/test";
import {
  exportBuild3DTo3MF,
  exportBuild3DToBuild123dPython,
  exportBuild3DToDXF,
  exportBuild3DToSTEP,
  exportBuild3DToSTL,
} from "./build3dExporters";
import {
  buildAssemblyScene,
  computeMeshVolumeMm3,
  computePartStressScore,
  computeSpecMetrics,
  layoutPrintPlates,
} from "./build3dGeometry";
import {
  extractBuild3DRevisions,
  parseBuild3DSpec,
  SAMPLE_CASSETTE_PLAYER_SPEC,
  validateBuild3DSpec,
} from "./build3dSchema";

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
        text: 'Streaming:\n```t3-3d\n{"title":"Bracket v3","parts":[{"id":"base","name":"Base","shape":"box","size":[60,12,24],"position":[0,6,0],"color":"#334155"},{"id":"arm"',
      },
    ]);

    expect(revisions).toHaveLength(3);
    expect(revisions[0]?.version).toBe(1);
    expect(revisions[1]?.version).toBe(2);
    expect(revisions[2]?.isStreaming).toBe(true);
    expect(revisions[2]?.spec.parts).toHaveLength(1);
  });

  it("computes bounding dimensions, hierarchical scene graph, multi-plate packing, and accurate exports", async () => {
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

    // Export STL (Z-up binary), 3MF (valid right-handed Z-up), DXF, and build123d with cutouts/rounded-rect
    const stl = exportBuild3DToSTL(parsed);
    expect(stl.blob.size).toBeGreaterThan(1000);

    const mf = await exportBuild3DTo3MF(parsed);
    expect(mf.filename).toBe("mixtape-c60.3mf");
    expect(mf.blob.size).toBeGreaterThan(1000);

    const dxf = exportBuild3DToDXF(parsed);
    expect(dxf.filename).toBe("mixtape-c60.dxf");
    expect(await dxf.blob.text()).toContain("ENTITIES");

    const step = exportBuild3DToSTEP(parsed);
    const stepText = await step.blob.text();
    expect(step.filename).toBe("mixtape-c60.step");
    expect(stepText).toContain("ISO-10303-21;");
    expect(stepText).toContain("FACETED_BREP");
    expect(stepText).toContain("END-ISO-10303-21;");

    const py = exportBuild3DToBuild123dPython(parsed);
    const pyText = await py.blob.text();
    expect(py.filename).toBe("mixtape-c60_build123d.py");
    expect(pyText).toContain("RectangleRounded");
    expect(pyText).toContain(" - (Pos(");
    expect(pyText).toContain("export_step");
  });
});
