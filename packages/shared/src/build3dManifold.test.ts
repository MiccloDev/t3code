import { describe, expect, it } from "vite-plus/test";
import {
  compileDeclarativeSpecWithManifold,
  executeCadScriptWithManifold,
  renderCompiledBuild3DPreviewHtml,
  sliceAssemblyLayerContours,
  sliceMeshWithManifold,
  sliceMeshWithManifoldSplit,
  validateCompiledBuild3D,
} from "./build3dManifold.ts";
import { extractBuild3DRevisions, parseBuild3DSpec } from "./build3d.ts";

describe("build3dManifold WASM CAD kernel", () => {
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

    // Exact C++ plane slice produces a watertight half-volume mesh
    const half = await sliceMeshWithManifold(mesh, [1, 0, 0], 0);
    expect(half).not.toBeNull();
    expect(half!.volumeMm3).toBeCloseTo(mesh.volumeMm3 / 2, -2);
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

    const html = renderCompiledBuild3DPreviewHtml(result, validation, "light");
    expect(html).toContain("Parametric CAD Test");
    expect(html).toContain("posB64");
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

    // Split section cleanly separates cut cap triangles from body triangles
    const split = await sliceMeshWithManifoldSplit(base.parts[0]!.mesh, [0, 0, -1], 0);
    expect(split).not.toBeNull();
    expect(split!.capIndices.length).toBeGreaterThan(0);
    expect(split!.body.indices.length).toBeGreaterThan(0);

    // Z-layer contour slicer returns 2D horizontal print loops
    const meshesById = new Map(base.parts.map((p) => [p.part.id, p.mesh]));
    const contours = await sliceAssemblyLayerContours(base.spec!, meshesById, 10);
    expect(contours.length).toBeGreaterThan(0);
  });
});
