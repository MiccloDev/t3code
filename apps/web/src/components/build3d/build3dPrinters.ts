import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { layoutPrintPlates } from "./build3dGeometry";
import type { Build3DSpec } from "./build3dSchema";

export interface PrinterProfile {
  readonly id: string;
  readonly name: string;
  readonly bedMm: readonly [number, number, number];
}

const DEFAULT_PRINTER: PrinterProfile = {
  id: "bambu-a1",
  name: "Bambu Lab A1 / P1S / X1C",
  bedMm: [256, 256, 256],
};

export const PRINTER_PROFILES: ReadonlyArray<PrinterProfile> = [
  { id: "bambu-a1-mini", name: "Bambu Lab A1 Mini", bedMm: [180, 180, 180] },
  DEFAULT_PRINTER,
  { id: "prusa-mk4", name: "Prusa MK4 / MK4S", bedMm: [250, 210, 220] },
  { id: "prusa-mini", name: "Prusa MINI+", bedMm: [180, 180, 180] },
  { id: "ender-3", name: "Creality Ender 3", bedMm: [220, 220, 250] },
];

/** What a person has chosen for printing. */
export interface PrintOptions {
  readonly printerId: string;
  readonly autoOrient: boolean;
  readonly groupByColor: boolean;
}

export const DEFAULT_PRINT_OPTIONS: PrintOptions = {
  printerId: DEFAULT_PRINTER.id,
  autoOrient: true,
  groupByColor: false,
};

export function printerOf(printerId: string): PrinterProfile {
  return PRINTER_PROFILES.find(({ id }) => id === printerId) ?? DEFAULT_PRINTER;
}

/** Spreads the printed parts over as many plates of the chosen printer as they need. */
export function layoutPlates(
  spec: Build3DSpec,
  compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null,
  { printerId, autoOrient, groupByColor }: PrintOptions,
) {
  return layoutPrintPlates(spec, printerOf(printerId).bedMm, {
    groupByColor,
    compiledMeshes,
    autoOrient,
  });
}

export type PlateLayout = ReturnType<typeof layoutPlates>;
