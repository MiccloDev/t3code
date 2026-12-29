import type { AssemblyMassProperties } from "@t3tools/shared/build3dAnalysis";
import type { Build3DSource } from "@t3tools/shared/build3dAssembly";
import { generateBuild3DBlueprintSvg } from "@t3tools/shared/build3dDrawing";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { placeParts, write3mf, writeStl } from "@t3tools/shared/build3dPrint";
import JSZip from "jszip";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { buildAssemblyScene, layoutPrintPlates } from "./build3dGeometry";
import type { PlateLayout } from "./build3dPrinters";
import {
  expandPatternInstances,
  inferPartFabrication,
  type Build3DCutout,
  type Build3DPart,
  type Build3DSpec,
} from "./build3dSchema";
import { runBuild3DTask } from "./build3dWorkerClient";

type CompiledMeshes = ReadonlyMap<string, CompiledManifoldMesh>;

export interface ExportedFile {
  readonly filename: string;
  readonly blob: Blob;
  /** Names of parts that the file should have but does not. */
  readonly leftOut?: ReadonlyArray<string>;
}

function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return slug || "t3-3d-build";
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

export function exportBuild3DToSTL(
  spec: Build3DSpec,
  compiledMeshes: CompiledMeshes,
  filenameSuffix = "",
): ExportedFile {
  return {
    filename: `${slugify(spec.title)}${filenameSuffix}.stl`,
    blob: new Blob([writeStl(placeParts(spec, compiledMeshes))], { type: "model/stl" }),
  };
}

/** A part by itself, lying the way it prints best. */
function layPartFlat(
  spec: Build3DSpec,
  part: Build3DPart,
  compiledMeshes: CompiledMeshes,
  autoOrient = true,
): Build3DSpec {
  const { plates } = layoutPrintPlates({ ...spec, parts: [part] }, [256, 256, 256], {
    includeAll: true,
    compiledMeshes,
    autoOrient,
  });
  return plates[0]!.spec;
}

export function exportSinglePartToSTL(
  spec: Build3DSpec,
  part: Build3DPart,
  compiledMeshes: CompiledMeshes,
): ExportedFile {
  const flat = layPartFlat(spec, part, compiledMeshes);
  return exportBuild3DToSTL(flat, compiledMeshes, `-${slugify(part.name)}`);
}

export async function exportPrintablePartsZip(
  spec: Build3DSpec,
  compiledMeshes: CompiledMeshes,
  autoOrient: boolean,
): Promise<ExportedFile> {
  const zip = new JSZip();
  const printable = spec.parts.filter(
    (part) => inferPartFabrication(part, spec.fabrication) === "3d-print",
  );
  for (const part of printable.length > 0 ? printable : spec.parts) {
    const flat = layPartFlat(spec, part, compiledMeshes, autoOrient);
    const name = slugify(part.name);
    let unique = name;
    for (let copy = 2; zip.file(`${unique}.stl`); copy += 1) unique = `${name}-${copy}`;
    zip.file(`${unique}.stl`, writeStl(placeParts(flat, compiledMeshes)));
  }
  return {
    filename: `${slugify(spec.title)}-printable-stls.zip`,
    blob: await zip.generateAsync({ type: "blob", compression: "DEFLATE" }),
  };
}

export async function exportBuild3DToGLB(
  spec: Build3DSpec,
  compiledMeshes: CompiledMeshes | null,
): Promise<ExportedFile> {
  const { root, entries } = buildAssemblyScene(spec, compiledMeshes);
  root.updateMatrixWorld(true);
  const model = new THREE.Group();
  model.name = spec.title;
  for (const { mesh, baseMaterial, part } of entries) {
    const placed = new THREE.Mesh(
      mesh.geometry.clone().applyMatrix4(mesh.matrixWorld),
      baseMaterial.clone(),
    );
    placed.name = part.name;
    model.add(placed);
  }
  const result = await new GLTFExporter().parseAsync(model, { binary: true });
  for (const group of [root, model]) {
    group.traverse((item) => {
      if (!(item instanceof THREE.Mesh || item instanceof THREE.LineSegments)) return;
      item.geometry.dispose();
      for (const material of [item.material].flat()) material.dispose();
    });
  }
  return {
    filename: `${slugify(spec.title)}.glb`,
    blob: new Blob([result instanceof ArrayBuffer ? result : JSON.stringify(result)], {
      type: "model/gltf-binary",
    }),
  };
}

