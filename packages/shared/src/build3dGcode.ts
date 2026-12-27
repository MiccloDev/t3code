import type { Build3DSpec } from "./build3d.ts";
import { sliceAssemblyLayerToolpaths, type CompiledManifoldMesh } from "./build3dManifold.ts";

export interface GcodeExportOptions {
  readonly bedMm?: readonly [number, number, number] | undefined;
  readonly layerHeightMm?: number | undefined;
  readonly nozzleMm?: number | undefined;
  readonly filamentDiameterMm?: number | undefined;
  readonly nozzleTempC?: number | undefined;
  readonly bedTempC?: number | undefined;
  readonly printSpeedMmS?: number | undefined;
  readonly travelSpeedMmS?: number | undefined;
  readonly wasmUrl?: string | undefined;
  readonly maxLayers?: number | undefined;
}

export interface GeneratedGcodeResult {
  readonly gcode: string;
  readonly layerCount: number;
  readonly filamentMeters: number;
  readonly filamentGrams: number;
  readonly estimatedMinutes: number;
}

/**
 * Generates genuine slicer-ready FDM G-code (Marlin / Bambu / Klipper compatible) directly
 * from C++ Manifold horizontal layer slices (outer wall, inner wall, and alternating ±45° infill)
 * with volumetric filament extrusion math, retractions, bed centering, and accurate print timing.
 */
