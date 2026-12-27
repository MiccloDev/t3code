import { describe, expect, it } from "vite-plus/test";
import {
  analyzeAssemblyClearances,
  computeAssemblyMassProperties,
  generateBuild3DBlueprintSvg,
} from "./build3dAnalysis.ts";
import { generateBuild3DGcode } from "./build3dGcode.ts";
import { executeCadScriptWithManifold, sliceAssemblyLayerToolpaths } from "./build3dManifold.ts";
import { executeCadScriptWithBrepSupport, exportBuild3DToAnalyticSTEP } from "./build3dOcct.ts";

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

    // ISO A3 2D technical drawing SVG with hidden-line polygons, Section A-A cutaway, Ø callout & BOM
    const svg = generateBuild3DBlueprintSvg(res.spec!, meshesById, mass);
    expect(svg).toContain("<svg");
    expect(svg).toContain("FRONT VIEW (+Z)");
    expect(svg).toContain("SECTION A-A CUTAWAY");
    expect(svg).toContain("A-A");
    expect(svg).toContain("Ø");
    expect(svg).toContain("<polygon");
    expect(svg).toContain("BILL OF MATERIALS");
    expect(svg).toContain("Hardware Sketch Assembly");

    // Real Marlin/Bambu G-Code sliced directly from C++ Manifold contours + infill
    const gcodeRes = await generateBuild3DGcode(res.spec!, meshesById, { layerHeightMm: 1.0 });
    expect(gcodeRes.gcode).toContain("G28");
    expect(gcodeRes.gcode).toContain(";LAYER:0");
    expect(gcodeRes.gcode).toContain(";TYPE:WALL-OUTER");
    expect(gcodeRes.gcode).toContain(";TYPE:FILL");
    expect(gcodeRes.layerCount).toBeGreaterThan(5);
    expect(gcodeRes.filamentMeters).toBeGreaterThan(0);
    expect(gcodeRes.estimatedMinutes).toBeGreaterThan(0);
  });

  it("executes lazy OpenCASCADE B-Rep cad.brep scripts with post-boolean edge fillets and exports analytic NURBS STEP", async () => {
    const brepScript = `
      const w = cad.param("width", 52, { min: 40, max: 80, step: 2, label: "Width", unit: "mm" });
      const housing = cad.brep.box([w, 34, 24])
        .cut(cad.brep.cylinder(9, 32, { axis: "z" }).move(-10, 0, 0))
        .cut(cad.brep.box([16, 14, 16]).move(12, 0, 8))
        .fillet(1.6)
        .alignBottom(0);
      const knob = cad.brep.cylinder(7.5, 10, { axis: "z", fillet: 1.0 }).move(-10, 17, 15);
      return {
        title: "CNC Filleted B-Rep Block",
        fabrication: "cnc",
        parts: [
          { id: "housing", name: "Machined Housing", solid: housing, color: "#cfd6de", material: "metal", fabrication: "cnc" },
          { id: "knob", name: "Turned Brass Knob", solid: knob, color: "#d1a554", material: "brass", fabrication: "cnc" },
        ],
      };
    `;

    const compiled = await executeCadScriptWithBrepSupport(brepScript);
    expect(compiled.ok).toBe(true);
    expect(compiled.usedBrep).toBe(true);
    expect(compiled.parts).toHaveLength(2);
    expect(compiled.parts[0]!.mesh.volumeMm3).toBeGreaterThan(20_000);

    const exported = await exportBuild3DToAnalyticSTEP({
      spec: compiled.spec!,
      cadScript: brepScript,
    });
    expect(exported.analyticShapeCount).toBe(2);
    expect(exported.stepText).toContain("ISO-10303-21;");
    expect(exported.stepText).toContain("CYLINDRICAL_SURFACE");
    expect(exported.stepText).toContain("TOROIDAL_SURFACE");
    expect(exported.stepText).not.toContain("FACETED_BREP");
  });
});
