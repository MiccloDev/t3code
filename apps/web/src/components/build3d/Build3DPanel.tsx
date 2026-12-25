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
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RotateCcwIcon,
  WrenchIcon,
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
} from "./build3dExporters";
import { computePartStressScore, computeSpecMetrics } from "./build3dGeometry";
import {
  SAMPLE_CASSETTE_PLAYER_SPEC,
  type Build3DRevision,
  type Build3DSpec,
} from "./build3dSchema";
import { Build3DViewport, type Build3DCameraPreset } from "./Build3DViewport";

type Build3DTab = "editor" | "try" | "build";

interface PrinterProfile {
  readonly id: string;
  readonly name: string;
  readonly bedMm: readonly [number, number, number];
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

  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [highlightedPartIds, setHighlightedPartIds] = useState<ReadonlySet<string>>(new Set());
  const [hiddenPartIds, setHiddenPartIds] = useState<ReadonlySet<string>>(new Set());
  const [partsDrawerOpen, setPartsDrawerOpen] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [xray, setXray] = useState(false);
  const [exploded, setExploded] = useState(false);

  const [motionValues, setMotionValues] = useState<Readonly<Record<string, number>>>({});
  const [playingMotion, setPlayingMotion] = useState(false);
  const [stressOverlay, setStressOverlay] = useState(false);
  const [stressLoadNewtons, setStressLoadNewtons] = useState(40);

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
  const spec: Build3DSpec | null = activeRevision
    ? activeRevision.spec
    : useSampleSpec
      ? SAMPLE_CASSETTE_PLAYER_SPEC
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

  const triggerPartMotion = (partId: string) => {
    if (!spec) return;
    const part = spec.parts.find((item) => item.id === partId);
    if (!part?.motion) return;
    if (part.motion.type === "slide") {
      setMotionValues((prev) => ({ ...prev, [partId]: 1 }));
      if (part.motion.springBack !== false) {
        setTimeout(() => {
          setMotionValues((prev) => ({ ...prev, [partId]: 0 }));
        }, 320);
      }
    } else if (part.motion.type === "hinge") {
      setMotionValues((prev) => ({ ...prev, [partId]: (prev[partId] ?? 0) > 0.5 ? 0 : 1 }));
    } else if (part.motion.type === "spin") {
      setPlayingMotion((prev) => !prev);
    }
  };