export async function generateBuild3DGcode(
  plateSpec: Build3DSpec,
  meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>,
  options?: GcodeExportOptions,
): Promise<GeneratedGcodeResult> {
  const bed = options?.bedMm ?? [256, 256, 256];
  const bedCx = bed[0] / 2;
  const bedCy = bed[1] / 2;
  const layerH = Math.max(0.12, Math.min(0.32, options?.layerHeightMm ?? 0.2));
  const nozzle = Math.max(0.2, options?.nozzleMm ?? 0.42);
  const filamentD = options?.filamentDiameterMm ?? 1.75;
  const nozzleTemp = options?.nozzleTempC ?? 215;
  const bedTemp = options?.bedTempC ?? 60;
  const printFeed = Math.round((options?.printSpeedMmS ?? 65) * 60);
  const firstLayerFeed = Math.round(28 * 60);
  const travelFeed = Math.round((options?.travelSpeedMmS ?? 180) * 60);

  // Volumetric filament multiplier (mm filament per mm extruded path)
  const filamentArea = Math.PI * (filamentD / 2) ** 2;
  const ePerMm = (nozzle * layerH) / filamentArea;

  // Estimate plate top Z height
  let maxH = 0;
  for (const part of plateSpec.parts) {
    const rot = part.rotation ?? [0, 0, 0];
    const [w, h, d] = part.size;
    const approxH = Math.abs(rot[0]) === 90 ? d : Math.abs(rot[2]) === 90 ? w : h;
    maxH = Math.max(maxH, part.position[1] + approxH / 2);
  }
  const totalLayers = Math.max(
    1,
    Math.min(options?.maxLayers ?? 260, Math.ceil(Math.max(layerH, maxH) / layerH)),
  );

  const bodyLines: string[] = [];
  let eTotal = 0;
  let printSeconds = 95; // heat-up + homing + prime overhead
  let curX = 0;
  let curY = 0;
  let retracted = false;

  const moveTravel = (tx: number, ty: number) => {
    const dx = tx - curX;
    const dy = ty - curY;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.05) return;
    if (dist > 1.8 && !retracted) {
      eTotal -= 0.8;
      bodyLines.push(`G1 E${eTotal.toFixed(4)} F2400 ; retract`);
      retracted = true;
    }
    bodyLines.push(`G0 F${travelFeed} X${tx.toFixed(2)} Y${ty.toFixed(2)}`);
    printSeconds += dist / (travelFeed / 60);
    curX = tx;
    curY = ty;
    if (retracted) {
      eTotal += 0.8;
      bodyLines.push(`G1 E${eTotal.toFixed(4)} F2400 ; unretract`);
      retracted = false;
    }
  };

  const extrudeTo = (tx: number, ty: number, feed: number) => {
    const dist = Math.hypot(tx - curX, ty - curY);
    if (dist < 0.02) return;
    eTotal += dist * ePerMm;
    bodyLines.push(`G1 F${feed} X${tx.toFixed(2)} Y${ty.toFixed(2)} E${eTotal.toFixed(4)}`);
    printSeconds += dist / (feed / 60);
    curX = tx;
    curY = ty;
  };

  let slicedLayers = 0;
  for (let layerIdx = 0; layerIdx < totalLayers; layerIdx += 1) {
    const zMm = Number(((layerIdx + 1) * layerH).toFixed(2));
    const sliceY = Number((layerIdx * layerH + layerH * 0.5).toFixed(3));
    const tp = await sliceAssemblyLayerToolpaths(plateSpec, meshesByPartId, sliceY, {
      wasmUrl: options?.wasmUrl,
      infillSpacingMm: 3.4,
    });
    if (
      tp.outerLoops.length === 0 &&
      tp.innerLoops.length === 0 &&
      tp.infillSegments.length === 0
    ) {
      if (layerIdx > 4) break;
      continue;
    }
    slicedLayers += 1;
    const feed = layerIdx === 0 ? firstLayerFeed : printFeed;
    bodyLines.push(`;LAYER:${layerIdx}`, `G0 Z${zMm.toFixed(2)} F900`);
    if (layerIdx === 1) {
      bodyLines.push("M106 S255 ; cooling fan on");
    }

    if (tp.innerLoops.length > 0) {
      bodyLines.push(";TYPE:WALL-INNER");
      for (const loop of tp.innerLoops) {
        if (loop.points.length < 3) continue;
        const p0 = loop.points[0]!;
        moveTravel(bedCx + p0[0], bedCy - p0[1]);
        for (let i = 1; i < loop.points.length; i += 1) {
          const p = loop.points[i]!;
          extrudeTo(bedCx + p[0], bedCy - p[1], feed);
        }
        extrudeTo(bedCx + p0[0], bedCy - p0[1], feed);
      }
    }

    if (tp.outerLoops.length > 0) {
      bodyLines.push(";TYPE:WALL-OUTER");
      const outerFeed = Math.round(feed * 0.78);
      for (const loop of tp.outerLoops) {
        if (loop.points.length < 3) continue;
        const p0 = loop.points[0]!;
        moveTravel(bedCx + p0[0], bedCy - p0[1]);
        for (let i = 1; i < loop.points.length; i += 1) {
          const p = loop.points[i]!;
          extrudeTo(bedCx + p[0], bedCy - p[1], outerFeed);
        }
        extrudeTo(bedCx + p0[0], bedCy - p0[1], outerFeed);
      }
    }

    if (tp.infillSegments.length > 0) {
      bodyLines.push(";TYPE:FILL");
      const infillFeed = Math.round(feed * 1.15);
      for (const [x0, z0, x1, z1] of tp.infillSegments) {
        moveTravel(bedCx + x0, bedCy - z0);
        extrudeTo(bedCx + x1, bedCy - z1, infillFeed);
      }
    }
  }

  const filamentMeters = Number((Math.max(0, eTotal) / 1000).toFixed(2));
  const filamentVolCm3 = (Math.max(0, eTotal) * filamentArea) / 1000;
  const filamentGrams = Number((filamentVolCm3 * 1.24).toFixed(1));
  const estimatedMinutes = Math.max(1, Math.round(printSeconds / 60));

  const header = [
    `; Generated by T3 Code 3D Build (Manifold-3D Slicer)`,
    `; Model: ${plateSpec.title}`,
    `; Bed: ${bed[0]}x${bed[1]}x${bed[2]} mm | Layer Height: ${layerH} mm | Nozzle: ${nozzle} mm`,
    `; Layers: ${slicedLayers} | Filament: ${filamentMeters} m (~${filamentGrams} g PLA) | Est. Time: ${Math.floor(estimatedMinutes / 60)}h ${estimatedMinutes % 60}m`,
    `G90 ; absolute positioning`,
    `M82 ; absolute extrusion mode`,
    `M140 S${bedTemp} ; set bed temp`,
    `M104 S${nozzleTemp} ; set nozzle temp`,
    `G28 ; home all axes`,
    `M190 S${bedTemp} ; wait for bed`,
    `M109 S${nozzleTemp} ; wait for nozzle`,
    `G92 E0 ; reset extruder`,
    `G0 Z2.0 F1200`,
    `G0 X10.0 Y10.0 Z0.28 F3000`,
    `G1 X110.0 Y10.0 E12.0 F1200 ; prime line`,
    `G92 E0`,
  ];

  const footer = [
    `; End G-code`,
    `M107 ; fan off`,
    `G91 ; relative positioning`,
    `G1 E-2.0 F2400 ; final retract`,
    `G0 Z10.0 F1200 ; lift nozzle`,
    `G90 ; absolute positioning`,
    `G0 X0 Y${Math.max(20, bed[1] - 20).toFixed(1)} F3600 ; present print`,
    `M104 S0 ; hotend off`,
    `M140 S0 ; bed off`,
    `M84 ; disable steppers`,
  ];

  return {
    gcode: [...header, ...bodyLines, ...footer].join("\n"),
    layerCount: slicedLayers,
    filamentMeters,
    filamentGrams,
    estimatedMinutes,
  };
}