/** With a bed, the parts are around the middle of it, as they are on a plate. */
export async function exportBuild3DTo3MF(
  spec: Build3DSpec,
  compiledMeshes: CompiledMeshes,
  options?: {
    readonly filenameSuffix?: string;
    readonly bedMm?: readonly [number, number, number];
  },
): Promise<ExportedFile> {
  const zip = new JSZip();
  const [width, depth] = options?.bedMm ?? [0, 0];
  const files = write3mf(spec.title, placeParts(spec, compiledMeshes), [width / 2, depth / 2, 0]);
  for (const [path, text] of Object.entries(files)) zip.file(path, text);
  return {
    filename: `${slugify(spec.title)}${options?.filenameSuffix ?? ""}.3mf`,
    blob: await zip.generateAsync({
      type: "blob",
      compression: "DEFLATE",
      mimeType: "model/3mf",
    }),
  };
}

/** A print plate, laid out around the middle of its printer's bed. */
export function exportPlateTo3MF(
  plate: PlateLayout["plates"][number],
  compiledMeshes: CompiledMeshes,
  bedMm: readonly [number, number, number],
): Promise<ExportedFile> {
  const filenameSuffix = `-plate-${plate.index + 1}`;
  return exportBuild3DTo3MF(plate.spec, compiledMeshes, { filenameSuffix, bedMm });
}

/** Files for CAD programs and laser cutters, made from the exact solids that only the worker has. */
export async function exportExactBuild3D(
  format: "step" | "dxf",
  spec: Build3DSpec,
  source: Build3DSource,
): Promise<ExportedFile> {
  const { text, leftOut } = await runBuild3DTask({
    kind: "export",
    format,
    source,
    spec,
    savedAt: new Date().toISOString(),
  });
  return {
    filename: `${slugify(spec.title)}.${format}`,
    blob: new Blob([text], { type: format === "step" ? "model/step" : "image/vnd.dxf" }),
    leftOut,
  };
}

function pyNum(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(4)).toString() : "0";
}

function build123dCutoutExpr(cutout: Build3DCutout): string {
  const [w, h, d] = cutout.size;
  if (cutout.shape === "cylinder") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- generated Python build123d CAD expression
    return `Rot(90, 0, 0) * Cylinder(radius=${pyNum(w / 2)}, height=${pyNum(h)})`;
  }
  if (cutout.shape === "sphere") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- generated Python build123d CAD expression
    return `Sphere(radius=${pyNum(Math.max(w, h, d) / 2)})`;
  }
  if (cutout.shape === "rounded-rect") {
    const r = cutout.cornerRadius ?? Math.min(w, h) * 0.2;
    // oxlint-disable-next-line t3code/no-untranslated-copy -- generated Python build123d CAD expression
    return `Rot(90, 0, 0) * extrude(RectangleRounded(${pyNum(w)}, ${pyNum(h)}, ${pyNum(r)}), amount=${pyNum(d)}, both=True)`;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- generated Python build123d CAD expression
  return `Box(${pyNum(w)}, ${pyNum(d)}, ${pyNum(h)})`;
}

