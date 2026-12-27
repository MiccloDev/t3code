import {
  generateBuild3DBlueprintSvg,
  type AssemblyMassProperties,
} from "@t3tools/shared/build3dAnalysis";
import { generateBuild3DGcode, type GeneratedGcodeResult } from "@t3tools/shared/build3dGcode";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { exportBuild3DToAnalyticSTEP } from "@t3tools/shared/build3dOcct";
import JSZip from "jszip";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import occtWasmUrl from "replicad-opencascadejs/wasm?url";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import { buildAssemblyScene, layoutPrintPlates } from "./build3dGeometry";
import {
  expandPatternInstances,
  inferPartFabrication,
  resolveSpecWorldTransforms,
  type Build3DCutout,
  type Build3DPart,
  type Build3DSpec,
} from "./build3dSchema";

// Proper right-handed rotation (+90° around X: (x, y, z) -> (x, -z, y)) converts Three.js Y-up
// to Z-up (Bambu Studio / PrusaSlicer / OrcaSlicer) while preserving outward triangle winding.
const Y_UP_TO_Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);

function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "t3-3d-build";
}

function disposeGroup(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) mat.dispose();
      } else {
        obj.material.dispose();
      }
    }
  });
}

function buildExportMeshGroup(
  spec: Build3DSpec,
  options?: {
    readonly zUp?: boolean | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  },
): THREE.Group {
  const { root, entries } = buildAssemblyScene(spec, options?.compiledMeshes);
  const exportGroup = new THREE.Group();
  exportGroup.name = spec.title;
  root.updateMatrixWorld(true);
  const zUp = options?.zUp === true;

  for (const entry of entries) {
    const clonedGeom = entry.mesh.geometry.clone();
    clonedGeom.applyMatrix4(entry.mesh.matrixWorld);
    if (zUp) {
      clonedGeom.applyMatrix4(Y_UP_TO_Z_UP);
    }
    const clonedMesh = new THREE.Mesh(clonedGeom, entry.baseMaterial.clone());
    clonedMesh.name = entry.part.name;
    exportGroup.add(clonedMesh);
  }
  disposeGroup(root);
  return exportGroup;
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
  options?: {
    readonly filenameSuffix?: string | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  },
): { filename: string; blob: Blob } {
  const group = buildExportMeshGroup(spec, {
    zUp: true,
    compiledMeshes: options?.compiledMeshes,
  });
  const exporter = new STLExporter();
  const dataView = exporter.parse(group, { binary: true });
  disposeGroup(group);
  const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
  const suffix = options?.filenameSuffix ? `-${options.filenameSuffix}` : "";
  return {
    filename: `${slugify(spec.title)}${suffix}.stl`,
    blob: new Blob([bytes], { type: "model/stl" }),
  };
}

export function exportSinglePartToSTL(
  spec: Build3DSpec,
  partId: string,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
): { filename: string; blob: Blob } | null {
  const part = spec.parts.find((item) => item.id === partId);
  if (!part) return null;
  const singleSpec: Build3DSpec = {
    ...spec,
    title: `${spec.title}-${part.id}`,
    parts: [{ ...part, parentId: undefined, position: [0, part.size[1] / 2, 0] }],
  };
  return exportBuild3DToSTL(singleSpec, { compiledMeshes });
}

export async function exportPrintablePartsZip(
  spec: Build3DSpec,
  bedMm: readonly [number, number, number] = [256, 256, 256],
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
): Promise<{ filename: string; blob: Blob }> {
  const zip = new JSZip();
  const printable = spec.parts.filter(
    (part) => inferPartFabrication(part, spec.fabrication) === "3d-print",
  );
  const sourceParts = printable.length > 0 ? printable : spec.parts;
  const exporter = new STLExporter();

  for (const part of sourceParts) {
    const flatSpec = layoutPrintPlates({ ...spec, parts: [part] }, bedMm, {
      includeAll: true,
    }).plates[0]?.spec;
    const single = flatSpec ?? {
      ...spec,
      parts: [{ ...part, parentId: undefined, position: [0, part.size[1] / 2, 0] }],
    };
    const group = buildExportMeshGroup(single, { zUp: true, compiledMeshes });
    const dataView = exporter.parse(group, { binary: true });
    disposeGroup(group);
    const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
    zip.file(`${slugify(part.id)}.stl`, bytes);
  }

  const blob = await zip.generateAsync({ type: "blob" });
  return {
    filename: `${slugify(spec.title)}-printable-stls.zip`,
    blob,
  };
}

