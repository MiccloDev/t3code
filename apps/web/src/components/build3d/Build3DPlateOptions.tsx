import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { part, plural, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  FlameIcon,
  LayersIcon,
  PauseIcon,
  PlayIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Toggle } from "~/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import type { Build3DBuildOptions } from "./Build3DBuildTab";
import { Build3DControlRow } from "./Build3DControlBar";
import type { ExportStatus } from "./Build3DExportStatus";
import type { OverhangSummary } from "./build3dGeometry";
import { PRINTER_PROFILES, printerOf, type PlateLayout } from "./build3dPrinters";
import { Build3DSlicerButton } from "./Build3DSlicerButton";

export const LAYER_MM = 0.2;

/** Settings and readouts for the print plate. */
export function Build3DPlateOptions(props: {
  readonly plates: PlateLayout;
  readonly plateIndex: number;
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null;
  /** Height of the tallest part on the plate. */
  readonly plateTopMm: number;
  readonly layerHeightMm: number;
  readonly overhangs: OverhangSummary | null;
  readonly printing: boolean;
  readonly onPrintingChange: (printing: boolean) => void;
  readonly options: Build3DBuildOptions;
  readonly onOptionsChange: (change: Partial<Build3DBuildOptions>) => void;
  readonly onStatus: (status: ExportStatus) => void;
}) {
  const gt = useGT();
  const { plates, options, onOptionsChange, overhangs, printing, plateTopMm, layerHeightMm } =
    props;
  const printer = printerOf(options.printerId);
  const plate = plates.plates[props.plateIndex];

  return (
    <>
      <Build3DControlRow>
        <Toggle
          size="compact"
          pressed={options.showLayers}
          onPressedChange={(showLayers) => {
            props.onPrintingChange(false);
            onOptionsChange({ showLayers, showOverhangs: false });
          }}
        >
          <LayersIcon />
          {gt`Layers`}
        </Toggle>
        <Toggle
          size="compact"
          pressed={options.showOverhangs}
          onPressedChange={(showOverhangs) => {
            props.onPrintingChange(false);
            onOptionsChange({ showOverhangs, showLayers: false });
          }}
        >
          <FlameIcon />
          {gt`Overhangs`}
        </Toggle>
        <Toggle
          size="compact"
          pressed={options.autoOrient}
          onPressedChange={(autoOrient) => onOptionsChange({ autoOrient, plateIndex: 0 })}
        >
          {gt`Auto-orient`}
        </Toggle>
        <Toggle
          size="compact"
          pressed={options.groupByColor}
          onPressedChange={(groupByColor) => onOptionsChange({ groupByColor, plateIndex: 0 })}
        >
          {gt`Group by color`}
        </Toggle>
        <div className="w-52">
          <Select
            value={printer.id}
            onValueChange={(printerId) => {
              if (printerId !== null) onOptionsChange({ printerId, plateIndex: 0 });
            }}
          >
            <SelectTrigger size="compact" aria-label={gt`3D printer profile`}>
              <SelectValue>{printer.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false} side="top">
              {PRINTER_PROFILES.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {gt`${{ name: item.name }} (${{ x: item.bedMm[0] }}×${{ y: item.bedMm[1] }}×${{ z: item.bedMm[2] }}mm)`}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {plate && props.compiledMeshes ? (
          <Build3DSlicerButton
            plate={plate}
            compiledMeshes={props.compiledMeshes}
            bedMm={printer.bedMm}
            onStatus={props.onStatus}
          />
        ) : null}
      </Build3DControlRow>

      {plates.plates.length > 1 ? (
        <Build3DControlRow>
          <ToggleGroup
            aria-label={gt`Print plates`}
            value={[String(props.plateIndex)]}
            onValueChange={([index]) => {
              if (index !== undefined) onOptionsChange({ plateIndex: Number(index) });
            }}
          >
            {plates.plates.map((item, index) => (
              <ToggleGroupItem key={item.index} value={String(index)}>
                {item.color ? (
                  <span
                    className="size-2 rounded-full border border-border"
                    style={{ backgroundColor: item.color }}
                  />
                ) : null}
                {gt`Plate ${{ number: index + 1 }} (${{ count: item.partCount }})`}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Build3DControlRow>
      ) : null}

      {options.showLayers ? (
        <Build3DControlRow>
          <Button size="compact" variant="ghost" onClick={() => props.onPrintingChange(!printing)}>
            {printing ? <PauseIcon /> : <PlayIcon />}
            {printing ? gt`Pause Print` : gt`Play Print`}
          </Button>
          <input
            type="range"
            min={LAYER_MM}
            max={Number(plateTopMm.toFixed(1))}
            step={LAYER_MM}
            value={layerHeightMm}
            onChange={(event) => onOptionsChange({ layerHeightMm: Number(event.target.value) })}
            aria-label={gt`Print plate Z layer height`}
            className="w-40 accent-primary"
          />
          <span className="tabular-nums">
            {gt`Layer ${{ layer: Math.max(1, Math.round(layerHeightMm / LAYER_MM)) }} / ${{ total: Math.max(1, Math.round(plateTopMm / LAYER_MM)) }} · Z = ${{ z: layerHeightMm.toFixed(1) }} mm`}
          </span>
        </Build3DControlRow>
      ) : null}

      <Build3DControlRow>
        {plates.plates.every((item) => item.fitsBed) ? (
          <span className="inline-flex items-center gap-1 text-success">
            <CheckCircle2Icon className="size-3.5 shrink-0" />
            {gt`Printable parts fit on ${{ printer: printer.name }} (${plural({ count: plates.plates.length }, { one: part`${{ count: plates.plates.length }} plate`, other: part`${{ count: plates.plates.length }} plates` })}).`}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-warning">
            <AlertTriangleIcon className="size-3.5 shrink-0" />
            {gt`One or more parts exceed ${{ printer: printer.name }} bed (${{ bed: printer.bedMm.join("×") }}mm).`}
          </span>
        )}
        {options.showOverhangs && overhangs ? (
          <span className={overhangs.needsSupports ? "text-warning" : "text-success"}>
            {overhangs.needsSupports
              ? gt`Plate >45°: ${{ warn: overhangs.overhangPercent }}% · >60°: ${{ steep: overhangs.steepOverhangPercent }}% · Supports needed`
              : gt`Plate >45°: ${{ warn: overhangs.overhangPercent }}% · Clean flat print`}
          </span>
        ) : plates.excludedNonPrintableCount > 0 ? (
          <span className="text-muted-foreground">
            {gt`Excluded ${{ count: plates.excludedNonPrintableCount }} non-printed hardware/decal/sheet parts`}
          </span>
        ) : null}
      </Build3DControlRow>
    </>
  );
}