function build123dBaseSolidLines(part: Build3DPart, varName: string): string[] {
  const [w, h, d] = part.size;
  const lines: string[] = [];

  if (part.shape === "rounded-rect") {
    const r = part.cornerRadius ?? Math.min(w, h) * 0.14;
    lines.push(
      `with BuildSketch(Plane.XZ) as _sk_${varName}:`,
      `    RectangleRounded(${pyNum(w)}, ${pyNum(h)}, ${pyNum(r)})`,
    );
    if (part.holes) {
      for (const hole of part.holes) {
        const pts = hole.map(([x, y]) => `(${pyNum(x)}, ${pyNum(y)})`).join(", ");
        lines.push(`    Polygon([${pts}], mode=Mode.SUBTRACT)`);
      }
    }
    lines.push(`${varName} = extrude(_sk_${varName}.sketch, amount=${pyNum(d / 2)}, both=True)`);
  } else if (part.shape === "extrude" && part.points && part.points.length >= 3) {
    const pts = part.points.map(([x, y]) => `(${pyNum(x)}, ${pyNum(y)})`).join(", ");
    lines.push(`with BuildSketch(Plane.XZ) as _sk_${varName}:`, `    Polygon([${pts}])`);
    if (part.holes) {
      for (const hole of part.holes) {
        const hPts = hole.map(([x, y]) => `(${pyNum(x)}, ${pyNum(y)})`).join(", ");
        lines.push(`    Polygon([${hPts}], mode=Mode.SUBTRACT)`);
      }
    }
    lines.push(`${varName} = extrude(_sk_${varName}.sketch, amount=${pyNum(d / 2)}, both=True)`);
  } else if (part.shape === "cylinder" || part.shape === "capsule") {
    lines.push(`${varName} = Cylinder(radius=${pyNum(w / 2)}, height=${pyNum(h)})`);
  } else if (part.shape === "tube") {
    const inner = part.innerRadius ?? w * 0.25;
    lines.push(
      `${varName} = Rot(90, 0, 0) * (Cylinder(radius=${pyNum(w / 2)}, height=${pyNum(d)}) - Cylinder(radius=${pyNum(inner)}, height=${pyNum(d + 1)}))`,
    );
  } else if (part.shape === "cone") {
    lines.push(
      `${varName} = Cone(bottom_radius=${pyNum(w / 2)}, top_radius=0.01, height=${pyNum(h)})`,
    );
  } else if (part.shape === "sphere") {
    lines.push(`${varName} = Sphere(radius=${pyNum(Math.max(w, h, d) / 2)})`);
  } else if (part.shape === "torus") {
    const tubeR = Math.max(0.4, Math.min(w, h, d) * 0.22);
    const majorR = Math.max(tubeR + 0.4, w / 2 - tubeR);
    lines.push(
      `${varName} = Rot(90, 0, 0) * Torus(major_radius=${pyNum(majorR)}, minor_radius=${pyNum(tubeR)})`,
    );
  } else if (part.shape === "wedge") {
    lines.push(
      `with BuildSketch(Plane.XZ) as _sk_${varName}:`,
      `    Polygon([(${pyNum(-w / 2)}, ${pyNum(-h / 2)}), (${pyNum(w / 2)}, ${pyNum(-h / 2)}), (${pyNum(-w / 2)}, ${pyNum(h / 2)})])`,
      `${varName} = extrude(_sk_${varName}.sketch, amount=${pyNum(d / 2)}, both=True)`,
    );
  } else if (part.shape === "lathe" && part.profile && part.profile.length >= 2) {
    const pts = part.profile.map(([r, y]) => `(${pyNum(r)}, ${pyNum(y)})`).join(", ");
    lines.push(
      `with BuildSketch(Plane.XZ) as _sk_${varName}:`,
      `    with BuildLine():`,
      `        Polyline([(0, ${pyNum(part.profile[0]![1])}), ${pts}, (0, ${pyNum(part.profile[part.profile.length - 1]![1])})], close=True)`,
      `    make_face()`,
      `${varName} = revolve(_sk_${varName}.sketch, axis=Axis.Z)`,
    );
  } else {
    lines.push(`${varName} = Box(${pyNum(w)}, ${pyNum(d)}, ${pyNum(h)})`);
  }

  if (part.bevel && part.bevel > 0.1 && (part.shape === "box" || part.shape === "rounded-rect")) {
    const safeR = Math.min(part.bevel, Math.min(w, h, d) * 0.25);
    lines.push(
      `try:`,
      `    ${varName} = fillet(${varName}.edges(), radius=${pyNum(safeR)})`,
      `except Exception:`,
      `    pass`,
    );
  }

  if (part.cutouts && part.cutouts.length > 0) {
    for (const cutout of part.cutouts) {
      const opSym = cutout.op === "union" ? "+" : cutout.op === "intersect" ? "&" : "-";
      const rot = cutout.rotation ?? [0, 0, 0];
      const expr = build123dCutoutExpr(cutout);
      for (const inst of expandPatternInstances(cutout.pattern)) {
        const cx = cutout.position[0] + inst.position[0];
        const cy = cutout.position[1] + inst.position[1];
        const cz = cutout.position[2] + inst.position[2];
        const rx = rot[0] + inst.rotation[0];
        const ry = rot[1] + inst.rotation[1];
        const rz = rot[2] + inst.rotation[2];
        lines.push(
          `${varName} = ${varName} ${opSym} (Pos(${pyNum(cx)}, ${pyNum(-cz)}, ${pyNum(cy)}) * Rot(${pyNum(rx)}, ${pyNum(-rz)}, ${pyNum(ry)}) * (${expr}))`,
        );
      }
    }
  }

  return lines;
}

