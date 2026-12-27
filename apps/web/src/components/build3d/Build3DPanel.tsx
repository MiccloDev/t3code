import { generateBuild3DBlueprintSvg } from "@t3tools/shared/build3dAnalysis";
import { part, plural, useGT } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ApertureIcon,
  BoxIcon,
  CameraIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Code2Icon,
  CrosshairIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  FlameIcon,
  FlaskConicalIcon,
  GaugeIcon,
  GitCompareIcon,
  Grid3x3Icon,
  LayersIcon,
  Maximize2Icon,
  MessageSquarePlusIcon,
  MousePointer2Icon,
  MoveIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Redo2Icon,
  RefreshCwIcon,
  Rotate3dIcon,
  RotateCcwIcon,
  RulerIcon,
  ScissorsIcon,
  SendIcon,
  SlidersHorizontalIcon,
  TagIcon,
  Undo2Icon,
  Volume2Icon,
  VolumeXIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { playMechanicalSound } from "./build3dAudio";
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
  exportSinglePartToSTL,
} from "./build3dExporters";
import {
  compileBuild3DAssemblyAsync,
  computeSpecMetrics,
  layoutPrintPlates,
  type CompiledAssemblyBundle,
  type OverhangSummary,
  type PartStressSummary,
  type StressLoadDirection,
  type WallThicknessSummary,
} from "./build3dGeometry";
import type { Build3DStudioPreset } from "./build3dMaterials";
import type { Build3DTryScene } from "./build3dScenes";
import {
  diffBuild3DSpecs,
  inferPartFabrication,
  SAMPLE_CASSETTE_PLAYER_SPEC,
  validateBuild3DSpec,
  type Build3DMaterialKind,
  type Build3DPartFabrication,
  type Build3DRevision,
  type Build3DSpec,
} from "./build3dSchema";
import { SAMPLE_BREP_ENCLOSURE_SCRIPT } from "./sampleBrepEnclosure";
import { SAMPLE_CAD_FIELD_RADIO_SCRIPT } from "./sampleCadFieldRadio";
import {
  Build3DViewport,
  type Build3DAnalysisMode,
  type Build3DCameraPreset,
  type Build3DChangePin,
  type Build3DGizmoMode,
  type Build3DMeasurement,
  type Build3DSectionAxis,
  type Build3DToolMode,
  type Build3DViewportHandle,
} from "./Build3DViewport";

type Build3DTab = "editor" | "try" | "build";
type BuildViewMode = "trays" | "plate" | "assembly" | "drawing";

interface PrinterProfile {
  readonly id: string;
  readonly name: string;
  readonly bedMm: readonly [number, number, number];
}

interface PartOverride {
  readonly size?: readonly [number, number, number] | undefined;
  readonly position?: readonly [number, number, number] | undefined;
  readonly rotation?: readonly [number, number, number] | undefined;
  readonly color?: string | undefined;
  readonly material?: Build3DMaterialKind | undefined;
  readonly fabrication?: Build3DPartFabrication | undefined;
}

const PRINTER_PROFILES: ReadonlyArray<PrinterProfile> = [
  { id: "bambu-a1-mini", name: "Bambu Lab A1 Mini", bedMm: [180, 180, 180] },
  { id: "bambu-a1", name: "Bambu Lab A1 / P1S / X1C", bedMm: [256, 256, 256] },
  { id: "prusa-mk4", name: "Prusa MK4 / MK4S", bedMm: [250, 210, 220] },
  { id: "prusa-mini", name: "Prusa MINI+", bedMm: [180, 180, 180] },
  { id: "ender-3", name: "Creality Ender 3", bedMm: [220, 220, 250] },
];

const MATERIAL_OPTIONS: ReadonlyArray<Build3DMaterialKind> = [
  "pla",
  "matte",
  "glossy",
  "metal",
  "brass",
  "glass",
  "rubber",
  "wood",
];

const FABRICATION_OPTIONS: ReadonlyArray<Build3DPartFabrication> = [
  "3d-print",
  "laser-cut",
  "cnc",
  "hardware",
  "decal",
];

function overridesStorageKey(threadKey: string | undefined, versionKey: string): string {
  return `t3.build3d.overrides:${threadKey ?? "default"}:${versionKey}`;
}

function readStoredOverrides(key: string): Readonly<Record<string, PartOverride>> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Readonly<Record<string, PartOverride>>)
      : {};
  } catch {
    return {};
  }
}

function writeStoredOverrides(
  key: string,
  overrides: Readonly<Record<string, PartOverride>>,
): void {
  if (typeof window === "undefined") return;
  try {
    if (Object.keys(overrides).length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(overrides));
    }
  } catch {
    // Ignore storage quota failures
  }
}

