import JSZip from "jszip";
import * as THREE from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import { buildAssemblyScene } from "./build3dGeometry";
import type { Build3DSpec } from "./build3dSchema";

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

function buildExportMeshGroup(spec: Build3DSpec): THREE.Group {
  const { root, entries } = buildAssemblyScene(spec);
  const exportGroup = new THREE.Group();
  exportGroup.name = spec.title;
  root.updateMatrixWorld(true);
  for (const entry of entries) {
    const clonedGeom = entry.mesh.geometry.clone();
    clonedGeom.applyMatrix4(entry.mesh.matrixWorld);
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

export function exportBuild3DToSTL(spec: Build3DSpec): { filename: string; blob: Blob } {
  const group = buildExportMeshGroup(spec);
  const exporter = new STLExporter();
  const dataView = exporter.parse(group, { binary: true });
  disposeGroup(group);
  const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
  return {
    filename: `${slugify(spec.title)}.stl`,
    blob: new Blob([bytes], { type: "model/stl" }),
  };
}

export function exportSinglePartToSTL(
  spec: Build3DSpec,
  partId: string,
): { filename: string; blob: Blob } | null {
  const part = spec.parts.find((item) => item.id === partId);
  if (!part) return null;
  const singleSpec: Build3DSpec = {
    ...spec,
    title: `${spec.title}-${part.id}`,
    parts: [{ ...part, position: [0, part.size[1] / 2, 0] }],
  };
  return exportBuild3DToSTL(singleSpec);
}

export async function exportBuild3DToGLB(
  spec: Build3DSpec,
): Promise<{ filename: string; blob: Blob }> {
  const group = buildExportMeshGroup(spec);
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
  for (let i = 0; i < pos.count; i += 1) {
    vertices.push(
      `          <vertex x="${pos.getX(i).toFixed(4)}" y="${pos.getZ(i).toFixed(4)}" z="${pos.getY(i).toFixed(4)}" />`,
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
): Promise<{ filename: string; blob: Blob }> {
  const group = buildExportMeshGroup(spec);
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
  return {
    filename: `${slugify(spec.title)}.3mf`,
    blob,
  };
}

export function exportBuild3DToDXF(spec: Build3DSpec): { filename: string; blob: Blob } {
  const entities: string[] = [];
  for (const part of spec.parts) {
    const [w, , d] = part.size;
    const [px, , pz] = part.position;
    if (part.shape === "cylinder" || part.shape === "tube" || part.shape === "sphere") {
      entities.push(
        `0\nCIRCLE\n8\n${part.id}\n10\n${px.toFixed(3)}\n20\n${pz.toFixed(3)}\n40\n${(w / 2).toFixed(3)}`,
      );
      if (part.shape === "tube" && part.innerRadius) {
        entities.push(
          `0\nCIRCLE\n8\n${part.id}\n10\n${px.toFixed(3)}\n20\n${pz.toFixed(3)}\n40\n${part.innerRadius.toFixed(3)}`,
        );
      }
    } else {
      const x1 = px - w / 2;
      const x2 = px + w / 2;
      const y1 = pz - d / 2;
      const y2 = pz + d / 2;
      const segs: Array<[number, number, number, number]> = [
        [x1, y1, x2, y1],
        [x2, y1, x2, y2],
        [x2, y2, x1, y2],
        [x1, y2, x1, y1],
      ];
      for (const [ax, ay, bx, by] of segs) {
        entities.push(
          `0\nLINE\n8\n${part.id}\n10\n${ax.toFixed(3)}\n20\n${ay.toFixed(3)}\n11\n${bx.toFixed(3)}\n21\n${by.toFixed(3)}`,
        );
      }
    }
  }
  const dxf = `0\nSECTION\n2\nENTITIES\n${entities.join("\n")}\n0\nENDSEC\n0\nEOF\n`;
  return {
    filename: `${slugify(spec.title)}.dxf`,
    blob: new Blob([dxf], { type: "application/dxf" }),
  };
}

export function exportBuild3DToBuild123dPython(spec: Build3DSpec): {
  filename: string;
  blob: Blob;
} {
  const lines: string[] = [
    `"""${spec.title}: Generated by T3 Code 3D Build for build123d (STEP / STL / 3MF export)."""`,
    `from build123d import Box, Compound, Cylinder, Location, Pos, Rot, Sphere, export_step, export_stl`,
    ``,
    `parts = []`,
    ``,
  ];

  for (const part of spec.parts) {
    const [w, h, d] = part.size;
    const [px, py, pz] = part.position;
    const [rx, ry, rz] = part.rotation ?? [0, 0, 0];
    const varName = part.id.replace(/[^a-zA-Z0-9_]/g, "_");
    let ctor = `Box(${w}, ${d}, ${h})`;
    if (part.shape === "cylinder" || part.shape === "capsule") {
      ctor = `Cylinder(radius=${(w / 2).toFixed(3)}, height=${h})`;
    } else if (part.shape === "tube") {
      const inner = part.innerRadius ?? w * 0.25;
      ctor = `Cylinder(radius=${(w / 2).toFixed(3)}, height=${d}) - Cylinder(radius=${inner.toFixed(3)}, height=${d})`;
    } else if (part.shape === "sphere") {
      ctor = `Sphere(radius=${(Math.max(w, h, d) / 2).toFixed(3)})`;
    }
    lines.push(
      `# ${part.name}`,
      `${varName} = Pos(${px}, ${pz}, ${py}) * Rot(${rx}, ${rz}, ${ry}) * (${ctor})`,
      `parts.append(${varName})`,
      ``,
    );
  }

  const slug = slugify(spec.title);
  lines.push(
    `assembly = Compound(children=parts)`,
    `export_step(assembly, "${slug}.step")`,
    `export_stl(assembly, "${slug}.stl")`,
    `print("Exported ${slug}.step and ${slug}.stl")`,
  );

  return {
    filename: `${slug}_build123d.py`,
    blob: new Blob([lines.join("\n")], { type: "text/x-python" }),
  };
}
