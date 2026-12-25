import { describe, expect, it } from "vite-plus/test";
import { exportBuild3DToBuild123dPython, exportBuild3DToDXF } from "./build3dExporters";
import { computePartStressScore, computeSpecMetrics } from "./build3dGeometry";
import {
  extractBuild3DRevisions,
  parseBuild3DSpec,
  SAMPLE_CASSETTE_PLAYER_SPEC,
} from "./build3dSchema";

describe("build3dSchema", () => {
  it("parses valid t3-3d specs including motion and build steps", () => {
    const spec = parseBuild3DSpec(JSON.stringify(SAMPLE_CASSETTE_PLAYER_SPEC));
    expect(spec).not.toBeNull();
    expect(spec?.title).toBe("Pocket Cassette Player");
    expect(spec?.parts.length).toBe(SAMPLE_CASSETTE_PLAYER_SPEC.parts.length);
    const door = spec?.parts.find((part) => part.id === "cassette-door");
    expect(door?.motion?.type).toBe("hinge");
    expect(spec?.build?.steps.length).toBeGreaterThan(0);
  });

  it("extracts versioned revisions from assistant messages only", () => {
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
    ]);

    expect(revisions).toHaveLength(2);
    expect(revisions[0]?.version).toBe(1);
    expect(revisions[0]?.spec.title).toBe("Bracket v1");
    expect(revisions[1]?.version).toBe(2);
    expect(revisions[1]?.spec.title).toBe("Bracket v2");
  });

  it("computes bounding dimensions, stress scores, and DXF / build123d exports", async () => {
    const metrics = computeSpecMetrics(SAMPLE_CASSETTE_PLAYER_SPEC);
    expect(metrics.widthMm).toBeGreaterThan(80);
    expect(metrics.heightMm).toBeGreaterThan(100);
    expect(metrics.estimatedFilamentGrams).toBeGreaterThan(0);

    const door = SAMPLE_CASSETTE_PLAYER_SPEC.parts.find((p) => p.id === "cassette-door")!;
    expect(computePartStressScore(door, 100)).toBeGreaterThan(computePartStressScore(door, 10));

    const dxf = exportBuild3DToDXF(SAMPLE_CASSETTE_PLAYER_SPEC);
    expect(dxf.filename).toBe("pocket-cassette-player.dxf");
    expect(await dxf.blob.text()).toContain("ENTITIES");

    const py = exportBuild3DToBuild123dPython(SAMPLE_CASSETTE_PLAYER_SPEC);
    expect(py.filename).toBe("pocket-cassette-player_build123d.py");
    expect(await py.blob.text()).toContain("export_step");
  });
});