function formatOverridesPromptNote(
  baseSpec: Build3DSpec,
  overrides: Readonly<Record<string, PartOverride>>,
): string {
  const lines: string[] = [];
  for (const [partId, ov] of Object.entries(overrides)) {
    const part = baseSpec.parts.find((item) => item.id === partId);
    if (!part) continue;
    const chunks: string[] = [];
    if (ov.size) chunks.push(`size=[${ov.size.map((n) => Number(n.toFixed(1))).join(", ")}]mm`);
    if (ov.position) {
      chunks.push(`position=[${ov.position.map((n) => Number(n.toFixed(1))).join(", ")}]mm`);
    }
    if (ov.rotation) {
      chunks.push(`rotation=[${ov.rotation.map((n) => Math.round(n)).join(", ")}]deg`);
    }
    if (ov.color) chunks.push(`color=${ov.color}`);
    if (ov.material) chunks.push(`material=${ov.material}`);
    if (ov.fabrication) chunks.push(`fabrication=${ov.fabrication}`);
    if (chunks.length > 0) {
      lines.push(`- "${part.name}" (${part.id}): ${chunks.join(", ")}`);
    }
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt addendum stays English
  return lines.length > 0 ? `\nKeep these manual part edits:\n${lines.join("\n")}` : "";
}

export interface Build3DPanelProps {
  readonly threadKey?: string | undefined;
  readonly revisions: ReadonlyArray<Build3DRevision>;
  readonly isAgentWorking: boolean;
  readonly onRequestPartChange?:
    | ((
        promptPrefix: string,
        snapshot?: { readonly blob: Blob; readonly filename: string } | null,
      ) => void)
    | undefined;
}

export function Build3DPanel(props: Build3DPanelProps) {
  const gt = useGT();
  const [activeTab, setActiveTab] = useState<Build3DTab>("editor");
  const [selectedRevisionIndex, setSelectedRevisionIndex] = useState<number | null>(null);
  const [sampleKind, setSampleKind] = useState<"none" | "cassette" | "cad-radio" | "brep-dac">(
    "none",
  );
  const [compiledState, setCompiledState] = useState<{
    readonly sourceKey: string;
    readonly bundle: CompiledAssemblyBundle;
  } | null>(null);

  // Editor state
  const [studioPreset, setStudioPreset] = useState<Build3DStudioPreset>("studio");
  const [pathTrace, setPathTrace] = useState(false);
  const [pathTraceSamples, setPathTraceSamples] = useState(0);
  const [pathTraceMaxSamples, setPathTraceMaxSamples] = useState(96);
  const [turntable, setTurntable] = useState(false);
  const [showCenterOfMass, setShowCenterOfMass] = useState(false);
  const [toolMode, setToolMode] = useState<Build3DToolMode>("select");
  const [gizmoMode, setGizmoMode] = useState<Build3DGizmoMode>("none");
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [highlightedPartIds, setHighlightedPartIds] = useState<ReadonlySet<string>>(new Set());
  const [hiddenPartIds, setHiddenPartIds] = useState<ReadonlySet<string>>(new Set());
  const [partsDrawerOpen, setPartsDrawerOpen] = useState(false);
  const [customizeDrawerOpen, setCustomizeDrawerOpen] = useState(false);
  const [codeDrawerOpen, setCodeDrawerOpen] = useState(false);
  const [cadParamOverrides, setCadParamOverrides] = useState<Readonly<Record<string, number>>>({});
  const [customCadScript, setCustomCadScript] = useState<string | null>(null);
  const [codeDraft, setCodeDraft] = useState("");
  const [dfmDrawerOpen, setDfmDrawerOpen] = useState(false);
  const [comparePrevious, setComparePrevious] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [xray, setXray] = useState(false);
  const [explodeAmount, setExplodeAmount] = useState(0);
  const [sectionAxis, setSectionAxis] = useState<Build3DSectionAxis>("z");
  const [sectionPosition, setSectionPosition] = useState(0.55);
  const [measurement, setMeasurement] = useState<Build3DMeasurement | null>(null);
  const [changePin, setChangePin] = useState<Build3DChangePin | null>(null);
  const [changeNote, setChangeNote] = useState("");
  const [attachPinScreenshot, setAttachPinScreenshot] = useState(true);

  const latestRevisionIndex = props.revisions.length > 0 ? props.revisions.length - 1 : null;
  const effectiveRevisionIndex =
    selectedRevisionIndex !== null && props.revisions[selectedRevisionIndex]
      ? selectedRevisionIndex
      : latestRevisionIndex;
  const activeRevision =
    effectiveRevisionIndex !== null ? (props.revisions[effectiveRevisionIndex] ?? null) : null;
  const previousRevision =
    effectiveRevisionIndex !== null && effectiveRevisionIndex > 0
      ? (props.revisions[effectiveRevisionIndex - 1] ?? null)
      : null;

  const storageKey = overridesStorageKey(
    props.threadKey,
    activeRevision ? `v${activeRevision.version}` : "sample",
  );
  const [overridesByKey, setOverridesByKey] = useState<
    Readonly<Record<string, Readonly<Record<string, PartOverride>>>>
  >(() => ({ [storageKey]: readStoredOverrides(storageKey) }));
  const [undoStack, setUndoStack] = useState<ReadonlyArray<Readonly<Record<string, PartOverride>>>>(
    [],
  );
  const [redoStack, setRedoStack] = useState<ReadonlyArray<Readonly<Record<string, PartOverride>>>>(
    [],
  );

  const partOverrides: Readonly<Record<string, PartOverride>> =
    overridesByKey[storageKey] ?? readStoredOverrides(storageKey);

  // Try-it state
  const [tryScene, setTryScene] = useState<Build3DTryScene>("studio");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const lastDetentSoundMsRef = useRef(0);
  const [motionValues, setMotionValues] = useState<Readonly<Record<string, number>>>({});
  const [spinningPartIds, setSpinningPartIds] = useState<ReadonlySet<string>>(new Set());
  const [poweredOffPartIds, setPoweredOffPartIds] = useState<ReadonlySet<string>>(new Set());
  const [playingMotion, setPlayingMotion] = useState(false);
  const [showAllCallouts, setShowAllCallouts] = useState(false);
  const [analysisMode, setAnalysisMode] = useState<Build3DAnalysisMode>("none");
  const [stressPartId, setStressPartId] = useState<string | null>(null);
  const [stressLoadNewtons, setStressLoadNewtons] = useState(40);
  const [stressDirection, setStressDirection] = useState<StressLoadDirection>("down");
  const [stressSummary, setStressSummary] = useState<PartStressSummary | null>(null);
  const [overhangSummary, setOverhangSummary] = useState<OverhangSummary | null>(null);
  const [thicknessSummary, setThicknessSummary] = useState<WallThicknessSummary | null>(null);

  // Build-it state
  const [buildViewMode, setBuildViewMode] = useState<BuildViewMode>("trays");
  const [printerId, setPrinterId] = useState("bambu-a1");
  const [groupPlateByColor, setGroupPlateByColor] = useState(false);
  const [autoOrientPlate, setAutoOrientPlate] = useState(true);
  const [plateOverhangOverlay, setPlateOverhangOverlay] = useState(false);
  const [plateLayerEnabled, setPlateLayerEnabled] = useState(false);
  const [plateLayerHeightMm, setPlateLayerHeightMm] = useState(6.0);
  const [playPlatePrint, setPlayPlatePrint] = useState(false);
  const [plateOverhangSummary, setPlateOverhangSummary] = useState<OverhangSummary | null>(null);
  const [activePlateIndex, setActivePlateIndex] = useState(0);
  const [assemblyStepIndex, setAssemblyStepIndex] = useState(0);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const [cameraPresetRequest, setCameraPresetRequest] = useState<{
    readonly id: number;
    readonly preset: Build3DCameraPreset;
  } | null>(null);

  const viewportHandleRef = useRef<Build3DViewportHandle | null>(null);

  const baseCadScript = activeRevision
    ? activeRevision.kind === "cad"
      ? (activeRevision.cadScript ?? null)
      : null
    : sampleKind === "cad-radio"
      ? SAMPLE_CAD_FIELD_RADIO_SCRIPT
      : sampleKind === "brep-dac"
        ? SAMPLE_BREP_ENCLOSURE_SCRIPT
        : null;

  const activeCadScript = customCadScript ?? baseCadScript;

  const activeJsonSpec = activeRevision
    ? activeRevision.kind === "cad"
      ? null
      : activeRevision.spec
    : sampleKind === "cassette"
      ? SAMPLE_CASSETTE_PLAYER_SPEC
      : null;

  const paramOverrideKey = JSON.stringify(cadParamOverrides);
  const compileSourceKey = activeCadScript
    ? `cad:${activeRevision?.version ?? "sample"}:${activeRevision?.isStreaming ? "stream" : "done"}:${paramOverrideKey}:${activeCadScript}`
    : activeJsonSpec
      ? `json:${activeRevision?.version ?? "sample"}:${activeRevision?.isStreaming ? "stream" : "done"}:${activeJsonSpec.title}:${activeJsonSpec.parts.length}`
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- compiles active t3-cad script or t3-3d spec asynchronously via Manifold-3D WASM
  useEffect(() => {
    if (!compileSourceKey) return;
    if (activeCadScript && activeRevision?.isStreaming) return;
    let cancelled = false;
    void compileBuild3DAssemblyAsync(
      activeCadScript
        ? {
            kind: "cad",
            cadScript: activeCadScript,
            paramOverrides: cadParamOverrides,
          }
        : { kind: "json", spec: activeJsonSpec ?? undefined },
    ).then((bundle) => {
      if (!cancelled) {
        setCompiledState({ sourceKey: compileSourceKey, bundle });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    compileSourceKey,
    activeCadScript,
    activeJsonSpec,
    activeRevision?.isStreaming,
    cadParamOverrides,
  ]);

  const activeCompiledBundle =
    compiledState && compiledState.sourceKey === compileSourceKey ? compiledState.bundle : null;

  const baseSpec: Build3DSpec | null = activeCadScript
    ? (activeCompiledBundle?.spec ?? null)
    : activeJsonSpec;

  const hasPartOverrides = Object.keys(partOverrides).length > 0;

  // Keep Manifold compiled meshes for every part whose size override did not alter local geometry.
  const effectiveCompiledMeshes =
    activeCompiledBundle?.ok && activeCompiledBundle.meshesByPartId.size > 0
      ? hasPartOverrides
        ? new Map(
            Array.from(activeCompiledBundle.meshesByPartId.entries()).filter(
              ([partId]) => partOverrides[partId]?.size === undefined,
            ),
          )
        : activeCompiledBundle.meshesByPartId
      : null;

  const spec: Build3DSpec | null =
    baseSpec && hasPartOverrides
      ? {
          ...baseSpec,
          parts: baseSpec.parts.map((part) => {
            const override = partOverrides[part.id];
            if (!override) return part;
            return {
              ...part,
              size: override.size ?? part.size,
              position: override.position ?? part.position,
              rotation: override.rotation ?? part.rotation,
              color: override.color ?? part.color,
              material: override.material ?? part.material,
              fabrication: override.fabrication ?? part.fabrication,
            };
          }),
        }
      : baseSpec;

  const updateStoredOverrides = (
    updater: (
      prev: Readonly<Record<string, PartOverride>>,
    ) => Readonly<Record<string, PartOverride>>,
  ) => {
    const current = overridesByKey[storageKey] ?? readStoredOverrides(storageKey);
    const next = updater(current);
    setUndoStack((stack) => [...stack.slice(-24), current]);
    setRedoStack([]);
    writeStoredOverrides(storageKey, next);
    setOverridesByKey((prevMap) => ({ ...prevMap, [storageKey]: next }));
  };

  const undoPartEdit = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1]!;
    setUndoStack((stack) => stack.slice(0, -1));
    setRedoStack((stack) => [...stack.slice(-24), partOverrides]);
    writeStoredOverrides(storageKey, previous);
    setOverridesByKey((prevMap) => ({ ...prevMap, [storageKey]: previous }));
  };

  const redoPartEdit = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((stack) => stack.slice(0, -1));
    setUndoStack((stack) => [...stack.slice(-24), partOverrides]);
    writeStoredOverrides(storageKey, next);
    setOverridesByKey((prevMap) => ({ ...prevMap, [storageKey]: next }));
  };

  const handleTransformPart = (
    partId: string,
    next: {
      readonly position: readonly [number, number, number];
      readonly rotation: readonly [number, number, number];
    },
  ) => {
    updateStoredOverrides((prev) => ({
      ...prev,
      [partId]: {
        ...prev[partId],
        position: next.position,
        rotation: next.rotation,
      },
    }));
  };

  const selectTab = (tab: Build3DTab) => {
    setActiveTab(tab);
    setCameraPresetRequest(null);
    setPartsDrawerOpen(false);
    setCustomizeDrawerOpen(false);
    setCodeDrawerOpen(false);
    setDfmDrawerOpen(false);
    setPathTrace(false);
    setPathTraceSamples(0);
    if (tab !== "try") {
      setPlayingMotion(false);
      setSpinningPartIds(new Set());
    }
    if (tab !== "build") {
      setPlayPlatePrint(false);
    }
  };

  const togglePathTrace = () => {
    setPathTrace((prev) => {
      const next = !prev;
      if (next) {
        setWireframe(false);
        setXray(false);
        setComparePrevious(false);
        setGizmoMode("none");
        setToolMode("select");
        setAnalysisMode("none");
        setPathTraceSamples(0);
      } else {
        setPathTraceSamples(0);
      }
      return next;
    });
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

  const updatePartVec3 = (
    partId: string,
    field: "size" | "position" | "rotation",
    axisIndex: 0 | 1 | 2,
    value: number,
  ) => {
    if (!spec || !Number.isFinite(value)) return;
    const part = spec.parts.find((item) => item.id === partId);
    if (!part) return;
    const current =
      field === "size"
        ? part.size
        : field === "position"
          ? part.position
          : (part.rotation ?? [0, 0, 0]);
    const clamped =
      field === "size"
        ? Math.max(0.5, Math.min(500, value))
        : field === "rotation"
          ? Math.max(-360, Math.min(360, value))
          : Math.max(-500, Math.min(500, value));
    const nextVec: [number, number, number] = [current[0], current[1], current[2]];
    nextVec[axisIndex] = clamped;
    updateStoredOverrides((prev) => ({
      ...prev,
      [partId]: { ...prev[partId], [field]: nextVec },
    }));
  };

  const updatePartField = <K extends "color" | "material" | "fabrication">(
    partId: string,
    field: K,
    value: NonNullable<PartOverride[K]>,
  ) => {
    updateStoredOverrides((prev) => ({
      ...prev,
      [partId]: { ...prev[partId], [field]: value },
    }));
  };

  const setMotionValue = (partId: string, value: number) => {
    if (soundEnabled) {
      const now = performance.now();
      if (now - lastDetentSoundMsRef.current > 55) {
        lastDetentSoundMsRef.current = now;
        playMechanicalSound("detent");
      }
    }
    setMotionValues((prev) => {
      const next: Record<string, number> = { ...prev, [partId]: value };
      const sourcePart = spec?.parts.find((item) => item.id === partId);
      if (sourcePart?.motion?.triggers) {
        for (const trigger of sourcePart.motion.triggers) {
          if (trigger.mode === "follow") {
            next[trigger.targetPartId] = value * (trigger.ratio ?? 1);
          }
        }
      }
      return next;
    });
  };

  const triggerPartMotion = (partId: string) => {
    if (!spec) return;
    const part = spec.parts.find((item) => item.id === partId);
    if (!part?.motion) return;

    if (part.motion.type === "slide") {
      if (soundEnabled) playMechanicalSound("click");
      const springBack = part.motion.springBack !== false;
      const nextVal = springBack ? 1 : (motionValues[partId] ?? 0) > 0.5 ? 0 : 1;
      setMotionValue(partId, nextVal);
      if (springBack) {
        setTimeout(() => setMotionValue(partId, 0), 300);
      }
    } else if (part.motion.type === "hinge") {
      if (soundEnabled) playMechanicalSound("latch");
      setMotionValue(partId, (motionValues[partId] ?? 0) > 0.5 ? 0 : 1);
    } else if (part.motion.type === "spin") {
      if (soundEnabled) playMechanicalSound("detent");
      setSpinningPartIds((prev) => {
        const next = new Set(prev);
        if (next.has(partId)) next.delete(partId);
        else next.add(partId);
        return next;
      });
    }

    // Apply coupled motion triggers (e.g., Play spins reels, Power toggles OLED/LED, Stop halts reels).
    if (part.motion.triggers && part.motion.triggers.length > 0) {
      for (const trigger of part.motion.triggers) {
        if (trigger.mode === "power") {
          setPoweredOffPartIds((prev) => {
            const next = new Set(prev);
            if (next.has(trigger.targetPartId)) next.delete(trigger.targetPartId);
            else next.add(trigger.targetPartId);
            return next;
          });
        } else if (trigger.mode === "spin") {
          setSpinningPartIds((prev) => {
            const next = new Set(prev);
            next.add(trigger.targetPartId);
            return next;
          });
        } else if (trigger.mode === "stop") {
          setPlayingMotion(false);
          setSpinningPartIds((prev) => {
            const next = new Set(prev);
            next.delete(trigger.targetPartId);
            return next;
          });
        } else if (trigger.mode === "release") {
          setMotionValue(trigger.targetPartId, 0);
        } else if (trigger.mode === "toggle") {
          setMotionValues((prev) => ({
            ...prev,
            [trigger.targetPartId]: (prev[trigger.targetPartId] ?? 0) > 0.5 ? 0 : 1,
          }));
        }
      }
    }
  };

  const captureStudioRender = async () => {
    if (!spec || !viewportHandleRef.current) return;
    const blob = await viewportHandleRef.current.capturePngBlob({ studioClean: true });
    if (!blob) return;
    const slug =
      spec.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "t3-3d";
    downloadBlob(blob, `${slug}-studio.png`);
  };

  const submitChangePin = async () => {
    if (!changePin || !props.onRequestPartChange || !baseSpec) return;
    const coords = `${changePin.pointMm[0]}, ${changePin.pointMm[1]}, ${changePin.pointMm[2]} mm`;
    const trimmed = changeNote.trim();
    const overridesNote = hasPartOverrides
      ? formatOverridesPromptNote(baseSpec, partOverrides)
      : "";
    const basePrompt = trimmed
      ? gt`Change "${{ name: changePin.partName }}" (${{ id: changePin.partId }}) at [${{ coords }}]: ${{ note: trimmed }}`
      : gt`Change "${{ name: changePin.partName }}" (${{ id: changePin.partId }}) at [${{ coords }}]: `;
    const prompt = `${basePrompt}${overridesNote}`;

    let snapshot: { readonly blob: Blob; readonly filename: string } | null = null;
    if (attachPinScreenshot && viewportHandleRef.current) {
      const blob = await viewportHandleRef.current.capturePngBlob();
      if (blob) {
        snapshot = { blob, filename: `${changePin.partId}-pin.png` };
      }
    }
    props.onRequestPartChange(prompt, snapshot);
    setChangeNote("");
    setChangePin(null);
  };

  const syncOverridesToChat = () => {
    if (!baseSpec || !props.onRequestPartChange || !hasPartOverrides) return;
    const note = formatOverridesPromptNote(baseSpec, partOverrides);
    if (!note) return;
    props.onRequestPartChange(`Update the 3D build spec with my manual adjustments:${note}`, null);
  };

  const runExport = async (
    format:
      | "stl"
      | "plate-stl"
      | "plate-3mf"
      | "gcode"
      | "stl-zip"
      | "3mf"
      | "step"
      | "blueprint"
      | "glb"
      | "dxf"
      | "py",
    partId?: string,
  ) => {
    if (!spec) return;
    const printer = PRINTER_PROFILES.find((item) => item.id === printerId) ?? PRINTER_PROFILES[1]!;
    const plateResult = layoutPrintPlates(spec, printer.bedMm, {
      groupByColor: groupPlateByColor,
      compiledMeshes: effectiveCompiledMeshes,
      autoOrient: autoOrientPlate,
    });
    const currentPlate =
      plateResult.plates[Math.min(activePlateIndex, plateResult.plates.length - 1)];

    setExportStatus(gt`Exporting ${{ format: format.toUpperCase() }}...`);
    if (format === "step") {
      setExportStatus(gt`Building Analytic NURBS STEP (OpenCASCADE)...`);
      const result = await exportBuild3DToAnalyticSTEPAsync(spec, {
        cadScript: activeCadScript ?? undefined,
        paramOverrides: cadParamOverrides,
        compiledMeshes: effectiveCompiledMeshes,
      });
      downloadBlob(result.blob, result.filename);
      setExportStatus(
        result.analytic
          ? gt`Saved ${{ filename: result.filename }} (Analytic NURBS B-Rep)`
          : gt`Saved ${{ filename: result.filename }}`,
      );
      return;
    }
    if (format === "gcode" && currentPlate && effectiveCompiledMeshes) {
      setExportStatus(gt`Slicing Manifold toolpaths to G-Code...`);
      const result = await exportBuild3DToGcodeAsync(
        currentPlate.spec,
        effectiveCompiledMeshes,
        printer.bedMm,
      );
      downloadBlob(result.blob, result.filename);
      setExportStatus(
        gt`Saved ${{ filename: result.filename }} (${{ layers: result.meta.layerCount }} layers · ${{ meters: result.meta.filamentMeters }}m · ~${{ mins: result.meta.estimatedMinutes }}m)`,
      );
      return;
    }
    if (format === "blueprint" && effectiveCompiledMeshes) {
      const result = exportBuild3DBlueprintSVG(
        spec,
        effectiveCompiledMeshes,
        activeCompiledBundle?.massProperties ?? null,
      );
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "stl" && partId) {
      const result = exportSinglePartToSTL(spec, partId, effectiveCompiledMeshes);
      if (result) {
        downloadBlob(result.blob, result.filename);
        setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      }
      return;
    }
    if (format === "plate-stl" && currentPlate) {
      const result = exportBuild3DToSTL(currentPlate.spec, {
        filenameSuffix: `plate-${currentPlate.index + 1}`,
        compiledMeshes: effectiveCompiledMeshes,
      });
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "plate-3mf" && currentPlate) {
      const result = await exportBuild3DTo3MF(currentPlate.spec, {
        filenameSuffix: `plate-${currentPlate.index + 1}`,
        compiledMeshes: effectiveCompiledMeshes,
      });
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "stl-zip") {
      const result = await exportPrintablePartsZip(spec, printer.bedMm, effectiveCompiledMeshes);
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    if (format === "stl") {
      const result = exportBuild3DToSTL(spec, { compiledMeshes: effectiveCompiledMeshes });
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
      const result = await exportBuild3DTo3MF(spec, { compiledMeshes: effectiveCompiledMeshes });
      downloadBlob(result.blob, result.filename);
      setExportStatus(gt`Saved ${{ filename: result.filename }}`);
      return;
    }
    const result = await exportBuild3DToGLB(spec, effectiveCompiledMeshes);
    downloadBlob(result.blob, result.filename);
    setExportStatus(gt`Saved ${{ filename: result.filename }}`);
  };

  if (!spec) {
    if (activeCadScript) {
      const compileErr =
        activeCompiledBundle && !activeCompiledBundle.ok ? activeCompiledBundle.error : null;
      return (
        <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-6 text-center text-foreground">
          <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
            <BoxIcon className="size-6" />
          </div>
          <h2 className="text-sm font-semibold text-foreground">
            {compileErr
              ? gt`Manifold CAD Compile Error`
              : activeRevision?.isStreaming
                ? gt`Streaming Parametric CAD...`
                : gt`Compiling Watertight Manifold CAD...`}
          </h2>
          {compileErr ? (
            <p className="max-w-md rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
              {compileErr}
            </p>
          ) : (
            <p className="max-w-sm text-xs text-muted-foreground">
              {gt`Evaluating solid booleans, bevels, and watertight triangle meshes in C++ Manifold WASM.`}
            </p>
          )}
        </div>
      );
    }

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-background p-6 text-center text-foreground">
        <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
          <BoxIcon className="size-6" />
        </div>
        <div className="max-w-sm space-y-1.5">
          <h2 className="text-sm font-semibold text-foreground">{gt`3D Build Workspace`}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Describe any physical object in chat with 3D Build toggled on. Compiled in a real C++ Manifold-3D CAD kernel with Studio PBR, exact solid cross-sections, overhang supports, and watertight 3MF/STL export.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" variant="default" onClick={() => setSampleKind("cad-radio")}>
            <BoxIcon className="size-3.5" />
            {gt`Load CAD sample: Field-01 Pocket Radio`}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSampleKind("brep-dac")}>
            <BoxIcon className="size-3.5" />
            {gt`Load B-Rep sample: Studio-01 CNC Audio DAC`}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setSampleKind("cassette")}>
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

  const metrics = computeSpecMetrics(spec, effectiveCompiledMeshes);
  const validation =
    !hasPartOverrides && activeCompiledBundle?.validation
      ? activeCompiledBundle.validation.report
      : validateBuild3DSpec(spec);
  const exactOverlaps =
    !hasPartOverrides && activeCompiledBundle?.validation
      ? activeCompiledBundle.validation.overlaps
      : null;
  const massProperties = activeCompiledBundle?.massProperties ?? null;
  const clearanceReport = activeCompiledBundle?.clearanceReport ?? null;
  const blueprintSvg =
    activeTab === "build" && buildViewMode === "drawing" && effectiveCompiledMeshes
      ? generateBuild3DBlueprintSvg(spec, effectiveCompiledMeshes, massProperties)
      : null;
  const blueprintDataUrl = blueprintSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(blueprintSvg)}`
    : null;
  const revisionDiff =
    comparePrevious && previousRevision ? diffBuild3DSpecs(previousRevision.spec, spec) : null;
  const selectedPart = selectedPartId
    ? (spec.parts.find((part) => part.id === selectedPartId) ?? null)
    : null;
  const movingParts = spec.parts.filter((part) => part.motion !== undefined);
  const printer = PRINTER_PROFILES.find((item) => item.id === printerId) ?? PRINTER_PROFILES[1]!;
  const multiPlate = layoutPrintPlates(spec, printer.bedMm, {
    groupByColor: groupPlateByColor,
    compiledMeshes: effectiveCompiledMeshes,
    autoOrient: autoOrientPlate,
  });
  const clampedPlateIndex = Math.min(activePlateIndex, Math.max(0, multiPlate.plates.length - 1));
  const activePlate = multiPlate.plates[clampedPlateIndex] ?? null;
  const activePlateMaxHeight = activePlate
    ? Math.max(
        4,
        ...activePlate.spec.parts.map((p) => {
          const rot = p.rotation ?? [0, 0, 0];
          const [w, h, d] = p.size;
          const approxH = Math.abs(rot[0]) === 90 ? d : Math.abs(rot[2]) === 90 ? w : h;
          return p.position[1] + approxH / 2;
        }),
      )
    : 30;
  const clampedLayerHeight = Math.min(activePlateMaxHeight, Math.max(0.2, plateLayerHeightMm));
  const fitsPrinterBed = multiPlate.plates.every((p) => p.fitsBed);
  const paramDefs = activeCompiledBundle?.paramDefs ?? [];
  const hasParamOverrides = Object.keys(cadParamOverrides).length > 0;

  // Interactive assembly step playback state
  const buildSteps = spec.build?.steps ?? [];
  const clampedStepIndex = Math.min(assemblyStepIndex, Math.max(0, buildSteps.length - 1));
  const currentAssemblyStep = buildSteps[clampedStepIndex] ?? null;
  const assemblyCompletedPartIds = new Set<string>();
  const assemblyActivePartIds = new Set<string>();
  if (buildViewMode === "assembly" && buildSteps.length > 0) {
    for (let i = 0; i < clampedStepIndex; i += 1) {
      for (const pid of buildSteps[i]?.partIds ?? []) assemblyCompletedPartIds.add(pid);
    }
    for (const pid of currentAssemblyStep?.partIds ?? []) assemblyActivePartIds.add(pid);
  }

  const dfmErrorCount = validation.diagnostics.filter((d) => d.severity === "error").length;
  const dfmWarningCount = validation.diagnostics.filter((d) => d.severity === "warning").length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      {/* Top workspace header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
        <div className="flex items-center gap-1 whitespace-nowrap">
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
          {activeRevision?.isStreaming ? (
            <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-2xs font-medium text-primary">
              {gt`Streaming`}
            </span>
          ) : null}
          {previousRevision && activeTab === "editor" ? (
            <button
              type="button"
              onClick={() => setComparePrevious((prev) => !prev)}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-medium transition-colors",
                comparePrevious
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-muted text-muted-foreground hover:text-foreground",
              )}
              aria-label={gt`Overlay previous version ghost wireframe`}
            >
              <GitCompareIcon className="size-3" />
              {gt`Diff`}
            </button>
          ) : null}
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
                      setComparePrevious(false);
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
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 [&>*]:shrink-0">
          {/* Interactive Build Viewport: Parts Trays / Print Plate / Assembly Steps */}
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex items-center gap-1 text-xs">
                <button
                  type="button"
                  aria-pressed={buildViewMode === "trays"}
                  onClick={() => setBuildViewMode("trays")}
                  className="rounded-md px-2 py-1 aria-pressed:bg-accent aria-pressed:font-medium"
                >
                  {gt`Parts`}
                </button>
                <button
                  type="button"
                  aria-pressed={buildViewMode === "plate"}
                  onClick={() => setBuildViewMode("plate")}
                  className="rounded-md px-2 py-1 aria-pressed:bg-accent aria-pressed:font-medium"
                >
                  {gt`3D Print Plate Layout`}
                </button>
                {buildSteps.length > 0 ? (
                  <button
                    type="button"
                    aria-pressed={buildViewMode === "assembly"}
                    onClick={() => setBuildViewMode("assembly")}
                    className="rounded-md px-2 py-1 aria-pressed:bg-accent aria-pressed:font-medium"
                  >
                    {gt`Assembly Steps`}
                  </button>
                ) : null}
                {effectiveCompiledMeshes ? (
                  <button
                    type="button"
                    aria-pressed={buildViewMode === "drawing"}
                    onClick={() => setBuildViewMode("drawing")}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 aria-pressed:bg-accent aria-pressed:font-medium"
                  >
                    <FileTextIcon className="size-3" />
                    {gt`Technical Drawing`}
                  </button>
                ) : null}
              </div>

              {buildViewMode === "drawing" ? (
                <Button size="sm" variant="outline" onClick={() => void runExport("blueprint")}>
                  <DownloadIcon className="size-3.5" />
                  {gt`Download Blueprint (SVG)`}
                </Button>
              ) : null}

              {buildViewMode === "plate" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPlateLayerEnabled((prev) => {
                        if (prev) setPlayPlatePrint(false);
                        return !prev;
                      });
                      setPlateOverhangOverlay(false);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition-colors",
                      plateLayerEnabled
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <LayersIcon className="size-3" />
                    {gt`Layers`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlateOverhangOverlay((prev) => !prev);
                      setPlateLayerEnabled(false);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition-colors",
                      plateOverhangOverlay
                        ? "border-warning bg-warning text-warning-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <FlameIcon className="size-3" />
                    {gt`Overhangs`}
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={autoOrientPlate}
                      onChange={(event) => {
                        setAutoOrientPlate(event.target.checked);
                        setActivePlateIndex(0);
                      }}
                      className="accent-primary"
                    />
                    {gt`Auto-orient`}
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={groupPlateByColor}
                      onChange={(event) => {
                        setGroupPlateByColor(event.target.checked);
                        setActivePlateIndex(0);
                      }}
                      className="accent-primary"
                    />
                    {gt`Group by color`}
                  </label>
                  <select
                    value={printerId}
                    onChange={(event) => {
                      setPrinterId(event.target.value);
                      setActivePlateIndex(0);
                    }}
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
              ) : null}

              {buildViewMode === "assembly" && currentAssemblyStep ? (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    disabled={clampedStepIndex <= 0}
                    onClick={() => setAssemblyStepIndex((prev) => Math.max(0, prev - 1))}
                    aria-label={gt`Previous step`}
                    className="rounded border border-border p-1 text-muted-foreground hover:bg-accent disabled:opacity-40"
                  >
                    <ChevronLeftIcon className="size-3.5" />
                  </button>
                  <span className="font-mono text-2xs text-foreground">
                    {`${clampedStepIndex + 1} / ${buildSteps.length}`}
                  </span>
                  <button
                    type="button"
                    disabled={clampedStepIndex >= buildSteps.length - 1}
                    onClick={() =>
                      setAssemblyStepIndex((prev) => Math.min(buildSteps.length - 1, prev + 1))
                    }
                    aria-label={gt`Next step`}
                    className="rounded border border-border p-1 text-muted-foreground hover:bg-accent disabled:opacity-40"
                  >
                    <ChevronRightIcon className="size-3.5" />
                  </button>
                </div>
              ) : null}
            </div>

            {buildViewMode === "plate" && multiPlate.plates.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-1.5 text-2xs">
                {multiPlate.plates.map((plate, idx) => (
                  <button
                    key={plate.index}
                    type="button"
                    onClick={() => setActivePlateIndex(idx)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-medium transition-colors",
                      idx === clampedPlateIndex
                        ? "border-primary bg-primary/15 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {plate.color ? (
                      <span
                        className="inline-block size-2 rounded-full border border-border"
                        style={{ backgroundColor: plate.color }}
                      />
                    ) : null}
                    <span>{gt`Plate ${{ number: idx + 1 }} (${{ count: plate.partCount }})`}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {buildViewMode === "plate" && plateLayerEnabled ? (
              <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/40 px-3 py-1.5 text-2xs">
                <button
                  type="button"
                  onClick={() => setPlayPlatePrint((prev) => !prev)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition-colors",
                    playPlatePrint
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-accent",
                  )}
                >
                  {playPlatePrint ? (
                    <PauseIcon className="size-3" />
                  ) : (
                    <PlayIcon className="size-3" />
                  )}
                  {playPlatePrint ? gt`Pause Print` : gt`Play Print`}
                </button>
                <span className="font-mono font-semibold text-primary">
                  {gt`Layer ${{ layer: Math.max(1, Math.round(clampedLayerHeight / 0.2)) }} / ${{ total: Math.max(1, Math.round(activePlateMaxHeight / 0.2)) }} · Z = ${{ z: clampedLayerHeight.toFixed(1) }} mm`}
                </span>
                <input
                  type="range"
                  min={0.2}
                  max={Number(activePlateMaxHeight.toFixed(1))}
                  step={0.2}
                  value={clampedLayerHeight}
                  onChange={(event) => setPlateLayerHeightMm(Number(event.target.value))}
                  aria-label={gt`Print plate Z layer height`}
                  className="min-w-36 flex-1 accent-primary"
                />
              </div>
            ) : null}

            {buildViewMode === "drawing" && blueprintDataUrl ? (
              <div className="scrollbar-gutter-both max-h-[68vh] w-full overflow-auto bg-muted/60 p-3">
                <img
                  src={blueprintDataUrl}
                  alt={gt`2D Technical CAD Blueprint for ${{ title: spec.title }}`}
                  className="mx-auto block h-auto w-full max-w-5xl rounded border border-border bg-card shadow-sm"
                />
              </div>
            ) : (
              <div className="h-[60vh] min-h-80 w-full">
                <Build3DViewport
                  spec={buildViewMode === "plate" && activePlate ? activePlate.spec : spec}
                  compiledMeshes={effectiveCompiledMeshes}
                  exactOverlaps={exactOverlaps}
                  massProperties={massProperties}
                  clearanceReport={clearanceReport}
                  mode={buildViewMode === "drawing" ? "trays" : buildViewMode}
                  plateLayerHeightMm={
                    buildViewMode === "plate" && plateLayerEnabled ? clampedLayerHeight : null
                  }
                  playPlatePrint={buildViewMode === "plate" && plateLayerEnabled && playPlatePrint}
                  trayFallback={gt`Parts`}
                  toolMode="select"
                  selectedPartId={selectedPartId}
                  highlightedPartIds={highlightedPartIds}
                  hiddenPartIds={hiddenPartIds}
                  assemblyCompletedPartIds={
                    buildViewMode === "assembly" ? assemblyCompletedPartIds : undefined
                  }
                  assemblyActivePartIds={
                    buildViewMode === "assembly" ? assemblyActivePartIds : undefined
                  }
                  wireframe={false}
                  xray={false}
                  explodeAmount={0}
                  sectionAxis="z"
                  sectionPosition={1}
                  analysisMode={
                    buildViewMode === "plate" && plateOverhangOverlay ? "overhang" : "none"
                  }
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
                  onOverhangSummary={(next) =>
                    setPlateOverhangSummary((prev) =>
                      prev?.overhangPercent === next?.overhangPercent &&
                      prev?.steepOverhangPercent === next?.steepOverhangPercent
                        ? prev
                        : next,
                    )
                  }
                />
              </div>
            )}

            {buildViewMode === "assembly" && currentAssemblyStep ? (
              <div className="border-t border-border bg-muted/30 px-3 py-2 text-xs">
                <div className="font-semibold text-foreground">
                  {`${clampedStepIndex + 1}. ${currentAssemblyStep.title}`}
                </div>
                {currentAssemblyStep.detail ? (
                  <p className="mt-0.5 text-muted-foreground">{currentAssemblyStep.detail}</p>
                ) : null}
              </div>
            ) : null}

            {buildViewMode === "plate" ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  {fitsPrinterBed ? (
                    <>
                      <CheckCircle2Icon className="size-4 shrink-0 text-success" />
                      <span className="text-success">
                        {gt`Printable parts fit on ${{ printer: printer.name }} (${plural({ count: multiPlate.plates.length }, { one: part`${{ count: multiPlate.plates.length }} plate`, other: part`${{ count: multiPlate.plates.length }} plates` })}).`}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertTriangleIcon className="size-4 shrink-0 text-warning" />
                      <span className="text-warning">
                        {gt`One or more parts exceed ${{ printer: printer.name }} bed (${{ bed: printer.bedMm.join("×") }}mm).`}
                      </span>
                    </>
                  )}
                </div>
                {buildViewMode === "plate" && plateOverhangOverlay && plateOverhangSummary ? (
                  <span
                    className={cn(
                      "font-mono text-2xs",
                      plateOverhangSummary.needsSupports ? "text-warning" : "text-success",
                    )}
                  >
                    {plateOverhangSummary.needsSupports
                      ? gt`Plate >45°: ${{ warn: plateOverhangSummary.overhangPercent }}% · >60°: ${{ steep: plateOverhangSummary.steepOverhangPercent }}% · Supports needed`
                      : gt`Plate >45°: ${{ warn: plateOverhangSummary.overhangPercent }}% · Clean flat print`}
                  </span>
                ) : multiPlate.excludedNonPrintableCount > 0 ? (
                  <span className="text-2xs text-muted-foreground">
                    {gt`Excluded ${{ count: multiPlate.excludedNonPrintableCount }} non-printed hardware/decal/sheet parts`}
                  </span>
                ) : null}
              </div>
            ) : null}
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
                {gt`${{ count: spec.parts.length }} total · ${{ printed: validation.summary?.printableCount ?? 0 }} printed`}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Est. Filament`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {gt`~${{ grams: metrics.estimatedFilamentGrams }} g PLA`}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-2.5">
              <div className="text-2xs text-muted-foreground">{gt`Est. Total Mass`}</div>
              <div className="mt-0.5 text-xs font-semibold text-foreground">
                {massProperties
                  ? gt`${{ grams: massProperties.totalMassGrams }} g · ${massProperties.stable ? gt`Stable` : gt`Tip risk`}`
                  : `${Math.floor(metrics.estimatedPrintMinutes / 60)}h ${metrics.estimatedPrintMinutes % 60}m`}
              </div>
            </div>
          </div>

          {/* Export buttons (Z-up slicer-ready print plate + assembled + CAD) */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">
                {gt`Export Fabrication Files (Z-up Slicer Ready)`}
              </span>
              {exportStatus ? <span className="text-2xs text-success">{exportStatus}</span> : null}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button size="sm" variant="default" onClick={() => void runExport("plate-3mf")}>
                <DownloadIcon className="size-3.5" />
                {gt`3MF (Print Plate)`}
              </Button>
              {effectiveCompiledMeshes ? (
                <Button size="sm" variant="secondary" onClick={() => void runExport("gcode")}>
                  <DownloadIcon className="size-3.5" />
                  {gt`G-Code (.gcode)`}
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" onClick={() => void runExport("plate-stl")}>
                <DownloadIcon className="size-3.5" />
                {gt`STL (Print Plate)`}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void runExport("stl-zip")}>
                <DownloadIcon className="size-3.5" />
                {gt`All Printed STLs (.zip)`}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void runExport("step")}>
                <DownloadIcon className="size-3.5" />
                {gt`STEP (Analytic B-Rep)`}
              </Button>
              {effectiveCompiledMeshes ? (
                <Button size="sm" variant="outline" onClick={() => void runExport("blueprint")}>
                  <FileTextIcon className="size-3.5" />
                  {gt`Blueprint (SVG)`}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => void runExport("3mf")}>
                <DownloadIcon className="size-3.5" />
                {gt`3MF (Assembled)`}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void runExport("stl")}>
                <DownloadIcon className="size-3.5" />
                {gt`STL (Assembled)`}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void runExport("glb")}>
                <DownloadIcon className="size-3.5" />
                {gt`GLB (3D Scene)`}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void runExport("dxf")}>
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
          {buildSteps.length > 0 ? (
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-xs font-semibold text-foreground">{gt`Build Steps`}</div>
              <ol className="mt-2 space-y-2">
                {buildSteps.map((step, index) => (
                  <li
                    key={step.title}
                    className="rounded-md border border-border bg-background p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {`${index + 1}. ${step.title}`}
                      </span>
                      {step.partIds && step.partIds.length > 0 ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setAssemblyStepIndex(index);
                              setBuildViewMode("assembly");
                            }}
                            className="rounded bg-primary/15 px-2 py-0.5 text-2xs font-medium text-primary hover:bg-primary/25"
                          >
                            {gt`Preview Step`}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setHighlightedPartIds(new Set(step.partIds));
                              selectTab("editor");
                            }}
                            className="rounded bg-accent px-2 py-0.5 text-2xs text-accent-foreground hover:bg-accent/80"
                          >
                            {gt`Highlight in Editor`}
                          </button>
                        </div>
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

          {/* Parts and Cut List with fabrication tags and per-part STL download */}
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="text-xs font-semibold text-foreground">{gt`Parts & Cut List`}</div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border text-2xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-2 font-medium">{gt`Part`}</th>
                    <th className="py-1.5 pr-2 font-medium">{gt`Process`}</th>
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
                      <td className="py-1.5 pr-2">
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                          {part.fabrication}
                        </span>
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
            compiledMeshes={effectiveCompiledMeshes}
            exactOverlaps={exactOverlaps}
            massProperties={massProperties}
            clearanceReport={clearanceReport}
            compareSpec={comparePrevious && previousRevision ? previousRevision.spec : null}
            mode={activeTab === "try" ? "try" : "editor"}
            studioPreset={studioPreset}
            pathTrace={pathTrace}
            onPathTraceSamples={(n, max) => {
              setPathTraceSamples((prev) => (prev === n ? prev : n));
              setPathTraceMaxSamples((prev) => (prev === max ? prev : max));
            }}
            turntable={turntable}
            showCenterOfMass={showCenterOfMass}
            poweredOffPartIds={poweredOffPartIds}
            tryScene={tryScene}
            toolMode={toolMode}
            gizmoMode={activeTab === "editor" ? gizmoMode : "none"}
            selectedPartId={selectedPartId}
            highlightedPartIds={highlightedPartIds}
            hiddenPartIds={hiddenPartIds}
            wireframe={activeTab === "editor" && wireframe}
            xray={activeTab === "editor" && xray}
            explodeAmount={activeTab === "editor" ? explodeAmount : 0}
            sectionAxis={sectionAxis}
            sectionPosition={sectionPosition}
            showCollisions={activeTab === "editor" && dfmDrawerOpen}
            analysisMode={activeTab === "try" ? analysisMode : "none"}
            stressOverlay={activeTab === "try" && analysisMode === "stress"}
            stressPartId={stressPartId}
            stressLoadNewtons={stressLoadNewtons}
            stressDirection={stressDirection}
            motionValues={motionValues}
            spinningPartIds={spinningPartIds}
            playingMotion={activeTab === "try" && playingMotion}
            showAllCallouts={showAllCallouts}
            measurement={activeTab === "editor" ? measurement : null}
            changePin={activeTab === "editor" ? changePin : null}
            cameraPresetRequest={cameraPresetRequest}
            viewportHandleRef={viewportHandleRef}
            onSelectPart={(id) => {
              setSelectedPartId(id);
              if (highlightedPartIds.size > 0) setHighlightedPartIds(new Set());
            }}
            onTransformPart={handleTransformPart}
            onSetMotionValue={setMotionValue}
            onTriggerPartMotion={triggerPartMotion}
            onMeasurementChange={setMeasurement}
            onChangePin={setChangePin}
            onStressSummary={(next) =>
              setStressSummary((prev) =>
                prev?.maxStressMpa === next?.maxStressMpa &&
                prev?.maxDeflectionMm === next?.maxDeflectionMm &&
                prev?.safetyFactor === next?.safetyFactor
                  ? prev
                  : next,
              )
            }
            onOverhangSummary={(next) =>
              setOverhangSummary((prev) =>
                prev?.overhangPercent === next?.overhangPercent &&
                prev?.steepOverhangPercent === next?.steepOverhangPercent &&
                prev?.bedContactAreaMm2 === next?.bedContactAreaMm2
                  ? prev
                  : next,
              )
            }
            onThicknessSummary={(next) =>
              setThicknessSummary((prev) =>
                prev?.minThicknessMm === next?.minThicknessMm &&
                prev?.medianThicknessMm === next?.medianThicknessMm &&
                prev?.thinAreaPercent === next?.thinAreaPercent
                  ? prev
                  : next,
              )
            }
          />

          {/* Top-left DFM status pill & Diff badge in Editor */}
          {activeTab === "editor" ? (
            <div className="pointer-events-auto absolute top-3 left-3 z-10 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setDfmDrawerOpen((prev) => !prev)}
                className={cn(
                  "inline-flex w-fit items-center gap-1.5 rounded-lg border px-2.5 py-1 text-2xs font-medium shadow backdrop-blur transition-colors",
                  dfmErrorCount > 0
                    ? "border-destructive/50 bg-card/90 text-destructive"
                    : dfmWarningCount > 0
                      ? "border-warning/50 bg-card/90 text-warning"
                      : "border-border bg-card/90 text-success",
                )}
              >
                {dfmErrorCount > 0 || dfmWarningCount > 0 ? (
                  <AlertTriangleIcon className="size-3.5" />
                ) : (
                  <CheckCircle2Icon className="size-3.5" />
                )}
                {dfmErrorCount > 0
                  ? gt`DFM: ${{ count: dfmErrorCount }} errors`
                  : dfmWarningCount > 0
                    ? gt`DFM: ${{ count: dfmWarningCount }} checks`
                    : gt`DFM: OK`}
              </button>

              {showCenterOfMass && massProperties ? (
                <div className="rounded-lg border border-warning/40 bg-card/95 px-2.5 py-1.5 font-mono text-2xs text-foreground shadow backdrop-blur">
                  <span className="font-semibold text-warning">{gt`Mass:`}</span>{" "}
                  {gt`${{ grams: massProperties.totalMassGrams }} g · CoG (${{ x: massProperties.centerOfMass[0] }}, ${{ y: massProperties.centerOfMass[1] }}, ${{ z: massProperties.centerOfMass[2] }}) · ${massProperties.stable ? gt`Stable (+${{ m: massProperties.stabilityMarginMm }}mm)` : gt`Tip risk`}`}
                </div>
              ) : null}

              {dfmDrawerOpen ? (
                <div className="max-h-64 w-72 overflow-y-auto rounded-lg border border-border bg-card/95 p-2.5 text-2xs shadow-xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border pb-1.5 font-semibold text-foreground">
                    <span>{gt`Geometry & Printability Checks`}</span>
                    <button
                      type="button"
                      onClick={() => setDfmDrawerOpen(false)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                  {validation.diagnostics.length === 0 ? (
                    <p className="mt-2 text-muted-foreground">
                      {gt`No geometry errors, floating parts, missed cutouts, thin walls, or collisions detected.`}
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {validation.diagnostics.map((diag) => (
                        <li
                          key={`${diag.code}:${diag.partIds.join(",")}:${diag.message}`}
                          className="rounded border border-border bg-background p-2"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={cn(
                                "font-mono text-3xs uppercase",
                                diag.severity === "error" ? "text-destructive" : "text-warning",
                              )}
                            >
                              {diag.code}
                            </span>
                            {diag.partIds.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedPartId(diag.partIds[0] ?? null);
                                  setHighlightedPartIds(new Set(diag.partIds));
                                }}
                                className="text-3xs text-primary hover:underline"
                              >
                                {gt`Focus`}
                              </button>
                            ) : null}
                          </div>
                          <p className="mt-0.5 leading-snug text-foreground">{diag.message}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}

              {revisionDiff ? (
                <div className="max-h-56 w-72 overflow-y-auto rounded-lg border border-primary/40 bg-card/95 p-2.5 text-2xs shadow-xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border pb-1 font-semibold text-foreground">
                    <span>
                      {gt`Diff v${{ prev: previousRevision?.version ?? 1 }} → v${{ cur: activeRevision?.version ?? 2 }}`}
                    </span>
                    <span className="font-mono text-3xs text-muted-foreground">
                      {`+${revisionDiff.addedIds.length} ~${revisionDiff.modifiedIds.length} -${revisionDiff.removedIds.length}`}
                    </span>
                  </div>
                  <ul className="mt-1.5 space-y-1">
                    {revisionDiff.entries.map((entry) => (
                      <li key={`${entry.status}-${entry.id}`} className="flex items-start gap-1.5">
                        <span
                          className={cn(
                            "shrink-0 font-mono font-semibold",
                            entry.status === "added"
                              ? "text-success"
                              : entry.status === "removed"
                                ? "text-destructive"
                                : "text-primary",
                          )}
                        >
                          {entry.status === "added" ? "+" : entry.status === "removed" ? "-" : "~"}
                        </span>
                        <span className="text-foreground">
                          <strong>{entry.name}</strong>
                          {entry.changes.length > 0 ? `: ${entry.changes.join(", ")}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Top-right floating viewport controls + stacked right drawers */}
          {activeTab === "editor" ? (
            <div className="pointer-events-none absolute top-3 right-3 bottom-20 z-10 flex max-w-[calc(100%-8.5rem)] flex-col items-end gap-2">
              <div className="pointer-events-auto flex shrink-0 flex-wrap items-center justify-end gap-1 rounded-lg border border-border bg-card/90 p-1 backdrop-blur">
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
                <button
                  type="button"
                  onClick={() => triggerCameraPreset("under")}
                  className="rounded px-1.5 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {gt`Under`}
                </button>
                <div className="mx-0.5 h-3.5 w-px bg-border" />
                <button
                  type="button"
                  onClick={() => {
                    setWireframe((prev) => !prev);
                    setPathTrace(false);
                  }}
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
                  onClick={() => {
                    setXray((prev) => !prev);
                    setPathTrace(false);
                  }}
                  aria-label={gt`X-Ray`}
                  className={cn(
                    "rounded p-1 transition-colors",
                    xray
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  <LayersIcon className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCenterOfMass((prev) => !prev)}
                  aria-label={gt`Center of Gravity`}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-1.5 py-1 text-2xs font-medium transition-colors",
                    showCenterOfMass
                      ? "bg-warning text-warning-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <CrosshairIcon className="size-3" />
                  {gt`CoG`}
                </button>
                <button
                  type="button"
                  onClick={() => setTurntable((prev) => !prev)}
                  aria-label={gt`Turntable showcase`}
                  className={cn(
                    "rounded p-1 transition-colors",
                    turntable
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  <RefreshCwIcon className="size-3.5" />
                </button>
                <select
                  value={studioPreset}
                  onChange={(event) => setStudioPreset(event.target.value as Build3DStudioPreset)}
                  aria-label={gt`Studio lighting preset`}
                  className="rounded border border-border bg-background px-1.5 py-0.5 text-2xs text-foreground"
                >
                  <option value="studio">{gt`Studio`}</option>
                  <option value="daylight">{gt`Daylight`}</option>
                  <option value="editorial">{gt`Editorial`}</option>
                  <option value="clay">{gt`Clay`}</option>
                </select>
                <button
                  type="button"
                  onClick={togglePathTrace}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-1 text-2xs font-medium transition-colors",
                    pathTrace
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <ApertureIcon className="size-3" />
                  {gt`Photo Render`}
                </button>
                <button
                  type="button"
                  onClick={() => void captureStudioRender()}
                  aria-label={gt`Export Studio PNG`}
                  className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <CameraIcon className="size-3.5" />
                </button>
                {paramDefs.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomizeDrawerOpen((prev) => !prev);
                      setPartsDrawerOpen(false);
                      setCodeDrawerOpen(false);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2 py-1 text-2xs font-medium transition-colors",
                      customizeDrawerOpen
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <SlidersHorizontalIcon className="size-3" />
                    {gt`Customize`}
                  </button>
                ) : null}
                {activeCadScript ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (!codeDrawerOpen) setCodeDraft(activeCadScript);
                      setCodeDrawerOpen((prev) => !prev);
                      setPartsDrawerOpen(false);
                      setCustomizeDrawerOpen(false);
                    }}
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-2 py-1 text-2xs font-medium transition-colors",
                      codeDrawerOpen
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <Code2Icon className="size-3" />
                    {gt`Code`}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setPartsDrawerOpen((prev) => !prev);
                    setCustomizeDrawerOpen(false);
                    setCodeDrawerOpen(false);
                  }}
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

              {/* Live Parametric Customizer Sliders Drawer */}
              {customizeDrawerOpen && paramDefs.length > 0 ? (
                <div className="pointer-events-auto flex max-h-full w-72 flex-col gap-2.5 overflow-y-auto rounded-lg border border-border bg-card/95 p-3 text-xs shadow-xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border pb-1.5 font-semibold text-foreground">
                    <span>{gt`Parametric Customizer`}</span>
                    <div className="flex items-center gap-2">
                      {hasParamOverrides ? (
                        <button
                          type="button"
                          onClick={() => setCadParamOverrides({})}
                          className="text-2xs font-normal text-warning hover:underline"
                        >
                          {gt`Reset`}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setCustomizeDrawerOpen(false)}
                        aria-label={gt`Close customizer`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2.5">
                    {paramDefs.map((param) => (
                      <label key={param.key} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-2xs">
                          <span className="font-medium text-foreground">{param.label}</span>
                          <span className="font-mono text-primary">
                            {`${Number(param.value.toFixed(2))}${param.unit ? ` ${param.unit}` : ""}`}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={param.min}
                          max={param.max}
                          step={param.step}
                          value={param.value}
                          onChange={(event) =>
                            setCadParamOverrides((prev) => ({
                              ...prev,
                              [param.key]: Number(event.target.value),
                            }))
                          }
                          aria-label={param.label}
                          className="w-full accent-primary"
                        />
                      </label>
                    ))}
                  </div>
                  {hasParamOverrides && props.onRequestPartChange ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        const summary = paramDefs
                          .filter((p) => cadParamOverrides[p.key] !== undefined)
                          .map((p) => `${p.key}=${p.value}${p.unit ?? ""}`)
                          .join(", ");
                        props.onRequestPartChange?.(
                          `Update the 3D CAD parameters to: ${summary}`,
                          null,
                        );
                      }}
                    >
                      <SendIcon className="size-3" />
                      {gt`Sync parameters to chat`}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {/* Live t3-cad Script Code Editor Drawer */}
              {codeDrawerOpen && activeCadScript ? (
                <div className="pointer-events-auto flex min-h-0 w-96 max-w-full flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card/95 shadow-2xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                    <span>{gt`Live Manifold CAD (t3-cad)`}</span>
                    <div className="flex items-center gap-1.5">
                      {customCadScript !== null ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomCadScript(null);
                            setCodeDraft(baseCadScript ?? "");
                          }}
                          className="text-2xs font-normal text-warning hover:underline"
                        >
                          {gt`Revert`}
                        </button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() => setCustomCadScript(codeDraft)}
                      >
                        {gt`Run`}
                      </Button>
                      <button
                        type="button"
                        onClick={() => setCodeDrawerOpen(false)}
                        aria-label={gt`Close CAD code editor`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  {activeCompiledBundle &&
                  !activeCompiledBundle.ok &&
                  activeCompiledBundle.error ? (
                    <div className="border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 font-mono text-2xs text-destructive">
                      {activeCompiledBundle.error}
                    </div>
                  ) : null}
                  <textarea
                    value={codeDraft}
                    onChange={(event) => setCodeDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                        event.preventDefault();
                        setCustomCadScript(codeDraft);
                      }
                    }}
                    spellCheck={false}
                    aria-label={gt`Manifold CAD script source`}
                    className="min-h-0 flex-1 resize-none bg-background p-3 font-mono text-2xs leading-relaxed text-foreground outline-none"
                  />
                </div>
              ) : null}

              {/* Expanded Parts drawer with persistent Size/Pos/Rot/Color/Material/Fabrication editing */}
              {partsDrawerOpen ? (
                <div className="pointer-events-auto flex min-h-0 w-72 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card/95 shadow-xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                    <span>{gt`Parts (${{ count: spec.parts.length }})`}</span>
                    <div className="flex items-center gap-1.5">
                      {undoStack.length > 0 ? (
                        <button
                          type="button"
                          onClick={undoPartEdit}
                          aria-label={gt`Undo part edit`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Undo2Icon className="size-3.5" />
                        </button>
                      ) : null}
                      {redoStack.length > 0 ? (
                        <button
                          type="button"
                          onClick={redoPartEdit}
                          aria-label={gt`Redo part edit`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Redo2Icon className="size-3.5" />
                        </button>
                      ) : null}
                      {hasPartOverrides && props.onRequestPartChange ? (
                        <button
                          type="button"
                          onClick={syncOverridesToChat}
                          className="inline-flex items-center gap-1 text-2xs font-normal text-primary hover:underline"
                        >
                          <SendIcon className="size-3" />
                          {gt`Sync`}
                        </button>
                      ) : null}
                      {hasPartOverrides ? (
                        <button
                          type="button"
                          onClick={() => updateStoredOverrides(() => ({}))}
                          className="text-2xs font-normal text-warning hover:underline"
                        >
                          {gt`Reset`}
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
                            <span className="truncate">
                              {part.parentId ? `↳ ${part.name}` : part.name}
                            </span>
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
                    <div className="space-y-2 border-t border-border bg-background/85 p-2.5 text-2xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-foreground">
                          {selectedPart.name}
                        </span>
                        <input
                          type="color"
                          value={selectedPart.color}
                          onChange={(event) =>
                            updatePartField(selectedPart.id, "color", event.target.value)
                          }
                          aria-label={gt`Part color`}
                          className="h-5 w-7 cursor-pointer rounded border border-border bg-transparent"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="flex flex-col gap-0.5 text-muted-foreground">
                          <span>{gt`Material`}</span>
                          <select
                            value={selectedPart.material ?? "pla"}
                            onChange={(event) =>
                              updatePartField(
                                selectedPart.id,
                                "material",
                                event.target.value as Build3DMaterialKind,
                              )
                            }
                            className="rounded border border-border bg-card px-1 py-0.5 text-foreground"
                          >
                            {MATERIAL_OPTIONS.map((mat) => (
                              <option key={mat} value={mat}>
                                {mat}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex flex-col gap-0.5 text-muted-foreground">
                          <span>{gt`Process`}</span>
                          <select
                            value={inferPartFabrication(selectedPart, spec.fabrication)}
                            onChange={(event) =>
                              updatePartField(
                                selectedPart.id,
                                "fabrication",
                                event.target.value as Build3DPartFabrication,
                              )
                            }
                            className="rounded border border-border bg-card px-1 py-0.5 text-foreground"
                          >
                            {FABRICATION_OPTIONS.map((fab) => (
                              <option key={fab} value={fab}>
                                {fab}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(["W", "H", "D"] as const).map((label, idx) => (
                          <label
                            key={label}
                            className="flex flex-col gap-0.5 text-muted-foreground"
                          >
                            <span>{gt`${{ axis: label }} (mm)`}</span>
                            <input
                              type="number"
                              min={0.5}
                              max={500}
                              step={0.5}
                              value={Number(selectedPart.size[idx]!.toFixed(1))}
                              onChange={(event) =>
                                updatePartVec3(
                                  selectedPart.id,
                                  "size",
                                  idx as 0 | 1 | 2,
                                  Number(event.target.value),
                                )
                              }
                              className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                            />
                          </label>
                        ))}
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(["X", "Y", "Z"] as const).map((label, idx) => (
                          <label
                            key={label}
                            className="flex flex-col gap-0.5 text-muted-foreground"
                          >
                            <span>{gt`Pos ${{ axis: label }}`}</span>
                            <input
                              type="number"
                              min={-500}
                              max={500}
                              step={0.5}
                              value={Number(selectedPart.position[idx]!.toFixed(1))}
                              onChange={(event) =>
                                updatePartVec3(
                                  selectedPart.id,
                                  "position",
                                  idx as 0 | 1 | 2,
                                  Number(event.target.value),
                                )
                              }
                              className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                            />
                          </label>
                        ))}
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(["RX", "RY", "RZ"] as const).map((label, idx) => (
                          <label
                            key={label}
                            className="flex flex-col gap-0.5 text-muted-foreground"
                          >
                            <span>{`${label} (°)`}</span>
                            <input
                              type="number"
                              min={-360}
                              max={360}
                              step={5}
                              value={Math.round((selectedPart.rotation ?? [0, 0, 0])[idx]!)}
                              onChange={(event) =>
                                updatePartVec3(
                                  selectedPart.id,
                                  "rotation",
                                  idx as 0 | 1 | 2,
                                  Number(event.target.value),
                                )
                              }
                              className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-foreground"
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Live GPU Path-Tracing convergence pill */}
          {pathTrace && !props.isAgentWorking ? (
            <div className="pointer-events-none absolute bottom-16 left-3 z-10">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-card/90 px-3 py-1 font-mono text-2xs font-medium text-foreground shadow-lg backdrop-blur">
                <ApertureIcon className="size-3 text-primary" />
                {pathTraceSamples >= pathTraceMaxSamples
                  ? gt`Photo Render · ${{ count: pathTraceSamples }} samples · Converged`
                  : gt`Path-Tracing · ${{ count: pathTraceSamples }} / ${{ max: pathTraceMaxSamples }} samples`}
              </div>
            </div>
          ) : null}

          {/* Live "Still working..." pill when agent is actively running */}
          {props.isAgentWorking ? (
            <div className="pointer-events-none absolute top-3 left-1/2 z-10 -translate-x-1/2">
              <div className="inline-flex items-center gap-2 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow-lg">
                <span className="size-1.5 rounded-full bg-primary-foreground" />
                {gt`Still working...`}
              </div>
            </div>
          ) : null}

          {/* Inline Change Pin Popover with optional annotated viewport screenshot */}
          {activeTab === "editor" && changePin ? (
            <div className="pointer-events-auto absolute bottom-20 left-1/2 z-20 flex w-84 -translate-x-1/2 flex-col gap-2 rounded-lg border border-border bg-card/95 p-3 text-xs shadow-2xl backdrop-blur">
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
              <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground">
                <span className="font-mono">
                  {gt`${{ x: changePin.pointMm[0] }}, ${{ y: changePin.pointMm[1] }}, ${{ z: changePin.pointMm[2] }} mm`}
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1">
                  <input
                    type="checkbox"
                    checked={attachPinScreenshot}
                    onChange={(event) => setAttachPinScreenshot(event.target.checked)}
                    className="accent-primary"
                  />
                  <CameraIcon className="size-3" />
                  <span>{gt`Attach view`}</span>
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={changeNote}
                  onChange={(event) => setChangeNote(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void submitChangePin();
                  }}
                  placeholder={gt`Describe the change here...`}
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
                <Button size="xs" variant="default" onClick={() => void submitChangePin()}>
                  {gt`Ask`}
                </Button>
              </div>
            </div>
          ) : null}

          {/* Bottom floating bar */}
          {activeTab === "editor" ? (
            <div className="pointer-events-auto absolute bottom-3 left-1/2 z-10 flex max-w-[95%] -translate-x-1/2 flex-col items-center gap-1.5">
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
                      {measurement.snapLabel ? (
                        <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-primary">
                          {gt`Snap: ${{ target: measurement.snapLabel }}`}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setMeasurement(null)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        {gt`Clear`}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-muted-foreground">
                        {measurement
                          ? gt`Click second point on model to measure`
                          : gt`Click any two points on the 3D model to measure in mm`}
                      </span>
                      {measurement?.snapLabel ? (
                        <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-3xs font-medium text-primary">
                          {gt`Snap: ${{ target: measurement.snapLabel }}`}
                        </span>
                      ) : null}
                    </>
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

              <div className="flex flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-card/95 px-2 py-1 text-xs shadow-xl backdrop-blur">
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("select");
                    setGizmoMode("none");
                    setChangePin(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "select" && gizmoMode === "none"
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
                    setToolMode("select");
                    setChangePin(null);
                    setPathTrace(false);
                    setGizmoMode((prev) => (prev === "translate" ? "none" : "translate"));
                    if (!selectedPartId && spec.parts[0]) setSelectedPartId(spec.parts[0].id);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "select" && gizmoMode === "translate"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <MoveIcon className="size-3.5" />
                  {gt`Move`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("select");
                    setChangePin(null);
                    setPathTrace(false);
                    setGizmoMode((prev) => (prev === "rotate" ? "none" : "rotate"));
                    if (!selectedPartId && spec.parts[0]) setSelectedPartId(spec.parts[0].id);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                    toolMode === "select" && gizmoMode === "rotate"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Rotate3dIcon className="size-3.5" />
                  {gt`Rotate`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolMode("measure");
                    setGizmoMode("none");
                    setChangePin(null);
                    setPathTrace(false);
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
                    setGizmoMode("none");
                    setChangePin(null);
                    setPathTrace(false);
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
                  onClick={() => {
                    setPathTrace(false);
                    setToolMode(toolMode === "change" ? "select" : "change");
                  }}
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
            <div className="pointer-events-auto absolute bottom-3 left-1/2 z-10 flex max-h-[45%] w-max max-w-[95%] -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-card/95 p-2.5 text-xs shadow-xl backdrop-blur">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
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
                    onClick={() => {
                      setPathTrace(false);
                      setAnalysisMode((prev) => (prev === "overhang" ? "none" : "overhang"));
                    }}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      analysisMode === "overhang"
                        ? "bg-warning text-warning-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <FlameIcon className="size-3.5" />
                    {gt`Overhangs`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPathTrace(false);
                      setAnalysisMode((prev) => (prev === "thickness" ? "none" : "thickness"));
                    }}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      analysisMode === "thickness"
                        ? "bg-warning text-warning-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <GaugeIcon className="size-3.5" />
                    {gt`Thickness`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPathTrace(false);
                      setAnalysisMode((prev) => (prev === "clearance" ? "none" : "clearance"));
                    }}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      analysisMode === "clearance"
                        ? "bg-warning text-warning-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <CrosshairIcon className="size-3.5" />
                    {gt`Clearance`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPathTrace(false);
                      setAnalysisMode((prev) => (prev === "stress" ? "none" : "stress"));
                    }}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium",
                      analysisMode === "stress"
                        ? "bg-warning text-warning-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <ActivityIcon className="size-3.5" />
                    {gt`Stress test`}
                  </button>
                  <button
                    type="button"
                    onClick={togglePathTrace}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                      pathTrace
                        ? "bg-primary text-primary-foreground"
                        : "bg-accent text-accent-foreground hover:bg-accent/80",
                    )}
                  >
                    <ApertureIcon className="size-3" />
                    {gt`Photo`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoundEnabled((prev) => !prev)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                      soundEnabled
                        ? "bg-primary/15 text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {soundEnabled ? (
                      <Volume2Icon className="size-3" />
                    ) : (
                      <VolumeXIcon className="size-3" />
                    )}
                    {gt`Sound`}
                  </button>
                  {movingParts.length > 3 ? (
                    <button
                      type="button"
                      onClick={() => setShowAllCallouts((prev) => !prev)}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2 py-1 text-2xs font-medium",
                        showAllCallouts
                          ? "bg-primary/15 text-primary"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <TagIcon className="size-3" />
                      {showAllCallouts ? gt`Key labels` : gt`All labels`}
                    </button>
                  ) : null}
                </div>

                <div className="flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5 text-2xs">
                  <button
                    type="button"
                    onClick={() => setTryScene("studio")}
                    className={cn(
                      "rounded px-1.5 py-0.5 font-medium",
                      tryScene === "studio"
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {gt`Studio`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTryScene("workbench")}
                    className={cn(
                      "rounded px-1.5 py-0.5 font-medium",
                      tryScene === "workbench"
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {gt`Workbench`}
                  </button>
                </div>
                <button
                  type="button"
                  className="rounded-md px-2 py-1 hover:bg-accent"
                  onClick={() => {
                    setPlayingMotion(false);
                    setSpinningPartIds(new Set());
                    setPoweredOffPartIds(new Set());
                    setMotionValues({});
                    setAnalysisMode("none");
                    triggerCameraPreset("iso");
                  }}
                >
                  {gt`Reset`}
                </button>
              </div>

              {analysisMode === "overhang" ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
                  <select
                    value={stressPartId ?? ""}
                    onChange={(event) => setStressPartId(event.target.value || null)}
                    aria-label={gt`Part to inspect overhangs`}
                    className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground"
                  >
                    <option value="">{gt`All parts`}</option>
                    {spec.parts.map((part) => (
                      <option key={part.id} value={part.id}>
                        {part.name}
                      </option>
                    ))}
                  </select>
                  {overhangSummary ? (
                    <span
                      className={cn(
                        "font-mono",
                        overhangSummary.needsSupports ? "text-warning" : "text-success",
                      )}
                    >
                      {overhangSummary.needsSupports
                        ? gt`>45°: ${{ warn: overhangSummary.overhangPercent }}% · >60°: ${{ steep: overhangSummary.steepOverhangPercent }}% · Supports recommended`
                        : gt`>45°: ${{ warn: overhangSummary.overhangPercent }}% · >60°: ${{ steep: overhangSummary.steepOverhangPercent }}% · Self-supporting`}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => triggerCameraPreset("under")}
                    className="rounded border border-border bg-background px-2 py-0.5 text-foreground hover:bg-accent"
                  >
                    {gt`Inspect underside`}
                  </button>
                </div>
              ) : null}

              {analysisMode === "thickness" ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
                  <select
                    value={stressPartId ?? ""}
                    onChange={(event) => setStressPartId(event.target.value || null)}
                    aria-label={gt`Part to inspect wall thickness`}
                    className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground"
                  >
                    <option value="">{gt`All parts`}</option>
                    {spec.parts.map((part) => (
                      <option key={part.id} value={part.id}>
                        {part.name}
                      </option>
                    ))}
                  </select>
                  {thicknessSummary ? (
                    <span
                      className={cn(
                        "font-mono",
                        thicknessSummary.passed ? "text-success" : "text-warning",
                      )}
                    >
                      {thicknessSummary.passed
                        ? gt`Min ${{ min: thicknessSummary.minThicknessMm }}mm · Median ${{ med: thicknessSummary.medianThicknessMm }}mm · Thin (<1.2mm): ${{ thin: thicknessSummary.thinAreaPercent }}% · Printable`
                        : gt`Min ${{ min: thicknessSummary.minThicknessMm }}mm · Median ${{ med: thicknessSummary.medianThicknessMm }}mm · Thin (<1.2mm): ${{ thin: thicknessSummary.thinAreaPercent }}% · Reinforce thin walls`}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {analysisMode === "clearance" && clearanceReport ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
                  <span
                    className={cn(
                      "font-mono",
                      clearanceReport.passed ? "text-success" : "text-warning",
                    )}
                  >
                    {clearanceReport.minGapMm !== null
                      ? gt`Min gap ${{ gap: clearanceReport.minGapMm }}mm · Interferences: ${{ inter: clearanceReport.interferenceCount }} · Fused (<0.14mm): ${{ fused: clearanceReport.fusedCount }} · Running fit: ${{ run: clearanceReport.runningFitCount }}`
                      : gt`No adjacent mating parts within 2.0mm`}
                  </span>
                </div>
              ) : null}

              {analysisMode === "stress" ? (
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
                <details>
                  <summary className="cursor-pointer text-center text-2xs text-muted-foreground">
                    {gt`Drag hinges, press buttons, or spin wheels directly in 3D`}
                  </summary>
                  <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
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
                </details>
              ) : null}

              {analysisMode === "stress" ? (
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
