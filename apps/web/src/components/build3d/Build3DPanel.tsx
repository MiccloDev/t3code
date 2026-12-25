import { useGT } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BoxIcon,
  CheckCircle2Icon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FlaskConicalIcon,
  Grid3x3Icon,
  HammerIcon,
  LayersIcon,
  Maximize2Icon,
  MessageSquarePlusIcon,
  MousePointer2Icon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RotateCcwIcon,
  RulerIcon,
  ScissorsIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import {
  downloadBlob,
  exportBuild3DTo3MF,
  exportBuild3DToBuild123dPython,
  exportBuild3DToDXF,
  exportBuild3DToGLB,
  exportBuild3DToSTL,
  exportSinglePartToSTL,
} from "./build3dExporters";
import {
  computeSpecMetrics,
  layoutPartsOnBuildPlate,
  type PartStressSummary,
  type StressLoadDirection,
} from "./build3dGeometry";
import {
  SAMPLE_CASSETTE_PLAYER_SPEC,
  type Build3DRevision,
  type Build3DSpec,
} from "./build3dSchema";
import {
  Build3DViewport,
  type Build3DCameraPreset,
  type Build3DChangePin,
  type Build3DMeasurement,
  type Build3DSectionAxis,
  type Build3DToolMode,
} from "./Build3DViewport";

type Build3DTab = "editor" | "try" | "build";

interface PrinterProfile {
  readonly id: string;
  readonly name: string;
  readonly bedMm: readonly [number, number, number];
}

interface PartOverride {
  readonly size?: readonly [number, number, number] | undefined;
  readonly color?: string | undefined;
}

const PRINTER_PROFILES: ReadonlyArray<PrinterProfile> = [
  { id: "bambu-a1-mini", name: "Bambu Lab A1 Mini", bedMm: [180, 180, 180] },
  { id: "bambu-a1", name: "Bambu Lab A1 / P1S / X1C", bedMm: [256, 256, 256] },
  { id: "prusa-mk4", name: "Prusa MK4 / MK4S", bedMm: [250, 210, 220] },
  { id: "prusa-mini", name: "Prusa MINI+", bedMm: [180, 180, 180] },
  { id: "ender-3", name: "Creality Ender 3", bedMm: [220, 220, 250] },
];

export interface Build3DPanelProps {
  readonly revisions: ReadonlyArray<Build3DRevision>;
  readonly isAgentWorking: boolean;
  readonly onRequestPartChange?: ((promptPrefix: string) => void) | undefined;
}