export async function exportBuild3DToGLB(
  spec: Build3DSpec,
  compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null,
): Promise<{ filename: string; blob: Blob }> {
  const group = buildExportMeshGroup(spec, { zUp: false, compiledMeshes });
  const exporter = new GLTFExporter();
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      group,
      (result) => {
        if (result instanceof ArrayBuffer) {
          resolve(result);
        } else {
          const json = new TextEncoder().encode(JSON.stringify(result));
          resolve(json.buffer);
        }
      },
      (error) => reject(error),
      { binary: true },
    );
  });
  disposeGroup(group);
  return {
    filename: `${slugify(spec.title)}.glb`,
    blob: new Blob([buffer], { type: "model/gltf-binary" }),
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function meshTo3mfXmlObject(mesh: THREE.Mesh, objectId: number, materialIndex: number): string {
  const geom = mesh.geometry;
  const pos = geom.getAttribute("position");
  const index = geom.getIndex();
  const vertices: string[] = [];
  // Mesh is already transformed by right-handed Y_UP_TO_Z_UP, so coordinates & winding are exact.
  for (let i = 0; i < pos.count; i += 1) {
    vertices.push(
      `          <vertex x="${pos.getX(i).toFixed(4)}" y="${pos.getY(i).toFixed(4)}" z="${pos.getZ(i).toFixed(4)}" />`,
    );
  }
  const triangles: string[] = [];
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      triangles.push(
        `          <triangle v1="${index.getX(i)}" v2="${index.getX(i + 1)}" v3="${index.getX(i + 2)}" />`,
      );
    }
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      triangles.push(`          <triangle v1="${i}" v2="${i + 1}" v3="${i + 2}" />`);
    }
  }
  return [
    `    <object id="${objectId}" name="${escapeXml(mesh.name)}" type="model" pid="1" pindex="${materialIndex}">`,
    `      <mesh>`,
    `        <vertices>`,
    ...vertices,
    `        </vertices>`,
    `        <triangles>`,
    ...triangles,
    `        </triangles>`,
    `      </mesh>`,
    `    </object>`,
  ].join("\n");
}

