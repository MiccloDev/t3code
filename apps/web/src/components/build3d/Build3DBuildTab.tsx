import type {
  AssemblyClearanceReport,
  AssemblyMassProperties,
} from "@t3tools/shared/build3dAnalysis";
import type { Build3DSource } from "@t3tools/shared/build3dAssembly";
import { generateBuild3DBlueprintSvg } from "@t3tools/shared/build3dDrawing";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, ListIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { Build3DControlBar, Build3DControlRow } from "./Build3DControlBar";
import { Build3DDownloadMenu } from "./Build3DDownloadMenu";
import { drawnPartVolumeMm3, type OverhangSummary } from "./build3dGeometry";
import { computeSpecMetrics } from "./build3dMetrics";
import { UNTOUCHED } from "./build3dMotion";
import { Build3DPartsList } from "./Build3DPartsList";
import { Build3DPlateOptions, LAYER_MM } from "./Build3DPlateOptions";
import {
  DEFAULT_PRINT_OPTIONS,
  layoutPlates,
  printerOf,
  type PrintOptions,
} from "./build3dPrinters";
import type { Build3DOverlapBox, Build3DSpec } from "./build3dSchema";
import { Build3DViewport } from "./Build3DViewport";

type BuildView = "trays" | "plate" | "assembly" | "drawing";

/** What a person has chosen in Build it, kept while they look at another tab. */
export interface Build3DBuildOptions extends PrintOptions {
  readonly view: BuildView;
  readonly showDetails: boolean;
  readonly stepIndex: number;
  readonly plateIndex: number;
  readonly showOverhangs: boolean;
  readonly showLayers: boolean;
  readonly layerHeightMm: number;
}

export const DEFAULT_BUILD_OPTIONS: Build3DBuildOptions = {
  ...DEFAULT_PRINT_OPTIONS,
  view: "trays",
  showDetails: false,
  stepIndex: 0,
  plateIndex: 0,
  showOverhangs: false,
  showLayers: false,
  layerHeightMm: 6,
};

const NO_PARTS: ReadonlySet<string> = new Set();

export interface Build3DBuildTabProps {
  readonly spec: Build3DSpec;
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null;
  readonly exactOverlaps: ReadonlyArray<Build3DOverlapBox> | null;
  readonly massProperties: AssemblyMassProperties | null;
  readonly clearanceReport: AssemblyClearanceReport | null;
  readonly source: Build3DSource | null;
  readonly options: Build3DBuildOptions;
  readonly onOptionsChange: (change: Partial<Build3DBuildOptions>) => void;
  readonly selectedPartId: string | null;
  readonly onSelectPart: (partId: string | null) => void;
  readonly onShowInEditor: (partIds: ReadonlyArray<string>) => void;
}