export function Build3DPanel(props: Build3DPanelProps) {
  const gt = useGT();
  const [activeTab, setActiveTab] = useState<Build3DTab>("editor");
  const [selectedRevisionIndex, setSelectedRevisionIndex] = useState<number | null>(null);
  const [useSampleSpec, setUseSampleSpec] = useState(false);

  // Editor state
  const [toolMode, setToolMode] = useState<Build3DToolMode>("select");
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [highlightedPartIds, setHighlightedPartIds] = useState<ReadonlySet<string>>(new Set());
  const [hiddenPartIds, setHiddenPartIds] = useState<ReadonlySet<string>>(new Set());
  const [partsDrawerOpen, setPartsDrawerOpen] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [xray, setXray] = useState(false);
  const [explodeAmount, setExplodeAmount] = useState(0);
  const [sectionAxis, setSectionAxis] = useState<Build3DSectionAxis>("z");
  const [sectionPosition, setSectionPosition] = useState(0.55);
  const [measurement, setMeasurement] = useState<Build3DMeasurement | null>(null);
  const [changePin, setChangePin] = useState<Build3DChangePin | null>(null);
  const [changeNote, setChangeNote] = useState("");
  const [partOverrides, setPartOverrides] = useState<Readonly<Record<string, PartOverride>>>({});

  // Try-it state
  const [motionValues, setMotionValues] = useState<Readonly<Record<string, number>>>({});
  const [playingMotion, setPlayingMotion] = useState(false);
  const [stressOverlay, setStressOverlay] = useState(false);
  const [stressPartId, setStressPartId] = useState<string | null>(null);
  const [stressLoadNewtons, setStressLoadNewtons] = useState(40);
  const [stressDirection, setStressDirection] = useState<StressLoadDirection>("down");
  const [stressSummary, setStressSummary] = useState<PartStressSummary | null>(null);

  // Build-it state
  const [printerId, setPrinterId] = useState("bambu-a1");
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const [cameraPresetRequest, setCameraPresetRequest] = useState<{
    readonly id: number;
    readonly preset: Build3DCameraPreset;
  } | null>(null);

  const latestRevision =
    props.revisions.length > 0 ? props.revisions[props.revisions.length - 1]! : null;
  const activeRevision =
    selectedRevisionIndex !== null && props.revisions[selectedRevisionIndex]
      ? props.revisions[selectedRevisionIndex]!
      : latestRevision;
  const baseSpec: Build3DSpec | null = activeRevision
    ? activeRevision.spec
    : useSampleSpec
      ? SAMPLE_CASSETTE_PLAYER_SPEC
      : null;

  // Apply live user dimension/color edits from the Parts panel
  const spec: Build3DSpec | null = baseSpec
    ? {
        ...baseSpec,
        parts: baseSpec.parts.map((part) => {
          const override = partOverrides[part.id];
          if (!override) return part;
          return {
            ...part,
            size: override.size ?? part.size,
            color: override.color ?? part.color,
          };
        }),
      }
    : null;

  const selectTab = (tab: Build3DTab) => {
    setActiveTab(tab);
    if (tab !== "try") {
      setPlayingMotion(false);
    }
  };

  const triggerCameraPreset = (preset: Build3DCameraPreset) => {
    setCameraPresetRequest((prev) => ({ id: (prev?.id ?? 0) + 1, preset }));
  };

  const togglePartVisibility = (partId: string) => {
    setHiddenPartIds((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  };

  const updatePartSizeAxis = (partId: string, axisIndex: 0 | 1 | 2, valueMm: number) => {
    if (!spec || !Number.isFinite(valueMm)) return;
    const part = spec.parts.find((item) => item.id === partId);
    if (!part) return;
    const clamped = Math.max(1, Math.min(500, valueMm));
    const nextSize: [number, number, number] = [part.size[0], part.size[1], part.size[2]];
    nextSize[axisIndex] = clamped;
    setPartOverrides((prev) => ({
      ...prev,
      [partId]: { ...prev[partId], size: nextSize },
    }));
  };

  const updatePartColor = (partId: string, color: string) => {
    setPartOverrides((prev) => ({
      ...prev,
      [partId]: { ...prev[partId], color },
    }));
  };

  const setMotionValue = (partId: string, value: number) => {
    setMotionValues((prev) => ({ ...prev, [partId]: value }));
  };

  const triggerPartMotion = (partId: string) => {
    if (!spec) return;
    const part = spec.parts.find((item) => item.id === partId);
    if (!part?.motion) return;
    if (part.motion.type === "slide") {
      setMotionValue(partId, 1);
      if (part.motion.springBack !== false) {
        setTimeout(() => setMotionValue(partId, 0), 320);
      }
    } else if (part.motion.type === "hinge") {
      setMotionValue(partId, (motionValues[partId] ?? 0) > 0.5 ? 0 : 1);
    } else if (part.motion.type === "spin") {
      setPlayingMotion((prev) => !prev);
    }
  };

  const submitChangePin = () => {
    if (!changePin || !props.onRequestPartChange) return;
    const coords = `${changePin.pointMm[0]}, ${changePin.pointMm[1]}, ${changePin.pointMm[2]} mm`;
    const trimmed = changeNote.trim();
    const prompt = trimmed
      ? gt`Change "${{ name: changePin.partName }}" (${{ id: changePin.partId }}) at [${{ coords }}]: ${{ note: trimmed }}`
      : gt`Change "${{ name: changePin.partName }}" (${{ id: changePin.partId }}) at [${{ coords }}]: `;
    props.onRequestPartChange(prompt);
    setChangeNote("");
    setChangePin(null);
  };

  const runExport = async (format: "stl" | "3mf" | "glb" | "dxf" | "py", partId?: string) => {
    if (!spec) return;
    setExportStatus(gt`Exporting ${{ format: format.toUpperCase() }}...`);
    if (format === "stl" && partId) {
      const result = exportSinglePartToSTL(spec, partId);
      if (result) {
        downloadBlob(result.blob, result.filename);
        setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      }
      return;
    }
    if (format === "stl") {
      const result = exportBuild3DToSTL(spec);
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "dxf") {
      const result = exportBuild3DToDXF(spec);
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "py") {
      const result = exportBuild3DToBuild123dPython(spec);
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "3mf") {
      const result = await exportBuild3DTo3MF(spec);
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    const result = await exportBuild3DToGLB(spec);
    downloadBlob(result.blob, result.filename);
    setExportStatus(gt`Saved ${{ filename: result.filename }}`);
  };

  if (!spec) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-background p-6 text-center text-foreground">
        <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
          <BoxIcon className="size-6" />
        </div>
        <div className="max-w-sm space-y-1.5">
          <h2 className="text-sm font-semibold text-foreground">{gt`3D Build Workspace`}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Describe any physical object in chat with 3D Build toggled on. Design with CSG cutouts, measure and slice cross-sections in Editor, drag moving parts and run stress tests in Try it, and lay out your build plate in Build it.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setUseSampleSpec(true)}>
            <BoxIcon className="size-3.5" />
            {gt`Load sample: Pocket Cassette Player`}
          </Button>
        </div>
        {props.isAgentWorking ? (
          <div className="mt-2 inline-flex items-center gap-2 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow-lg">
            <span className="size-1.5 rounded-full bg-primary-foreground" />
            {gt`Still working...`}
          </div>
        ) : null}
      </div>
    );
  }

  const metrics = computeSpecMetrics(spec);
  const selectedPart = selectedPartId
    ? (spec.parts.find((part) => part.id === selectedPartId) ?? null)
    : null;
  const movingParts = spec.parts.filter((part) => part.motion !== undefined);
  const printer = PRINTER_PROFILES.find((item) => item.id === printerId) ?? PRINTER_PROFILES[1]!;
  const plateSpec = layoutPartsOnBuildPlate(spec, printer.bedMm);
  const plateMetrics = computeSpecMetrics(plateSpec);
  const fitsPrinterBed =
    plateMetrics.widthMm <= printer.bedMm[0] &&
    plateMetrics.depthMm <= printer.bedMm[1] &&
    plateMetrics.heightMm <= printer.bedMm[2];
  const hasPartOverrides = Object.keys(partOverrides).length > 0;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      {/* Top workspace header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => selectTab("editor")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              activeTab === "editor"
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PencilIcon className="size-3.5" />
            {gt`Editor`}
          </button>
          <button
            type="button"
            onClick={() => selectTab("try")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              activeTab === "try"
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <FlaskConicalIcon className="size-3.5" />
            {gt`Try it`}
          </button>
          <button
            type="button"
            onClick={() => selectTab("build")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              activeTab === "build"
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <WrenchIcon className="size-3.5" />
            {gt`Build it`}
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{spec.title}</span>
          {props.revisions.length > 0 ? (
            <div className="flex items-center gap-0.5 rounded-md border border-border bg-muted p-0.5">
              {props.revisions.map((rev, idx) => {
                const isCurrent = activeRevision?.version === rev.version;
                return (
                  <button
                    key={rev.version}
                    type="button"
                    onClick={() => {
                      setSelectedRevisionIndex(idx);
                      setPartOverrides({});
                    }}
                    className={cn(
                      "rounded px-1.5 py-0.5 text-2xs font-medium",
                      isCurrent
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {`v${rev.version}`}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
              {gt`Sample`}
            </span>
          )}
        </div>
      </div>

      {/* Main body */}
      {activeTab === "build" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {/* Interactive 3D Build Plate Layout Preview */}
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex items-center gap-2">
                <HammerIcon className="size-4 text-muted-foreground" />
                <span className="text-xs font-semibold text-foreground">
                  {gt`3D Print Plate Layout`}
                </span>
              </div>
              <select
                value={printerId}
                onChange={(event) => setPrinterId(event.target.value)}
                aria-label={gt`3D printer profile`}
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
              >
                {PRINTER_PROFILES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {gt`${{ name: item.name }} (${{ x: item.bedMm[0] }}×${{ y: item.bedMm[1] }}×${{ z: item.bedMm[2] }}mm)`}
                  </option>
                ))}
              </select>
            </div>
            <div className="h-56 w-full">
              <Build3DViewport
                spec={plateSpec}
                mode="plate"
                toolMode="select"
                selectedPartId={selectedPartId}
                highlightedPartIds={highlightedPartIds}
                hiddenPartIds={hiddenPartIds}
                wireframe={false}
                xray={false}
                explodeAmount={0}
                sectionAxis="z"
                sectionPosition={1}
                stressOverlay={false}
                stressPartId={null}
                stressLoadNewtons={40}
                stressDirection="down"
                motionValues={{}}
                playingMotion={false}
                measurement={null}
                changePin={null}
                buildPlateBedMm={printer.bedMm}
                cameraPresetRequest={null}
                onSelectPart={setSelectedPartId}
                onSetMotionValue={setMotionValue}
                onTriggerPartMotion={triggerPartMotion}
                onMeasurementChange={setMeasurement}
                onChangePin={setChangePin}
              />
            </div>
            <div className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs">
              {fitsPrinterBed ? (
                <>
                  <CheckCircle2Icon className="size-4 shrink-0 text-success" />
                  <span className="text-success">
                    {gt`All parts fit on ${{ printer: printer.name }} build plate (${{ bed: printer.bedMm.join("×") }}mm).`}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangleIcon className="size-4 shrink-0 text-warning" />
                  <span className="text-warning">
                    {gt`Plate layout exceeds ${{ printer: printer.name }} bed (${{ bed: printer.bedMm.join("×") }}mm). Print in multiple plates or scale down.`}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Assembly Size`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {gt`${{ width: Math.round(metrics.widthMm) }} × ${{ depth: Math.round(metrics.depthMm) }} × ${{ height: Math.round(metrics.heightMm) }} mm`}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Parts`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {gt`${{ count: spec.parts.length }} parts`}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Est. Filament`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {gt`~${{ grams: metrics.estimatedFilamentGrams }} g PLA`}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Est. Print Time`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {`${Math.floor(metrics.estimatedPrintMinutes / 60)}h ${metrics.estimatedPrintMinutes % 60}m`}
              </div>
            </div>
          </div>

          {/* Export buttons */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                {gt`Export Fabrication Files`}
              </span>
              {exportStatus ? <span className="text-2xs text-success">{exportStatus}</span> : null}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void runExport("stl")}>
                <DownloadIcon className="size-3.5" />
                {gt`STL (Full Assembly)`}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void runExport("3mf")}>
                <DownloadIcon className="size-3.5" />
                {gt`3MF (Multi-Color)`}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void runExport("glb")}>
                <DownloadIcon className="size-3.5" />
                {gt`GLB (3D Scene)`}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void runExport("dxf")}>
                <DownloadIcon className="size-3.5" />
                {gt`DXF (2D Cut)`}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void runExport("py")}>
                <DownloadIcon className="size-3.5" />
                {gt`build123d .py (STEP)`}
              </Button>
            </div>
          </div>

          {/* Build steps */}
          {spec.build && spec.build.steps.length > 0 ? (
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-xs font-semibold text-foreground">{gt`Build Steps`}</div>
              <ol className="mt-2 space-y-2">
                {spec.build.steps.map((step, index) => (
                  <li
                    key={step.title}
                    className="rounded-md border border-border bg-background p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {`${index + 1}. ${step.title}`}
                      </span>
                      {step.partIds && step.partIds.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setHighlightedPartIds(new Set(step.partIds));
                            selectTab("editor");
                          }}
                          className="rounded bg-accent px-2 py-0.5 text-2xs text-accent-foreground hover:bg-accent/80"
                        >
                          {gt`Highlight in 3D`}
                        </button>
                      ) : null}
                    </div>
                    {step.detail ? (
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {step.detail}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {/* Hardware and print notes */}
          {spec.build?.hardware || spec.build?.notes ? (
            <div className="space-y-2 rounded-lg border border-border bg-card p-3">
              {spec.build.hardware && spec.build.hardware.length > 0 ? (
                <div>
                  <div className="text-xs font-semibold text-foreground">{gt`Hardware & BOM`}</div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                    {spec.build.hardware.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {spec.build.notes ? (
                <div>
                  <div className="text-xs font-semibold text-foreground">{gt`Print Notes`}</div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {spec.build.notes}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Parts and Cut List with per-part STL download */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs font-semibold text-foreground">{gt`Parts & Cut List`}</div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border text-2xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-2 font-medium">{gt`Part`}</th>
                    <th className="py-1.5 pr-2 font-medium">{gt`Size (mm)`}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{gt`Vol`}</th>
                    <th className="py-1.5 text-right font-medium">{gt`Export`}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {metrics.parts.map((part) => (
                    <tr key={part.id} className="text-foreground">
                      <td className="py-1.5 pr-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block size-2.5 shrink-0 rounded-full border border-border"
                            style={{ backgroundColor: part.color }}
                          />
                          <span className="truncate">{part.name}</span>
                        </div>
                      </td>
                      <td className="py-1.5 pr-2 font-mono text-2xs text-muted-foreground">
                        {`${Math.round(part.size[0])}×${Math.round(part.size[1])}×${Math.round(part.size[2])}`}
                      </td>
                      <td className="py-1.5 pr-2 text-right font-mono text-2xs text-muted-foreground">
                        {`${part.volumeCm3.toFixed(1)} cm³`}
                      </td>
                      <td className="py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => void runExport("stl", part.id)}
                          className="rounded bg-accent px-1.5 py-0.5 text-2xs text-accent-foreground hover:bg-accent/80"
                        >
                          {gt`STL`}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <Build3DViewport
            spec={spec}
            mode={activeTab === "try" ? "try" : "editor"}
            toolMode={toolMode}
            selectedPartId={selectedPartId}
            highlightedPartIds={highlightedPartIds}
            hiddenPartIds={hiddenPartIds}
            wireframe={wireframe}
            xray={xray}
            explodeAmount={explodeAmount}
            sectionAxis={sectionAxis}
            sectionPosition={sectionPosition}
            stressOverlay={activeTab === "try" && stressOverlay}
            stressPartId={stressPartId}
            stressLoadNewtons={stressLoadNewtons}
            stressDirection={stressDirection}
            motionValues={motionValues}
            playingMotion={activeTab === "try" && playingMotion}
            measurement={measurement}
            changePin={changePin}
            cameraPresetRequest={cameraPresetRequest}
            onSelectPart={(id) => {
              setSelectedPartId(id);
              if (highlightedPartIds.size > 0) setHighlightedPartIds(new Set());
            }}
            onSetMotionValue={setMotionValue}
            onTriggerPartMotion={triggerPartMotion}
            onMeasurementChange={setMeasurement}
            onChangePin={setChangePin}
            onStressSummary={setStressSummary}
          />

          {/* Top-right floating viewport controls */}
          <div className="pointer-events-auto absolute top-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-border bg-card/90 p-1 backdrop-blur">
            <button
              type="button"
              onClick={() => triggerCameraPreset("iso")}
              aria-label={gt`Reset view`}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <RotateCcwIcon className="size-3" />
              {gt`Reset`}
            </button>
            <button
              type="button"
              onClick={() => triggerCameraPreset("front")}
              className="rounded px-1.5 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {gt`Front`}
            </button>
            <button
              type="button"
              onClick={() => triggerCameraPreset("side")}
              className="rounded px-1.5 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {gt`Side`}
            </button>
            <button
              type="button"
              onClick={() => triggerCameraPreset("top")}
              className="rounded px-1.5 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {gt`Top`}
            </button>
            <div className="mx-0.5 h-3.5 w-px bg-border" />
            <button
              type="button"
              onClick={() => setWireframe((prev) => !prev)}
              aria-label={gt`Wireframe`}
              className={cn(
                "rounded p-1 transition-colors",
                wireframe
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent",
              )}
            >
              <Grid3x3Icon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setXray((prev) => !prev)}
              aria-label={gt`X-Ray`}
              className={cn(
                "rounded p-1 transition-colors",
                xray ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent",
              )}
            >
              <LayersIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPartsDrawerOpen((prev) => !prev)}
              className={cn(
                "rounded px-2 py-1 text-2xs font-medium transition-colors",
                partsDrawerOpen
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {gt`Parts`}
            </button>
          </div>

          {/* Live "Still working..." pill when agent is actively running */}
          {props.isAgentWorking ? (
            <div className="pointer-events-none absolute top-3 left-1/2 z-10 -translate-x-1/2">
              <div className="inline-flex items-center gap-2 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow-lg">
                <span className="size-1.5 rounded-full bg-primary-foreground" />
                {gt`Still working...`}
              </div>
            </div>
          ) : null}

          {/* Parts drawer with direct W/H/D mm & color editing */}
          {partsDrawerOpen ? (
            <div className="absolute top-14 right-3 bottom-20 z-10 flex w-64 flex-col overflow-hidden rounded-lg border border-border bg-card/95 shadow-xl backdrop-blur">
              <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                <span>{gt`Parts (${{ count: spec.parts.length }})`}</span>
                <div className="flex items-center gap-2">
                  {hasPartOverrides ? (
                    <button
                      type="button"
                      onClick={() => setPartOverrides({})}
                      className="text-2xs font-normal text-warning hover:underline"
                    >
                      {gt`Reset edits`}
                    </button>
                  ) : null}
                  {hiddenPartIds.size > 0 ? (
                    <button
                      type="button"
                      onClick={() => setHiddenPartIds(new Set())}
                      className="text-2xs font-normal text-primary hover:underline"
                    >
                      {gt`Show all`}
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="flex-1 space-y-0.5 overflow-y-auto p-1.5">
                {spec.parts.map((part) => {
                  const isHidden = hiddenPartIds.has(part.id);
                  const isSelected = selectedPartId === part.id;
                  return (
                    <div
                      key={part.id}
                      className={cn(
                        "flex items-center justify-between gap-1.5 rounded px-2 py-1 text-xs",
                        isSelected
                          ? "bg-accent text-accent-foreground"
                          : "text-foreground hover:bg-accent/60",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPartId(part.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span
                          className="inline-block size-2.5 shrink-0 rounded-full border border-border"
                          style={{ backgroundColor: part.color }}
                        />
                        <span className="truncate">{part.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => togglePartVisibility(part.id)}
                        aria-label={isHidden ? gt`Show part` : gt`Hide part`}
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                      >
                        {isHidden ? (
                          <EyeOffIcon className="size-3.5" />
                        ) : (
                          <EyeIcon className="size-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
              {selectedPart ? (
                <div className="space-y-2 border-t border-border bg-background/80 p-2.5 text-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-foreground">
                      {selectedPart.name}
                    </span>
                    <input
                      type="color"
                      value={selectedPart.color}
                      onChange={(event) => updatePartColor(selectedPart.id, event.target.value)}
                      aria-label={gt`Part color`}
                      className="h-5 w-7 cursor-pointer rounded border border-border bg-transparent"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <label className="flex flex-col gap-0.5 text-muted-foreground">
                      <span>{gt`W (mm)`}</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={Math.round(selectedPart.size[0])}
                        onChange={(event) =>
                          updatePartSizeAxis(selectedPart.id, 0, Number(event.target.value))
                        }
                        className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-muted-foreground">
                      <span>{gt`H (mm)`}</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={Math.round(selectedPart.size[1])}
                        onChange={(event) =>
                          updatePartSizeAxis(selectedPart.id, 1, Number(event.target.value))
                        }
                        className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-muted-foreground">
                      <span>{gt`D (mm)`}</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={Math.round(selectedPart.size[2])}
                        onChange={(event) =>
                          updatePartSizeAxis(selectedPart.id, 2, Number(event.target.value))
                        }
                        className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                      />
                    </label>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Inline Change Pin Popover */}
          {activeTab === "editor" && changePin ? (
            <div className="pointer-events-auto absolute bottom-20 left-1/2 z-20 flex w-80 -translate-x-1/2 flex-col gap-2 rounded-lg border border-border bg-card/95 p-3 text-xs shadow-2xl backdrop-blur">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-foreground">
                  {gt`Pin on ${{ name: changePin.partName }}`}
                </span>
                <button
                  type="button"
                  onClick={() => setChangePin(null)}
                  aria-label={gt`Dismiss pin`}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
              <div className="font-mono text-3xs text-muted-foreground">
                {gt`${{ x: changePin.pointMm[0] }}, ${{ y: changePin.pointMm[1] }}, ${{ z: changePin.pointMm[2] }} mm`}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={changeNote}
                  onChange={(event) => setChangeNote(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") submitChangePin();
                  }}
                  placeholder={gt`Describe the change here...`}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
                <Button size="xs" variant="default" onClick={submitChangePin}>
                  {gt`Ask`}
                </Button>
              </div>
            </div>
          ) : null}

          {/* Bottom floating bar */}
          {activeTab === "editor" ? (
            <div className="pointer-events-auto absolute bottom-3 left-1/2 z-10 flex max-w-[95%] -translate-x-1/2 flex-col items-center gap-1.5">
              {/* Contextual sub-bar for Measure / Section / Explode */}
              {toolMode === "measure" ? (
                <div className="flex items-center gap-2 rounded-lg border border-border bg-card/95 px-3 py-1 text-2xs text-foreground shadow-lg backdrop-blur">
                  {measurement && measurement.distanceMm > 0 ? (
                    <>
                      <span className="font-mono font-semibold text-primary">
                        {`${measurement.distanceMm.toFixed(1)} mm`}
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {gt`(ΔX ${{ dx: measurement.dx.toFixed(1) }} · ΔY ${{ dy: measurement.dy.toFixed(1) }} · ΔZ ${{ dz: measurement.dz.toFixed(1) }})`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setMeasurement(null)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        {gt`Clear`}
                      </button>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {measurement
                        ? gt`Click second point on model to measure`
                        : gt`Click any two points on the 3D model to measure in mm`}
                    </span>
                  )}
                </div>
              ) : null}

              {toolMode === "section" ? (
                <div className="flex items-center gap-2 rounded-lg border border-border bg-card/95 px-3 py-1 text-2xs text-foreground shadow-lg backdrop-blur">
                  <span className="text-muted-foreground">{gt`Cross-Section`}</span>
                  {(["x", "y", "z"] as const).map((axis) => (
                    <button
                      key={axis}
                      type="button"
                      onClick={() => setSectionAxis(axis)}
                      className={cn(
                        "rounded px-1.5 py-0.5 font-mono uppercase",
                        sectionAxis === axis
                          ? "bg-primary text-primary-foreground"
                          : "bg-accent text-accent-foreground",
                      )}
                    >
                      {axis}
                    </button>
                  ))}
                  <input
                    type="range"
                    min={0.05}
                    max={0.98}
                    step={0.01}
                    value={sectionPosition}
                    onChange={(event) => setSectionPosition(Number(event.target.value))}
                    aria-label={gt`Cross-section cut position`}
                    className="w-28 accent-primary"
                  />
                </div>
              ) : null}

              {/* Main CAD tool pill */}
              <div className="flex flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-card/95 px-2 py-1 text-xs shadow-xl backdrop-blur">
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("select");
                    setChangePin(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "select"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <MousePointer2Icon className="size-3.5" />
                  {gt`Select`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("measure");
                    setChangePin(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "measure"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <RulerIcon className="size-3.5" />
                  {gt`Measure`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("section");
                    setChangePin(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "section"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <ScissorsIcon className="size-3.5" />
                  {gt`Section`}
                </button>
                <label className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-2xs text-muted-foreground">
                  <Maximize2Icon className="size-3" />
                  <span>{gt`Explode`}</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={explodeAmount}
                    onChange={(event) => setExplodeAmount(Number(event.target.value))}
                    aria-label={gt`Exploded view amount`}
                    className="w-16 accent-primary"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setToolMode(toolMode === "change" ? "select" : "change")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "change"
                      ? "bg-primary text-primary-foreground"
                      : "bg-accent text-accent-foreground hover:bg-accent/80",
                  )}
                >
                  <MessageSquarePlusIcon className="size-3.5" />
                  {gt`Change`}
                </button>
              </div>

              <div className="text-3xs text-muted-foreground">
                {gt`Have someone qualified check any design before it is used.`}
              </div>
            </div>
          ) : (
            <div className="pointer-events-auto absolute right-3 bottom-3 left-3 z-10 flex flex-col gap-2 rounded-lg border border-border bg-card/95 p-2.5 text-xs shadow-xl backdrop-blur">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPlayingMotion((prev) => !prev)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      playingMotion
                        ? "bg-primary text-primary-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    {playingMotion ? (
                      <PauseIcon className="size-3.5" />
                    ) : (
                      <PlayIcon className="size-3.5" />
                    )}
                    {playingMotion ? gt`Pause` : gt`Play motion`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStressOverlay((prev) => !prev)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      stressOverlay
                        ? "bg-warning text-warning-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <ActivityIcon className="size-3.5" />
                    {gt`Stress test`}
                  </button>
                </div>

                {!stressOverlay ? (
                  <span className="text-2xs text-muted-foreground">
                    {gt`Drag hinges, press buttons, or spin wheels directly in 3D`}
                  </span>
                ) : null}
              </div>

              {stressOverlay ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
                  <select
                    value={stressPartId ?? ""}
                    onChange={(event) => setStressPartId(event.target.value || null)}
                    aria-label={gt`Part to stress test`}
                    className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground"
                  >
                    <option value="">{gt`All parts`}</option>
                    {spec.parts.map((part) => (
                      <option key={part.id} value={part.id}>
                        {part.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={stressDirection}
                    onChange={(event) =>
                      setStressDirection(event.target.value as StressLoadDirection)
                    }
                    aria-label={gt`Load direction`}
                    className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground"
                  >
                    <option value="down">{gt`Downward load`}</option>
                    <option value="side">{gt`Side load`}</option>
                    <option value="pull">{gt`Pull load`}</option>
                    <option value="twist">{gt`Twist / torque`}</option>
                  </select>
                  <span>{gt`${{ newtons: stressLoadNewtons }}N`}</span>
                  <input
                    type="range"
                    min={5}
                    max={200}
                    step={5}
                    value={stressLoadNewtons}
                    onChange={(event) => setStressLoadNewtons(Number(event.target.value))}
                    aria-label={gt`Stress test load in Newtons`}
                    className="w-24 accent-primary"
                  />
                  {stressSummary ? (
                    <span className="font-mono text-warning">
                      {gt`Peak ${{ mpa: stressSummary.maxStressMpa }} MPa · Defl ${{ mm: stressSummary.maxDeflectionMm }}mm · SF ${{ sf: stressSummary.safetyFactor }}x`}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {movingParts.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                  {movingParts.map((part) => {
                    const motion = part.motion!;
                    const label = motion.label ?? part.name;
                    const value = motionValues[part.id] ?? 0;
                    if (motion.type === "hinge") {
                      return (
                        <label
                          key={part.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-2xs text-foreground"
                        >
                          <span>{label}</span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={value}
                            onChange={(event) =>
                              setMotionValue(part.id, Number(event.target.value))
                            }
                            className="w-20 accent-primary"
                          />
                        </label>
                      );
                    }
                    return (
                      <button
                        key={part.id}
                        type="button"
                        onClick={() => triggerPartMotion(part.id)}
                        className="rounded-md border border-border bg-background px-2 py-1 text-2xs text-foreground hover:bg-accent"
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {stressOverlay ? (
                <div className="text-3xs text-muted-foreground">
                  {gt`Early analytical estimate only (single-part, no infill or impact modeling). Physically test any load-bearing part.`}
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
