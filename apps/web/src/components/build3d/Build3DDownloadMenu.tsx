import type { AssemblyMassProperties } from "@t3tools/shared/build3dAnalysis";
import type { Build3DSource } from "@t3tools/shared/build3dAssembly";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import {
  downloadBlob,
  exportBuild3DBlueprintSVG,
  exportBuild3DTo3MF,
  exportBuild3DToAnalyticSTEPAsync,
  exportBuild3DToBuild123dPython,
  exportBuild3DToDXF,
  exportBuild3DToGcodeAsync,
  exportBuild3DToGLB,
  exportBuild3DToSTL,
  exportPrintablePartsZip,
} from "./build3dExporters";
import { layoutPlates, printerOf, type PrintOptions } from "./build3dPrinters";
import type { Build3DSpec } from "./build3dSchema";

type ExportFormat =
  | "plate-3mf"
  | "plate-stl"
  | "stl-zip"
  | "gcode"
  | "step"
  | "py"
  | "dxf"
  | "blueprint"
  | "3mf"
  | "stl"
  | "glb";

export function Build3DDownloadMenu(props: {
  readonly spec: Build3DSpec;
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null;
  readonly massProperties: AssemblyMassProperties | null;
  /** What the shown build was compiled from, which STEP files are made from again. */
  readonly source: Build3DSource | null;
  readonly printOptions: PrintOptions;
  readonly plateIndex: number;
  /** Tells how a download is coming along. */
  readonly onStatus: (status: string) => void;
}) {
  const gt = useGT();
  const { spec, compiledMeshes, massProperties, onStatus } = props;

  const runExport = async (format: ExportFormat) => {
    const { plates } = layoutPlates(spec, compiledMeshes, props.printOptions);
    const plate = plates[Math.min(props.plateIndex, plates.length - 1)];
    const { bedMm } = printerOf(props.printOptions.printerId);
    const save = (result: { readonly blob: Blob; readonly filename: string }) => {
      downloadBlob(result.blob, result.filename);
      onStatus(gt`Saved ${{ filename: result.filename }}`);
    };

    onStatus(gt`Exporting ${{ format: format.toUpperCase() }}...`);
    if (format === "step") {
      onStatus(gt`Building Analytic NURBS STEP (OpenCASCADE)...`);
      const script = props.source?.kind === "cad" ? props.source : null;
      const result = await exportBuild3DToAnalyticSTEPAsync(spec, {
        cadScript: script?.cadScript,
        paramOverrides: script?.paramOverrides,
        compiledMeshes,
      });
      save(result);
      if (result.analytic) {
        onStatus(gt`Saved ${{ filename: result.filename }} (Analytic NURBS B-Rep)`);
      }
    } else if (format === "gcode") {
      if (!plate || !compiledMeshes) return;
      onStatus(gt`Slicing Manifold toolpaths to G-Code...`);
      const result = await exportBuild3DToGcodeAsync(plate.spec, compiledMeshes, bedMm);
      save(result);
      onStatus(
        gt`Saved ${{ filename: result.filename }} (${{ layers: result.meta.layerCount }} layers · ${{ meters: result.meta.filamentMeters }}m · ~${{ mins: result.meta.estimatedMinutes }}m)`,
      );
    } else if (format === "blueprint") {
      if (compiledMeshes) save(exportBuild3DBlueprintSVG(spec, compiledMeshes, massProperties));
    } else if (format === "plate-stl" || format === "plate-3mf") {
      if (!plate) return;
      const target = { filenameSuffix: `plate-${plate.index + 1}`, compiledMeshes };
      save(
        format === "plate-stl"
          ? exportBuild3DToSTL(plate.spec, target)
          : await exportBuild3DTo3MF(plate.spec, target),
      );
    } else if (format === "stl-zip") {
      save(await exportPrintablePartsZip(spec, bedMm, compiledMeshes));
    } else if (format === "stl") {
      save(exportBuild3DToSTL(spec, { compiledMeshes }));
    } else if (format === "dxf") {
      save(exportBuild3DToDXF(spec));
    } else if (format === "py") {
      save(exportBuild3DToBuild123dPython(spec));
    } else if (format === "3mf") {
      save(await exportBuild3DTo3MF(spec, { compiledMeshes }));
    } else {
      save(await exportBuild3DToGLB(spec, compiledMeshes));
    }
  };
  const item = (format: ExportFormat, label: string) => (
    <MenuItem onClick={() => void runExport(format)}>{label}</MenuItem>
  );

  return (
    <Menu>
      <MenuTrigger render={<Button size="compact" variant="ghost" />}>
        <DownloadIcon />
        {gt`Download`}
      </MenuTrigger>
      <MenuPopup side="top">
        <MenuGroup>
          <MenuGroupLabel>{gt`For 3D printing`}</MenuGroupLabel>
          {item("plate-3mf", gt`3MF (Print Plate)`)}
          {item("plate-stl", gt`STL (Print Plate)`)}
          {item("stl-zip", gt`All Printed STLs (.zip)`)}
          {compiledMeshes ? item("gcode", gt`G-Code (.gcode)`) : null}
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt`For CAD and cutting`}</MenuGroupLabel>
          {item("step", gt`STEP (Analytic B-Rep)`)}
          {item("py", gt`build123d .py (STEP)`)}
          {item("dxf", gt`DXF (2D Cut)`)}
          {compiledMeshes ? item("blueprint", gt`Blueprint (SVG)`) : null}
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt`The whole model`}</MenuGroupLabel>
          {item("3mf", gt`3MF (Assembled)`)}
          {item("stl", gt`STL (Assembled)`)}
          {item("glb", gt`GLB (3D Scene)`)}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