  const runExport = async (format: "stl" | "3mf" | "glb" | "dxf" | "py") => {
    if (!spec) return;
    setExportStatus(gt`Exporting ${{ format: format.toUpperCase() }}...`);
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
            {gt`Describe any physical object in chat with 3D Build toggled on. T3 Code renders it live with Editor, Try it (moving parts and stress estimate), and Build it (STL, 3MF, DXF, cut list, and steps).`}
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
  const fitsPrinterBed =
    metrics.widthMm <= printer.bedMm[0] &&
    metrics.depthMm <= printer.bedMm[1] &&
    metrics.heightMm <= printer.bedMm[2];
  const highestStressPart = spec.parts.reduce(
    (best, part) => {
      const score = computePartStressScore(part, stressLoadNewtons);
      return score > best.score ? { part, score } : best;
    },
    { part: spec.parts[0]!, score: 0 },
  );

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
                    onClick={() => setSelectedRevisionIndex(idx)}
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
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Dimensions`}</div>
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

          {/* Printer bed fit */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HammerIcon className="size-4 text-muted-foreground" />
                <span className="text-xs font-semibold text-foreground">{gt`Printer Bed Fit`}</span>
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
            <div className="mt-2 flex items-center gap-2 text-xs">
              {fitsPrinterBed ? (
                <>
                  <CheckCircle2Icon className="size-4 shrink-0 text-success" />
                  <span className="text-success">
                    {gt`Fits comfortably on ${{ printer: printer.name }} build plate.`}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangleIcon className="size-4 shrink-0 text-warning" />
                  <span className="text-warning">
                    {gt`Exceeds ${{ printer: printer.name }} bed (${{ bed: printer.bedMm.join("×") }}mm). Split parts or scale down before printing.`}
                  </span>
                </>
              )}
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
                {gt`STL (3D Print)`}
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

          {/* Parts and Cut List */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs font-semibold text-foreground">{gt`Parts & Cut List`}</div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border text-2xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-2 font-medium">{gt`Part`}</th>
                    <th className="py-1.5 pr-2 font-medium">{gt`Group`}</th>
                    <th className="py-1.5 pr-2 font-medium">{gt`Size (mm)`}</th>
                    <th className="py-1.5 text-right font-medium">{gt`Vol`}</th>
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
                      <td className="py-1.5 pr-2 text-muted-foreground">{part.group}</td>
                      <td className="py-1.5 pr-2 font-mono text-2xs text-muted-foreground">
                        {`${Math.round(part.size[0])}×${Math.round(part.size[1])}×${Math.round(part.size[2])}`}
                      </td>
                      <td className="py-1.5 text-right font-mono text-2xs text-muted-foreground">
                        {`${part.volumeCm3.toFixed(1)} cm³`}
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
            selectedPartId={selectedPartId}
            highlightedPartIds={highlightedPartIds}
            hiddenPartIds={hiddenPartIds}
            wireframe={wireframe}
            xray={xray}
            exploded={exploded}
            stressOverlay={activeTab === "try" && stressOverlay}
            stressLoadNewtons={stressLoadNewtons}
            motionValues={motionValues}
            playingMotion={activeTab === "try" && playingMotion}
            cameraPresetRequest={cameraPresetRequest}
            onSelectPart={(id) => {
              setSelectedPartId(id);
              if (highlightedPartIds.size > 0) setHighlightedPartIds(new Set());
            }}
            onTriggerPartMotion={triggerPartMotion}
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
              onClick={() => setExploded((prev) => !prev)}
              aria-label={gt`Exploded view`}
              className={cn(
                "rounded p-1 transition-colors",
                exploded
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent",
              )}
            >
              <Maximize2Icon className="size-3.5" />
            </button>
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

          {/* Parts drawer */}
          {partsDrawerOpen ? (
            <div className="absolute top-14 right-3 bottom-16 z-10 flex w-60 flex-col overflow-hidden rounded-lg border border-border bg-card/95 shadow-xl backdrop-blur">
              <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                <span>{gt`Parts (${{ count: spec.parts.length }})`}</span>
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
            </div>
          ) : null}

          {/* Bottom floating bar */}
          {activeTab === "editor" ? (
            <div className="pointer-events-auto absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-card/95 px-3 py-1.5 text-xs shadow-xl backdrop-blur">
              {selectedPart ? (
                <>
                  <span
                    className="inline-block size-2.5 shrink-0 rounded-full border border-border"
                    style={{ backgroundColor: selectedPart.color }}
                  />
                  <span className="max-w-44 truncate font-medium text-foreground">
                    {selectedPart.name}
                  </span>
                  <span className="font-mono text-2xs text-muted-foreground">
                    {gt`${{ w: Math.round(selectedPart.size[0]) }}×${{ h: Math.round(selectedPart.size[1]) }}×${{ d: Math.round(selectedPart.size[2]) }}mm`}
                  </span>
                  {props.onRequestPartChange ? (
                    <button
                      type="button"
                      onClick={() =>
                        props.onRequestPartChange?.(
                          gt`Change part "${{ name: selectedPart.name }}" (${{ id: selectedPart.id }}): `,
                        )
                      }
                      className="rounded-md bg-primary px-2.5 py-1 text-2xs font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      {gt`Change`}
                    </button>
                  ) : null}
                </>
              ) : (
                <span className="text-2xs text-muted-foreground">
                  {gt`${{ width: Math.round(metrics.widthMm) }}×${{ depth: Math.round(metrics.depthMm) }}×${{ height: Math.round(metrics.heightMm) }} mm · Click any part to inspect or change`}
                </span>
              )}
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

                {stressOverlay ? (
                  <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                    <span>{gt`Load: ${{ newtons: stressLoadNewtons }}N`}</span>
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
                    <span className="hidden text-warning sm:inline">
                      {gt`Peak: ${{ name: highestStressPart.part.name }} (${{ pct: Math.round(highestStressPart.score * 100) }}%)`}
                    </span>
                  </div>
                ) : (
                  <span className="text-2xs text-muted-foreground">
                    {gt`Click moving parts in 3D or use controls below`}
                  </span>
                )}
              </div>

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
                              setMotionValues((prev) => ({
                                ...prev,
                                [part.id]: Number(event.target.value),
                              }))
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
                  {gt`Early analytical estimate only. Physically test any load-bearing or safety-critical part.`}
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
