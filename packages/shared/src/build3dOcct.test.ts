import { describe, expect, it } from "vite-plus/test";
import { analyzeAssemblyClearances, computeAssemblyMassProperties } from "./build3dAnalysis.ts";
import { generateBuild3DBlueprintSvg } from "./build3dDrawing.ts";
import { executeCadScriptWithManifold, sliceAssemblyLayerToolpaths } from "./build3dManifold.ts";
import { closeMesh } from "./build3dMesh.ts";
import { executeCadScriptWithBrepSupport } from "./build3dOcct.ts";
import { exportBuild3DToStep } from "./build3dStep.ts";

interface StepReader {
  importSTEP(file: Blob): Promise<{ readonly wrapped: unknown }>;
  iterTopo(shape: unknown, kind: "solid"): Iterable<unknown>;
  cast(solid: unknown): {
    readonly wrapped: unknown;
    readonly boundingBox: { readonly bounds: ReadonlyArray<ReadonlyArray<number>> };
  };
  measureVolume(solid: unknown): number;
  getOC(): {
    readonly BRepCheck_Analyzer: new (
      shape: unknown,
      checkGeometry: boolean,
      inParallel: boolean,
    ) => { IsValid(): boolean };
  };
}

/** Reads the solids of a STEP file with the engine that `cad.brep` loaded before. */
async function readStep(text: string) {
  // The cast keeps the DOM types of the package out of this project.
  const reader = (await import("replicad" as string)) as StepReader;
  const { BRepCheck_Analyzer } = reader.getOC();
  const { wrapped } = await reader.importSTEP(new Blob([text]));
  return Array.from(reader.iterTopo(wrapped, "solid"), (each) => {
    const solid = reader.cast(each);
    return {
      isValid: new BRepCheck_Analyzer(solid.wrapped, true, false).IsValid(),
      volume: reader.measureVolume(solid),
      bounds: solid.boundingBox.bounds.map((corner) =>
        corner.map((value) => Math.round(value * 100) / 100 + 0),
      ),
    };
  });
}

const meshPoints = ({ positions }: { readonly positions: Float32Array }) =>
  Array.from(
    { length: positions.length / 3 },
    (_, at) => [positions[at * 3]!, positions[at * 3 + 1]!, positions[at * 3 + 2]!] as const,
  );

