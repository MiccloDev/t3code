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
import type { ExportStatus } from "./Build3DExportStatus";
import {
  downloadBlob,
  exportBuild3DBlueprintSVG,
  exportBuild3DTo3MF,
  exportBuild3DToBuild123dPython,
  exportBuild3DToGLB,
  exportBuild3DToSTL,
  exportExactBuild3D,
  exportPlateTo3MF,
  exportPrintablePartsZip,
  type ExportedFile,
} from "./build3dExporters";
import { layoutPlates, printerOf, type PrintOptions } from "./build3dPrinters";
import { inferPartFabrication, type Build3DSpec } from "./build3dSchema";

type WriteFile = () => ExportedFile | Promise<ExportedFile>;

export function Build3DDownloadMenu(props: {
  readonly spec: Build3DSpec;
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null;
  readonly massProperties: AssemblyMassProperties | null;
  /** What the shown build was compiled from, which CAD files are made from again. */
  readonly source: Build3DSource | null;
  readonly printOptions: PrintOptions;
  readonly plateIndex: number;
  readonly onStatus: (status: ExportStatus) => void;
}) {
  const gt = useGT();
  const { spec, compiledMeshes: meshes, massProperties, source, printOptions, onStatus } = props;
  const isLaserCut = spec.parts.some(
    (part) => inferPartFabrication(part, spec.fabrication) === "laser-cut",
  );
  const shownPlate = () => {
    const { plates } = layoutPlates(spec, meshes, printOptions);
    return plates[Math.min(props.plateIndex, plates.length - 1)]!;
  };

  const save = async (format: string, write: WriteFile) => {
    onStatus({ tone: "busy", text: gt`Exporting ${{ format }}...` });
    const { filename, blob, leftOut = [] } = await write();
    downloadBlob(blob, filename);
    onStatus(
      leftOut.length === 0
        ? { tone: "done", text: gt`Saved ${{ filename }}` }
        : {
            tone: "problem",
            text: gt`Saved ${{ filename }} without ${{ parts: leftOut.join(", ") }}, which could not be converted.`,
          },
    );
  };
  const item = (format: string, write: WriteFile) => (
    <MenuItem
      onClick={() => {
        save(format, write).catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          onStatus({
            tone: "problem",
            text: gt`${{ format }} could not be exported: ${{ reason }}`,
          });
        });
      }}
    >
      {format}
    </MenuItem>
  );

  return (
    <Menu>
      <MenuTrigger render={<Button size="compact" variant="ghost" />}>
        <DownloadIcon />
        {gt`Download`}
      </MenuTrigger>
      <MenuPopup side="top">
        {meshes ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>{gt`For 3D printing`}</MenuGroupLabel>
              {item(gt`3MF (Print Plate)`, () =>
                exportPlateTo3MF(shownPlate(), meshes, printerOf(printOptions.printerId).bedMm),
              )}
              {item(gt`STL (Print Plate)`, () => {
                const plate = shownPlate();
                return exportBuild3DToSTL(plate.spec, meshes, `-plate-${plate.index + 1}`);
              })}
              {item(gt`All Printed STLs (.zip)`, () =>
                exportPrintablePartsZip(spec, meshes, printOptions.autoOrient),
              )}
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{gt`For CAD and cutting`}</MenuGroupLabel>
              {source
                ? item(gt`STEP (.step)`, () => exportExactBuild3D("step", spec, source))
                : null}
              {source?.kind === "json"
                ? item(gt`build123d .py (STEP)`, () => exportBuild3DToBuild123dPython(spec))
                : null}
              {source && isLaserCut
                ? item(gt`DXF (2D Cut)`, () => exportExactBuild3D("dxf", spec, source))
                : null}
              {item(gt`Blueprint (SVG)`, () =>
                exportBuild3DBlueprintSVG(spec, meshes, massProperties),
              )}
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuGroup>
          <MenuGroupLabel>{gt`The whole model`}</MenuGroupLabel>
          {meshes ? item(gt`3MF (Assembled)`, () => exportBuild3DTo3MF(spec, meshes)) : null}
          {meshes ? item(gt`STL (Assembled)`, () => exportBuild3DToSTL(spec, meshes)) : null}
          {item(gt`GLB (3D Scene)`, () => exportBuild3DToGLB(spec, meshes))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