export function exportBuild3DToBuild123dPython(spec: Build3DSpec): ExportedFile {
  const lines: string[] = [
    `"""${spec.title}: Generated by T3 Code 3D Build for build123d (parametric STEP / STL / 3MF export)."""`,
    `from build123d import (`,
    `    Axis, Box, BuildLine, BuildSketch, Color, Compound, Cone, Cylinder, Mode, Plane,`,
    `    Polygon, Polyline, Pos, RectangleRounded, Rot, Sphere, Torus,`,
    `    export_step, export_stl, extrude, fillet, make_face, revolve`,
    `)`,
    ``,
    `parts = []`,
    `part_locs = {}`,
    ``,
  ];

  const varNameOf = (id: string) => `part_${id.replace(/[^a-zA-Z0-9_]/g, "_")}`;

  for (const part of spec.parts) {
    const varName = varNameOf(part.id);
    const [px, py, pz] = part.position;
    const [rx, ry, rz] = part.rotation ?? [0, 0, 0];
    const localLoc = `Pos(${pyNum(px)}, ${pyNum(-pz)}, ${pyNum(py)}) * Rot(${pyNum(rx)}, ${pyNum(-rz)}, ${pyNum(ry)})`;
    const parentLocExpr = part.parentId
      ? `part_locs.get(${JSON.stringify(part.parentId)}, Pos(0, 0, 0)) * (${localLoc})`
      : localLoc;

    lines.push(`# ${part.name} (${inferPartFabrication(part, spec.fabrication)})`);
    lines.push(...build123dBaseSolidLines(part, varName));
    lines.push(`part_locs[${JSON.stringify(part.id)}] = ${parentLocExpr}`);

    const instances = expandPatternInstances(part.pattern);
    for (let i = 0; i < instances.length; i += 1) {
      const inst = instances[i]!;
      const instSuffix = instances.length > 1 ? `_${i}` : "";
      const instLoc =
        instances.length > 1
          ? `part_locs[${JSON.stringify(part.id)}] * Pos(${pyNum(inst.position[0])}, ${pyNum(-inst.position[2])}, ${pyNum(inst.position[1])}) * Rot(${pyNum(inst.rotation[0])}, ${pyNum(-inst.rotation[2])}, ${pyNum(inst.rotation[1])})`
          : `part_locs[${JSON.stringify(part.id)}]`;
      lines.push(`${varName}_placed${instSuffix} = (${instLoc}) * ${varName}`);
      lines.push(`${varName}_placed${instSuffix}.label = ${JSON.stringify(part.name)}`);
      lines.push(`${varName}_placed${instSuffix}.color = Color(${JSON.stringify(part.color)})`);
      lines.push(`parts.append(${varName}_placed${instSuffix})`);
    }
    lines.push(``);
  }

  const slug = slugify(spec.title);
  lines.push(
    `assembly = Compound(label=${JSON.stringify(spec.title)}, children=parts)`,
    `export_step(assembly, "${slug}.step")`,
    `export_stl(assembly, "${slug}.stl")`,
    `print("Exported ${slug}.step and ${slug}.stl")`,
  );

  return {
    filename: `${slug}_build123d.py`,
    blob: new Blob([lines.join("\n")], { type: "text/x-python" }),
  };
}

export function exportBuild3DBlueprintSVG(
  spec: Build3DSpec,
  compiledMeshes: CompiledMeshes,
  massProps?: AssemblyMassProperties | null,
): ExportedFile {
  const svg = generateBuild3DBlueprintSvg(spec, compiledMeshes, massProps);
  return {
    filename: `${slugify(spec.title)}-blueprint.svg`,
    blob: new Blob([svg], { type: "image/svg+xml" }),
  };
}