describe("Pass 7 CAD kernel, engineering analysis, blueprint SVG, and OpenCASCADE B-Rep", () => {
  it("supports cad.sketch, cad.lib hardware, slicer multi-wall infill, clearance, mass/CoG, and 2D blueprint SVG", async () => {
    const script = `
      const base = cad.sketch(-30, -20)
        .lineTo(30, -20)
        .lineTo(30, 20)
        .arcTo(-30, 20, 0.25)
        .filletCorners(4)
        .close()
        .extrude(20, { bevel: 1.2 })
        .cut(
          cad.lib.usbcCutout(10).move(0, 0, 9),
          cad.lib.audioJack35Cutout(10).move(18, 0, 9),
          cad.lib.bearing608Pocket(0.25, 8).move(-14, 0, 7),
        )
        .alignBottom(0);
      const usbc = cad.lib.usbcPort().move(0, 20, 6);
      const bearing = cad.lib.bearing608().move(-14, 20, 6.5);
      const lid = cad.roundedPlate([56, 36, 4], 5, 0.8).move(0, 20, -12.35);
      return {
        title: "Hardware Sketch Assembly",
        fabrication: "assembly",
        parts: [
          { id: "base", name: "Sketched Enclosure", solid: base, color: "#ebe3d2", material: "pla", fabrication: "3d-print" },
          { id: "lid", name: "Rear Cover", solid: lid, color: "#232a30", material: "matte", fabrication: "3d-print" },
          { id: "usbc", name: "USB-C Receptacle", solid: usbc, color: "#c8cfd6", material: "metal", fabrication: "hardware" },
          { id: "bearing", name: "608 Bearing", solid: bearing, color: "#d1a554", material: "brass", fabrication: "hardware" },
        ],
      };
    `;

    const res = await executeCadScriptWithManifold(script);
    expect(res.ok).toBe(true);
    expect(res.parts).toHaveLength(4);
    const meshesById = new Map(res.parts.map((p) => [p.part.id, p.mesh]));

    // Slicer toolpaths: outer perimeters + inset inner walls + clipped infill lines
    const toolpaths = await sliceAssemblyLayerToolpaths(res.spec!, meshesById, 12);
    expect(toolpaths.outerLoops.length).toBeGreaterThan(0);
    expect(toolpaths.innerLoops.length).toBeGreaterThan(0);
    expect(toolpaths.infillSegments.length).toBeGreaterThan(0);

    // Real mass properties & CoG stability
    const mass = computeAssemblyMassProperties(res.spec!, meshesById);
    expect(mass.totalMassGrams).toBeGreaterThan(25);
    expect(mass.stable).toBe(true);

    // Inter-part clearance analysis catches real 0.35mm running fit between base and lid
    const clearance = analyzeAssemblyClearances(res.spec!, meshesById);
    const baseLid = clearance.pairs.find(
      (p) => p.partIds.includes("base") && p.partIds.includes("lid"),
    );
    expect(baseLid).toBeDefined();
    expect(baseLid!.minGapMm).toBeGreaterThanOrEqual(0.2);
    expect(baseLid!.minGapMm).toBeLessThanOrEqual(0.6);

    // ISO A3 2D technical drawing SVG with Section A-A cutaway, Ø callout & BOM
    const svg = generateBuild3DBlueprintSvg(res.spec!, meshesById, mass);
    expect(svg).toContain("<svg");
    expect(svg).toContain("FRONT VIEW (+Z)");
    expect(svg).toContain("SECTION A-A CUTAWAY");
    expect(svg).toContain("A-A");
    expect(svg).toContain("Ø");
    expect(svg).toContain("BILL OF MATERIALS");
    expect(svg).toContain("Hardware Sketch Assembly");
  });

  it("writes STEP files whose parts OpenCASCADE reads back as exact solids, where they belong", async () => {
    const cadScript = `
      const plate = cad.block([0, 40], [0, 20], [0, 6], { corner: 4 })
        .cut(cad.rod(5, [20, 10, -1], [20, 10, 7]));
      const housing = cad.brep.box([52, 34, 24])
        .cut(cad.brep.cylinder(9, 32, { axis: "z" }).move(-10, 0, 0))
        .fillet(1.6)
        .alignBottom(0);
      const lens = cad.sphere(5).cut(cad.box([4, 4, 4]));
      return {
        title: "Größe 1",
        parts: [
          { id: "plate", name: "Plate", solid: plate, color: "#fa0" },
          { id: "pin", name: "Pin", solid: cad.cylinder(5, 30), pos: [20, 40, 10], rot: [90, 0, 30] },
          { id: "housing", name: "Pin", solid: housing, pos: [0, 60, 0], rot: [0, 0, 90] },
          { id: "lens", name: "Lens", solid: lens, pos: [60, 5, 0], material: "glass" },
        ],
      };
    `;
    const { spec, parts } = await executeCadScriptWithBrepSupport(cadScript);
    const { text, leftOut } = await exportBuild3DToStep({
      source: { kind: "cad", cadScript },
      spec: spec!,
      savedAt: "2026-01-02T03:04:05.678Z",
    });
    expect(leftOut).toEqual([]);
    expect(await readStep(text)).toEqual([
      {
        isValid: true,
        volume: expect.closeTo(40 * 20 * 6 - (4 - Math.PI) * 16 * 6 - Math.PI * 25 * 6, 2),
        bounds: [
          [0, -6, 0],
          [40, 0, 20],
        ],
      },
      {
        isValid: true,
        volume: expect.closeTo(Math.PI * 25 * 30, 2),
        bounds: [
          [8.17, -25.49, 35],
          [31.83, 5.49, 45],
        ],
      },
      {
        isValid: true,
        volume: expect.closeTo(parts[2]!.mesh.volumeMm3, -2),
        bounds: [
          [-34, -12, 34],
          [0, 12, 86],
        ],
      },
      {
        isValid: true,
        volume: expect.closeTo((4 / 3) * Math.PI * 125 - 64, 2),
        bounds: [
          [55, -5, 0],
          [65, 5, 10],
        ],
      },
    ]);
    const names = text.matchAll(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\('\d+','([^']*)'/g);
    expect(Array.from(names, ([, name]) => name)).toEqual(["Plate", "Pin", "Pin (2)", "Lens"]);
    expect(text).toContain("PRODUCT('Gr\\X2\\00F600DF\\X0\\e 1'");
    expect(text).toContain("COLOUR_RGB('',1.,0.666667,0.)");
    expect(text).toContain("SURFACE_STYLE_TRANSPARENT(0.7)");
  });

  it("writes parts to STEP at the size they were given since the build", async () => {
    const cadScript = `
      return { parts: [
        { id: "drawn", solid: cad.cylinder(5, 10), pos: [0, 5, 0] },
        { id: "exact", solid: cad.brep.cylinder(5, 10), pos: [40, 5, 0] },
      ] };
    `;
    const { spec } = await executeCadScriptWithBrepSupport(cadScript);
    const wider = {
      ...spec!,
      parts: spec!.parts.map((part) => ({ ...part, size: [20, 10, 10] as const })),
    };
    const { text } = await exportBuild3DToStep({
      source: { kind: "cad", cadScript },
      spec: wider,
      savedAt: "2026-01-02T03:04:05.678Z",
    });
    expect(await readStep(text)).toEqual(
      [0, 40].map((x) => ({
        isValid: true,
        volume: expect.closeTo(Math.PI * 25 * 10 * 2, -2),
        bounds: [
          [x - 10, -5, 0],
          [x + 10, 5, 10],
        ],
      })),
    );
  });

  it("keeps a solid whole when an edge or a wall does not fit it, and tells its author", async () => {
    const { parts, ignored } = await executeCadScriptWithBrepSupport(`
      return { parts: [
        { id: "rounded", solid: cad.brep.box([20, 10, 2]).fillet(3) },
        { id: "hollow", solid: cad.brep.box([20, 10, 2]).shell(5, "top") },
      ] };
    `);
    expect(parts.map(({ mesh }) => closeMesh(meshPoints(mesh), mesh.indices) !== null)).toEqual([
      true,
      true,
    ]);
    expect(parts.map(({ mesh }) => Math.round(mesh.volumeMm3))).toEqual([390, 400]);
    expect(ignored).toEqual([
      expect.stringContaining("fillet(3) is too large for 12 edges"),
      expect.stringContaining("shell(5) did not work"),
    ]);
  });
});