export async function exportBuild3DTo3MF(
  spec: Build3DSpec,
  options?: {
    readonly filenameSuffix?: string | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  },
): Promise<{ filename: string; blob: Blob }> {
  const group = buildExportMeshGroup(spec, {
    zUp: true,
    compiledMeshes: options?.compiledMeshes,
  });
  const meshes: THREE.Mesh[] = [];
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) meshes.push(obj);
  });

  const baseMaterials = meshes.map((mesh, idx) => {
    const color =
      mesh.material instanceof THREE.MeshStandardMaterial
        ? `#${mesh.material.color.getHexString().toUpperCase()}FF`
        : "#CCCCCCFF";
    return `      <base name="${escapeXml(mesh.name || `Material ${idx + 1}`)}" displaycolor="${color}" />`;
  });

  const objectXmls = meshes.map((mesh, idx) => meshTo3mfXmlObject(mesh, idx + 2, idx));
  const buildItems = meshes.map((_, idx) => `    <item objectid="${idx + 2}" />`);
  disposeGroup(group);

  const modelXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`,
    `  <resources>`,
    `    <basematerials id="1">`,
    ...baseMaterials,
    `    </basematerials>`,
    ...objectXmls,
    `  </resources>`,
    `  <build>`,
    ...buildItems,
    `  </build>`,
    `</model>`,
  ].join("\n");

  const contentTypes = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`,
    `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />`,
    `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />`,
    `</Types>`,
  ].join("\n");

  const rels = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`,
    `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />`,
    `</Relationships>`,
  ].join("\n");

  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypes);
  zip.file("_rels/.rels", rels);
  zip.file("3D/3dmodel.model", modelXml);
  const blob = await zip.generateAsync({ type: "blob" });
  const suffix = options?.filenameSuffix ? `-${options.filenameSuffix}` : "";
  return {
    filename: `${slugify(spec.title)}${suffix}.3mf`,
    blob,
  };
}

function escapeStepString(value: string): string {
  return value.replaceAll("'", "''").replace(/[^\x20-\x7E]/g, "");
}

/**
 * Exports a valid ISO 10303-21 STEP (AP214 FACETED_BREP) CAD file directly from the
 * watertight Z-up millimeter Manifold meshes with named closed shells per part.
 */
export function exportBuild3DToSTEP(
  spec: Build3DSpec,
  options?: {
    readonly filenameSuffix?: string | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  },
): { filename: string; blob: Blob } {
  const group = buildExportMeshGroup(spec, {
    zUp: true,
    compiledMeshes: options?.compiledMeshes,
  });

  const entities: string[] = [];
  let nextId = 1;
  const add = (expr: string): number => {
    const id = nextId;
    nextId += 1;
    entities.push(`#${id}=${expr};`);
    return id;
  };

  const ctx = add("APPLICATION_CONTEXT('automotive design')");
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${ctx})`);
  const lenUnit = add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))");
  const angUnit = add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))");
  const solidUnit = add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())");
  const unc = add(
    `UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.01),#${lenUnit},'distance_accuracy_value','confusion accuracy')`,
  );
  const geomCtx = add(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenUnit},#${angUnit},#${solidUnit}))REPRESENTATION_CONTEXT('Context3D','3D Context'))`,
  );
  const origin = add("CARTESIAN_POINT('',(0.,0.,0.))");
  const axisZ = add("DIRECTION('',(0.,0.,1.))");
  const axisX = add("DIRECTION('',(1.,0.,0.))");
  const worldPlacement = add(`AXIS2_PLACEMENT_3D('',#${origin},#${axisZ},#${axisX})`);

  const brepIds: number[] = [];

  group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry;
    const pos = geom.getAttribute("position");
    if (!pos || pos.count < 3) return;
    const index = geom.getIndex();

    // Deduplicate vertices to 0.001mm so FACETED_BREP shells stay compact and topologically closed.
    const vertMap = new Map<string, number>();
    const getVertId = (vIdx: number): number => {
      const x = pos.getX(vIdx);
      const y = pos.getY(vIdx);
      const z = pos.getZ(vIdx);
      const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
      const existing = vertMap.get(key);
      if (existing !== undefined) return existing;
      const id = add(`CARTESIAN_POINT('',(${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}))`);
      vertMap.set(key, id);
      return id;
    };

    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    const faceIds: number[] = [];
    for (let t = 0; t < triCount; t += 1) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const p0 = getVertId(i0);
      const p1 = getVertId(i1);
      const p2 = getVertId(i2);
      if (p0 === p1 || p1 === p2 || p2 === p0) continue;
      const loopId = add(`POLY_LOOP('',(#${p0},#${p1},#${p2}))`);
      const boundId = add(`FACE_OUTER_BOUND('',#${loopId},.T.)`);
      const faceId = add(`FACE_SURFACE('',(#${boundId}),$,.T.)`);
      faceIds.push(faceId);
    }

    if (faceIds.length > 0) {
      const shellId = add(`CLOSED_SHELL('',(${faceIds.map((id) => `#${id}`).join(",")}))`);
      const brepId = add(`FACETED_BREP('${escapeStepString(obj.name || "Part")}',#${shellId})`);
      brepIds.push(brepId);
    }
  });

  disposeGroup(group);

  const prodName = escapeStepString(spec.title);
  const prod = add(
    `PRODUCT('${prodName}','${prodName}','',(#${add(`PRODUCT_CONTEXT('',#${ctx},'mechanical')`)}))`,
  );
  const pdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pd = add(
    `PRODUCT_DEFINITION('design','',#${pdf},#${add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${ctx},'design')`)})`,
  );
  const pds = add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const shapeRep = add(
    `FACETED_BREP_SHAPE_REPRESENTATION('${prodName}',(#${worldPlacement}${brepIds.length > 0 ? "," + brepIds.map((id) => `#${id}`).join(",") : ""}),#${geomCtx})`,
  );
  add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${shapeRep})`);

  const isoNow = new Date().toISOString().slice(0, 19);
  const stepText = [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION(('T3 Code Watertight Manifold CAD Export'),'2;1');`,
    `FILE_NAME('${slugify(spec.title)}.step','${isoNow}',('T3 Code'),('T3 Code'),'T3 Code Manifold-3D','T3 Code','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...entities,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");

  const suffix = options?.filenameSuffix ? `-${options.filenameSuffix}` : "";
  return {
    filename: `${slugify(spec.title)}${suffix}.step`,
    blob: new Blob([stepText], { type: "application/step" }),
  };
}

function roundedRectPolyline2D(
  w: number,
  h: number,
  radius: number,
  segsPerCorner = 6,
): Array<[number, number]> {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.min(Math.max(0, radius), hw * 0.95, hh * 0.95);
  if (r <= 0.05) {
    return [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ];
  }
  const corners: Array<[number, number, number, number]> = [
    [hw - r, -hh + r, -Math.PI / 2, 0],
    [hw - r, hh - r, 0, Math.PI / 2],
    [-hw + r, hh - r, Math.PI / 2, Math.PI],
    [-hw + r, -hh + r, Math.PI, (Math.PI * 3) / 2],
  ];
  const pts: Array<[number, number]> = [];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= segsPerCorner; i += 1) {
      const a = a0 + ((a1 - a0) * i) / segsPerCorner;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return pts;
}

function pushDxfLoop(
  entities: string[],
  layer: string,
  pts: ReadonlyArray<readonly [number, number]>,
  offsetX: number,
  offsetY: number,
): void {
  if (pts.length < 2) return;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    entities.push(
      `0\nLINE\n8\n${layer}\n10\n${(a[0] + offsetX).toFixed(3)}\n20\n${(a[1] + offsetY).toFixed(3)}\n11\n${(b[0] + offsetX).toFixed(3)}\n21\n${(b[1] + offsetY).toFixed(3)}`,
    );
  }
}

export function exportBuild3DToDXF(spec: Build3DSpec): { filename: string; blob: Blob } {
  const entities: string[] = [];
  const laserParts = spec.parts.filter(
    (part) => inferPartFabrication(part, spec.fabrication) === "laser-cut",
  );
  const partsToExport = laserParts.length > 0 ? laserParts : spec.parts;
  const worldMap = resolveSpecWorldTransforms(spec);

  for (const part of partsToExport) {
    const resolved = worldMap.get(part.id);
    const [w, h, d] = part.size;
    const cx = resolved ? resolved.worldCenter[0] : part.position[0];
    const cy = resolved ? resolved.worldCenter[1] : part.position[1];
    const instances = expandPatternInstances(part.pattern);

    for (const inst of instances) {
      const ox = cx + inst.position[0];
      const oy = cy + inst.position[1];
      if (part.shape === "extrude" && part.points && part.points.length >= 3) {
        pushDxfLoop(entities, part.id, part.points, ox, oy);
        if (part.holes) {
          for (const hole of part.holes) pushDxfLoop(entities, part.id, hole, ox, oy);
        }
      } else if (part.shape === "rounded-rect") {
        const outline = roundedRectPolyline2D(w, h, part.cornerRadius ?? Math.min(w, h) * 0.14);
        pushDxfLoop(entities, part.id, outline, ox, oy);
        if (part.holes) {
          for (const hole of part.holes) pushDxfLoop(entities, part.id, hole, ox, oy);
        }
      } else if (part.shape === "cylinder" || part.shape === "tube" || part.shape === "sphere") {
        entities.push(
          `0\nCIRCLE\n8\n${part.id}\n10\n${ox.toFixed(3)}\n20\n${oy.toFixed(3)}\n40\n${(w / 2).toFixed(3)}`,
        );
        if (part.shape === "tube" && part.innerRadius) {
          entities.push(
            `0\nCIRCLE\n8\n${part.id}\n10\n${ox.toFixed(3)}\n20\n${oy.toFixed(3)}\n40\n${part.innerRadius.toFixed(3)}`,
          );
        }
      } else if (part.shape === "wedge") {
        pushDxfLoop(
          entities,
          part.id,
          [
            [-w / 2, -h / 2],
            [w / 2, -h / 2],
            [-w / 2, h / 2],
          ],
          ox,
          oy,
        );
      } else {
        const projH = d < h ? h : d;
        pushDxfLoop(
          entities,
          part.id,
          roundedRectPolyline2D(w, projH, Math.min(part.bevel ?? 0, Math.min(w, projH) * 0.25)),
          ox,
          oy,
        );
      }
      if (part.cutouts) {
        for (const cut of part.cutouts) {
          if (cut.op !== undefined && cut.op !== "subtract") continue;
          for (const ci of expandPatternInstances(cut.pattern)) {
            const cutX = ox + cut.position[0] + ci.position[0];
            const cutY = oy + cut.position[1] + ci.position[1];
            if (cut.shape === "cylinder") {
              entities.push(
                `0\nCIRCLE\n8\n${part.id}_cut\n10\n${cutX.toFixed(3)}\n20\n${cutY.toFixed(3)}\n40\n${(cut.size[0] / 2).toFixed(3)}`,
              );
            } else {
              pushDxfLoop(
                entities,
                `${part.id}_cut`,
                roundedRectPolyline2D(cut.size[0], cut.size[1], cut.cornerRadius ?? cut.bevel ?? 0),
                cutX,
                cutY,
              );
            }
          }
        }
      }
    }
  }

  const dxf = `0\nSECTION\n2\nENTITIES\n${entities.join("\n")}\n0\nENDSEC\n0\nEOF\n`;
  return {
    filename: `${slugify(spec.title)}.dxf`,
    blob: new Blob([dxf], { type: "application/dxf" }),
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

export function exportBuild3DToBuild123dPython(spec: Build3DSpec): {
  filename: string;
  blob: Blob;
} {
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

/**
 * Lazily loads OpenCASCADE B-Rep WASM to export a true analytic ISO 10303-21 NURBS `.step`
 * file (`CYLINDRICAL_SURFACE`, `TOROIDAL_SURFACE`, `PLANE`), falling back cleanly to
 * Manifold `FACETED_BREP` STEP if any exotic geometry fails analytic conversion.
 */
export async function exportBuild3DToAnalyticSTEPAsync(
  spec: Build3DSpec,
  options?: {
    readonly cadScript?: string | undefined;
    readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
    readonly compiledMeshes?: ReadonlyMap<string, CompiledManifoldMesh> | null | undefined;
  },
): Promise<{ filename: string; blob: Blob; analytic: boolean }> {
  try {
    const res = await exportBuild3DToAnalyticSTEP(
      {
        spec,
        cadScript: options?.cadScript,
        paramOverrides: options?.paramOverrides,
      },
      {
        occtWasmUrl,
        loadOcctModules: () => Promise.all([import("replicad-opencascadejs"), import("replicad")]),
      },
    );
    if (res.stepText.includes("ISO-10303-21;") && res.analyticShapeCount > 0) {
      return {
        filename: `${slugify(spec.title)}-analytic.step`,
        blob: new Blob([res.stepText], { type: "application/step" }),
        analytic: true,
      };
    }
  } catch {
    // Graceful fallback to faceted Manifold STEP below
  }
  const fallback = exportBuild3DToSTEP(spec, { compiledMeshes: options?.compiledMeshes });
  return { ...fallback, analytic: false };
}

export function exportBuild3DBlueprintSVG(
  spec: Build3DSpec,
  compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh>,
  massProps?: AssemblyMassProperties | null,
): { filename: string; blob: Blob; svg: string } {
  const svg = generateBuild3DBlueprintSvg(spec, compiledMeshes, massProps);
  return {
    filename: `${slugify(spec.title)}-blueprint.svg`,
    blob: new Blob([svg], { type: "image/svg+xml" }),
    svg,
  };
}

export async function exportBuild3DToGcodeAsync(
  plateSpec: Build3DSpec,
  compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh>,
  bedMm: readonly [number, number, number] = [256, 256, 256],
): Promise<{ filename: string; blob: Blob; meta: GeneratedGcodeResult }> {
  const meta = await generateBuild3DGcode(plateSpec, compiledMeshes, {
    bedMm,
    layerHeightMm: 0.2,
    wasmUrl: manifoldWasmUrl,
  });
  return {
    filename: `${slugify(plateSpec.title)}.gcode`,
    blob: new Blob([meta.gcode], { type: "text/x-gcode" }),
    meta,
  };
}