export function Build3DBuildTab(props: Build3DBuildTabProps) {
  const gt = useGT();
  const controlsRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);
  const [plateOverhangs, setPlateOverhangs] = useState<OverhangSummary | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const { spec, compiledMeshes, massProperties, options, onOptionsChange } = props;
  const { printerId, autoOrient, groupByColor } = options;

  const steps = spec.build?.steps ?? [];
  const stepIndex = Math.min(options.stepIndex, Math.max(0, steps.length - 1));
  const step = steps[stepIndex] ?? null;
  const view =
    (options.view === "assembly" && !step) || (options.view === "drawing" && !compiledMeshes)
      ? "trays"
      : options.view;

  const plates =
    view === "plate"
      ? layoutPlates(spec, compiledMeshes, { printerId, autoOrient, groupByColor })
      : null;
  const plateIndex = Math.min(options.plateIndex, Math.max(0, (plates?.plates.length ?? 0) - 1));
  const plate = plates?.plates[plateIndex] ?? null;
  const plateTopMm = plate
    ? Math.max(
        4,
        ...plate.spec.parts.map((item) => {
          const [turnX, , turnZ] = item.rotation ?? [0, 0, 0];
          const [w, h, d] = item.size;
          const height = Math.abs(turnX) === 90 ? d : Math.abs(turnZ) === 90 ? w : h;
          return item.position[1] + height / 2;
        }),
      )
    : 30;
  const layerHeightMm = Math.min(plateTopMm, Math.max(LAYER_MM, options.layerHeightMm));

  const blueprintUrl =
    view === "drawing" && compiledMeshes
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
          generateBuild3DBlueprintSvg(spec, compiledMeshes, massProperties),
        )}`
      : null;

  const metrics = computeSpecMetrics(spec, compiledMeshes, drawnPartVolumeMm3);
  const printedCount = metrics.parts.filter((item) => item.fabrication === "3d-print").length;
  const size = gt`${{ width: Math.round(metrics.widthMm) }} × ${{ depth: Math.round(metrics.depthMm) }} × ${{ height: Math.round(metrics.heightMm) }} mm`;
  const partCount = gt`${{ count: spec.parts.length }} total · ${{ printed: printedCount }} printed`;

  return (
    <div className="@container relative flex min-h-0 flex-1 overflow-hidden">
      <div className="relative flex min-w-0 flex-1 flex-col">
        {blueprintUrl ? (
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto bg-muted/60 p-3 pb-24">
            <img
              src={blueprintUrl}
              alt={gt`2D Technical CAD Blueprint for ${{ title: spec.title }}`}
              className="mx-auto block h-auto w-full max-w-5xl rounded border border-border bg-card shadow-sm"
            />
          </div>
        ) : (
          <Build3DViewport
            spec={plate ? plate.spec : spec}
            compiledMeshes={compiledMeshes}
            exactOverlaps={props.exactOverlaps}
            massProperties={massProperties}
            clearanceReport={props.clearanceReport}
            mode={view === "drawing" ? "trays" : view}
            plateLayerHeightMm={plate && options.showLayers ? layerHeightMm : null}
            playPlatePrint={plate !== null && options.showLayers && printing}
            toolMode="select"
            selectedPartId={props.selectedPartId}
            highlightedPartIds={NO_PARTS}
            hiddenPartIds={NO_PARTS}
            assemblyCompletedPartIds={
              view === "assembly"
                ? new Set(steps.slice(0, stepIndex).flatMap((item) => item.partIds ?? []))
                : undefined
            }
            assemblyActivePartIds={view === "assembly" ? new Set(step?.partIds ?? []) : undefined}
            wireframe={false}
            xray={false}
            explodeAmount={0}
            sectionAxis="z"
            sectionPosition={1}
            analysisMode={plate && options.showOverhangs ? "overhang" : "none"}
            stressOverlay={false}
            stressPartId={null}
            stressLoadNewtons={40}
            stressDirection="down"
            motion={UNTOUCHED}
            playingMotion={false}
            measurement={null}
            changePin={null}
            buildPlateBedMm={plate ? printerOf(printerId).bedMm : undefined}
            controlsRef={controlsRef}
            cameraPresetRequest={null}
            onSelectPart={props.onSelectPart}
            onSetMotionValue={() => {}}
            onTriggerPartMotion={() => {}}
            onMeasurementChange={() => {}}
            onChangePin={() => {}}
            onOverhangSummary={(next) =>
              setPlateOverhangs((prev) =>
                prev?.overhangPercent === next?.overhangPercent &&
                prev?.steepOverhangPercent === next?.steepOverhangPercent
                  ? prev
                  : next,
              )
            }
          />
        )}

        <Build3DControlBar ref={controlsRef}>
          {exportStatus ? (
            <Build3DControlRow>
              <span role="status" className="text-success">
                {exportStatus}
              </span>
            </Build3DControlRow>
          ) : null}

          {plates ? (
            <Build3DPlateOptions
              plates={plates}
              plateIndex={plateIndex}
              plateTopMm={plateTopMm}
              layerHeightMm={layerHeightMm}
              overhangs={plateOverhangs}
              printing={printing}
              onPrintingChange={setPrinting}
              options={options}
              onOptionsChange={onOptionsChange}
            />
          ) : null}

          {view === "assembly" && step ? (
            <div className="flex max-w-md items-start gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Previous step`}
                disabled={stepIndex === 0}
                onClick={() => onOptionsChange({ stepIndex: stepIndex - 1 })}
              >
                <ChevronLeftIcon />
              </Button>
              <div className="min-w-0 flex-1 pt-1 text-center text-xs">
                <span className="text-2xs text-muted-foreground tabular-nums">
                  {`${stepIndex + 1} / ${steps.length}`}
                </span>
                <div className="font-medium">{step.title}</div>
                {step.detail ? (
                  <p className="mt-0.5 text-2xs text-muted-foreground">{step.detail}</p>
                ) : null}
              </div>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Next step`}
                disabled={stepIndex === steps.length - 1}
                onClick={() => onOptionsChange({ stepIndex: stepIndex + 1 })}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          ) : null}

          {view === "trays" && !exportStatus ? (
            <Build3DControlRow>
              <span className="text-muted-foreground">{size}</span>
              <span className="text-muted-foreground">{partCount}</span>
            </Build3DControlRow>
          ) : null}

          <div className="flex flex-wrap items-center justify-center gap-1">
            <ToggleGroup
              aria-label={gt`Build view`}
              value={[view]}
              onValueChange={([next]) => {
                if (!next) return;
                setExportStatus(null);
                setPrinting(false);
                onOptionsChange({ view: next as BuildView });
              }}
            >
              <ToggleGroupItem value="trays">{gt`Parts`}</ToggleGroupItem>
              <ToggleGroupItem value="plate">
                {gt({ context: "noun, parts laid out on a 3D printer's bed" })`Print plate`}
              </ToggleGroupItem>
              {steps.length > 0 ? (
                <ToggleGroupItem value="assembly">
                  {gt({ context: "putting a model together, step by step" })`Assembly`}
                </ToggleGroupItem>
              ) : null}
              {compiledMeshes ? (
                <ToggleGroupItem value="drawing">
                  {gt({ context: "a technical drawing with measurements" })`Drawing`}
                </ToggleGroupItem>
              ) : null}
            </ToggleGroup>
            <Build3DDownloadMenu
              spec={spec}
              compiledMeshes={compiledMeshes}
              massProperties={massProperties}
              source={props.source}
              printOptions={options}
              plateIndex={options.plateIndex}
              onStatus={setExportStatus}
            />
            <Toggle
              size="compact"
              pressed={options.showDetails}
              onPressedChange={(showDetails) => onOptionsChange({ showDetails })}
            >
              <ListIcon />
              {gt`Parts list`}
            </Toggle>
          </div>
        </Build3DControlBar>
      </div>

      {options.showDetails ? (
        <Build3DPartsList
          spec={spec}
          compiledMeshes={compiledMeshes}
          massProperties={massProperties}
          metrics={metrics}
          size={size}
          partCount={partCount}
          selectedPartId={props.selectedPartId}
          onSelectPart={props.onSelectPart}
          onPreviewStep={(index) => onOptionsChange({ view: "assembly", stepIndex: index })}
          onShowInEditor={props.onShowInEditor}
          onStatus={setExportStatus}
          onClose={() => onOptionsChange({ showDetails: false })}
        />
      ) : null}
    </div>
  );
}
