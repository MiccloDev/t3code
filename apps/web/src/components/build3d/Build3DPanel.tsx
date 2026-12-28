import type {
  Build3DChecks,
  Build3DSource,
  CompiledBuild3DModel,
} from "@t3tools/shared/build3dAssembly";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ApertureIcon,
  BoxIcon,
  CameraIcon,
  CheckCircle2Icon,
  Code2Icon,
  CrosshairIcon,
  EyeIcon,
  EyeOffIcon,
  FlaskConicalIcon,
  GitCompareIcon,
  Grid3x3Icon,
  LayersIcon,
  Maximize2Icon,
  MessageSquarePlusIcon,
  MousePointer2Icon,
  MoveIcon,
  PencilIcon,
  Redo2Icon,
  RefreshCwIcon,
  Rotate3dIcon,
  RotateCcwIcon,
  RulerIcon,
  ScissorsIcon,
  ScanSearchIcon,
  SendIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { playMechanicalSound } from "./build3dAudio";
import { downloadBlob } from "./build3dExporters";
import {
  checkBuild3DModelAsync,
  compileBuild3DModelAsync,
  type OverhangSummary,
  type PartStressSummary,
  type StressLoadDirection,
} from "./build3dGeometry";
import type { Build3DStudioPreset } from "./build3dMaterials";
import type { Build3DTryScene } from "./build3dScenes";
import {
  diffBuild3DSpecs,
  inferPartFabrication,
  validateBuild3DSpec,
  type Build3DMaterialKind,
  type Build3DPartFabrication,
  type Build3DRevision,
  type Build3DSpec,
} from "./build3dSchema";
import { Build3DBuildTab, DEFAULT_BUILD_OPTIONS } from "./Build3DBuildTab";
import { Build3DTryControls } from "./Build3DTryControls";
import { startBuild3DEngine } from "./build3dWorkerClient";
import { SAMPLE_BREP_ENCLOSURE_SCRIPT } from "./sampleBrepEnclosure";
import { SAMPLE_CAD_FIELD_RADIO_SCRIPT } from "./sampleCadFieldRadio";
import { SAMPLE_CASSETTE_PLAYER_SPEC } from "./sampleCassettePlayer";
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
import type { WallThicknessSummary } from "./build3dWallThickness";

type Build3DTab = "editor" | "try" | "build";

interface PartOverride {
  readonly size?: readonly [number, number, number] | undefined;
  readonly position?: readonly [number, number, number] | undefined;
  readonly rotation?: readonly [number, number, number] | undefined;
  readonly color?: string | undefined;
  readonly material?: Build3DMaterialKind | undefined;
  readonly fabrication?: Build3DPartFabrication | undefined;
}

/** Slider and code changes, which belong to the build version they were made on. */
interface CadEdits {
  readonly buildKey: string;
  readonly params: Readonly<Record<string, number>>;
  readonly script: string | null;
  /** Code typed in the editor that has not been run. */
  readonly draft: string | null;
}

interface CompiledState {
  readonly buildKey: string;
  readonly sourceKey: string;
  readonly requestId: number;
  readonly error: string | null;
  /** The version's newest build that worked, shown while a change to it compiles or fails. */
  readonly working: {
    readonly source: Build3DSource;
    readonly model: CompiledBuild3DModel;
  } | null;
}

/** Stands behind the wait for a first model, so that common materials are ready when it arrives. */
const STAND_IN_SPEC: Build3DSpec = {
  title: "stand-in",
  units: "mm",
  fabrication: "3d-print",
  parts: (["pla", "matte", "metal", "rubber"] as const).map((material, index) => ({
    id: material,
    name: material,
    shape: "box",
    size: [20, 20, 20],
    position: [index * 30, 10, 0],
    color: "#808080",
    material,
  })),
};

const NO_CAD_EDITS: CadEdits = { buildKey: "", params: {}, script: null, draft: null };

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

function overridesStorageKey(threadKey: string | undefined, buildId: string): string {
  return `t3.build3d.overrides:${threadKey ?? "default"}:${buildId}`;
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
  const [compiledState, setCompiledState] = useState<CompiledState | null>(null);
  const [checkedModel, setCheckedModel] = useState<{
    readonly model: CompiledBuild3DModel;
    readonly checks: Build3DChecks;
  } | null>(null);
  const lastCompileRequestIdRef = useRef(0);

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
  const [storedCadEdits, setStoredCadEdits] = useState(NO_CAD_EDITS);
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

  // Not the version number, which another build takes over once a turn is undone.
  const storageKey = overridesStorageKey(props.threadKey, activeRevision?.messageId ?? "sample");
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
  const [tryScene, setTryScene] = useState<Build3DTryScene>("desk");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const lastDetentSoundMsRef = useRef(0);
  const [motionValues, setMotionValues] = useState<Readonly<Record<string, number>>>({});
  const [spinningPartIds, setSpinningPartIds] = useState<ReadonlySet<string>>(new Set());
  const [poweredOffPartIds, setPoweredOffPartIds] = useState<ReadonlySet<string>>(new Set());
  const [playingMotion, setPlayingMotion] = useState(false);
  const [movedPartId, setMovedPartId] = useState<string | null>(null);
  const motionReadoutRef = useRef<HTMLSpanElement | null>(null);
  const [showAllCallouts, setShowAllCallouts] = useState(false);
  const [analysisMode, setAnalysisMode] = useState<Build3DAnalysisMode>("none");
  const [stressPartId, setStressPartId] = useState<string | null>(null);
  const [stressLoadNewtons, setStressLoadNewtons] = useState(40);
  const [stressDirection, setStressDirection] = useState<StressLoadDirection>("down");
  const [stressSummary, setStressSummary] = useState<PartStressSummary | null>(null);
  const [overhangSummary, setOverhangSummary] = useState<OverhangSummary | null>(null);
  const [thicknessSummary, setThicknessSummary] = useState<WallThicknessSummary | null>(null);

  const [buildOptions, setBuildOptions] = useState(DEFAULT_BUILD_OPTIONS);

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

  const activeJsonSpec = activeRevision
    ? activeRevision.kind === "cad"
      ? null
      : activeRevision.spec
    : sampleKind === "cassette"
      ? SAMPLE_CASSETTE_PLAYER_SPEC
      : null;

  const isScriptUnfinished = baseCadScript !== null && activeRevision?.isStreaming === true;
  const version = activeRevision?.version ?? "sample";
  // A JSON build is shown while the agent writes it, so its version is one build however far it is.
  const buildKey =
    baseCadScript !== null
      ? `cad:${version}:${isScriptUnfinished ? "stream" : "done"}:${baseCadScript}`
      : activeJsonSpec
        ? `json:${version}`
        : "";
  const cadEdits = storedCadEdits.buildKey === buildKey ? storedCadEdits : NO_CAD_EDITS;
  const editCad = (change: Partial<Omit<CadEdits, "buildKey">>) =>
    setStoredCadEdits({ ...cadEdits, ...change, buildKey });
  const activeCadScript = cadEdits.script ?? baseCadScript;
  const activeSource: Build3DSource | null =
    activeCadScript !== null
      ? { kind: "cad", cadScript: activeCadScript, paramOverrides: cadEdits.params }
      : activeJsonSpec && { kind: "json", spec: activeJsonSpec };
  // Every chat update parses the builds into new objects, so only their content tells them apart.
  const sourceKey = JSON.stringify(activeSource);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds the active source in a worker; a layout effect, so the engine is at work before the view's own start blocks the page
  useLayoutEffect(() => {
    if (isScriptUnfinished) {
      startBuild3DEngine();
      return;
    }
    const source = JSON.parse(sourceKey) as Build3DSource | null;
    if (!source) return;
    const requestId = (lastCompileRequestIdRef.current += 1);
    const superseded = new AbortController();
    void compileBuild3DModelAsync(source, superseded.signal).then((model) => {
      // A build that worked is shown even when a newer one is on its way, so the model follows a
      // slider while it is dragged.
      if (superseded.signal.aborted && !model.ok) return;
      setCompiledState((prev) =>
        prev && prev.requestId > requestId
          ? prev
          : {
              buildKey,
              sourceKey,
              requestId,
              error: model.ok ? null : model.error,
              working: model.ok
                ? { source, model }
                : prev?.buildKey === buildKey
                  ? prev.working
                  : null,
            },
      );
    });
    return () => superseded.abort();
  }, [buildKey, sourceKey, isScriptUnfinished]);

  const compiled = compiledState?.buildKey === buildKey ? compiledState : null;
  const isCompiled = compiled?.sourceKey === sourceKey;
  // Whatever was open stays up until the build that replaces it is ready.
  const shownBuild = (compiled ?? (activeSource ? compiledState : null))?.working ?? null;
  const shownModel = shownBuild?.model ?? null;
  const checks = checkedModel?.model === shownModel ? (checkedModel?.checks ?? null) : null;
  // Beside a working build the reason stays up until a change builds, so nothing jumps mid-drag.
  const compileError = compiled && (isCompiled || shownBuild) ? compiled.error : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- checks the shown model in the build worker
  useEffect(() => {
    if (!shownModel || !isCompiled) return;
    const superseded = new AbortController();
    void checkBuild3DModelAsync(shownModel, superseded.signal).then((result) => {
      if (result) setCheckedModel({ model: shownModel, checks: result });
    });
    return () => superseded.abort();
  }, [shownModel, isCompiled]);

  // A JSON build the engine refuses can still be drawn from its description.
  const baseSpec: Build3DSpec | null =
    shownModel?.spec ?? (compiled?.error ? activeJsonSpec : null);

  const hasPartOverrides = Object.keys(partOverrides).length > 0;

  // Keep Manifold compiled meshes for every part whose size override did not alter local geometry.
  const effectiveCompiledMeshes =
    shownModel && shownModel.meshesByPartId.size > 0
      ? hasPartOverrides
        ? new Map(
            Array.from(shownModel.meshesByPartId.entries()).filter(
              ([partId]) => partOverrides[partId]?.size === undefined,
            ),
          )
        : shownModel.meshesByPartId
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

  // The readout follows the part a person moves, not the ones its triggers move along.
  const movePart = (partId: string, value: number) => {
    setMovedPartId(partId);
    setMotionValue(partId, value);
  };
  const operatePart = (partId: string) => {
    setMovedPartId(partId);
    triggerPartMotion(partId);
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

  const versionPicker =
    props.revisions.length > 0 ? (
      <div className="flex items-center gap-0.5 rounded-md border border-border bg-muted p-0.5">
        {props.revisions.map((rev, idx) => {
          const isCurrent = activeRevision?.version === rev.version;
          return (
            <button
              key={rev.version}
              type="button"
              onClick={() => {
                // Picking the newest version goes back to following the agent's next one.
                setSelectedRevisionIndex(idx === latestRevisionIndex ? null : idx);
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
    ) : null;

  const isChecking = shownModel !== null && !checks && !hasPartOverrides;
  const exactValidation = hasPartOverrides ? null : (checks?.validation ?? null);
  const exactOverlaps = isChecking ? [] : (exactValidation?.overlaps ?? null);
  const massProperties = shownModel?.massProperties ?? null;
  const clearanceReport = checks?.clearanceReport ?? null;

  const viewport = (
    <Build3DViewport
      key="viewport"
      spec={spec ?? STAND_IN_SPEC}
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
      movedPartId={movedPartId}
      motionReadoutRef={motionReadoutRef}
      measurement={activeTab === "editor" ? measurement : null}
      changePin={activeTab === "editor" ? changePin : null}
      cameraPresetRequest={cameraPresetRequest}
      viewportHandleRef={viewportHandleRef}
      onSelectPart={(id) => {
        setSelectedPartId(id);
        if (highlightedPartIds.size > 0) setHighlightedPartIds(new Set());
      }}
      onTransformPart={handleTransformPart}
      onSetMotionValue={movePart}
      onTriggerPartMotion={operatePart}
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
  );

  if (!spec) {
    if (activeSource) {
      const waiting = (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
          <div className="flex size-12 items-center justify-center rounded-xl border border-border bg-card text-primary">
            <BoxIcon className="size-6" />
          </div>
          <h2 className="text-sm font-semibold text-foreground">
            {compileError !== null
              ? gt`Manifold CAD Compile Error`
              : activeRevision?.isStreaming
                ? gt`Streaming Parametric CAD...`
                : gt`Compiling Watertight Manifold CAD...`}
          </h2>
          {compileError !== null ? (
            <p className="max-w-md rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
              {compileError}
            </p>
          ) : (
            <p className="max-w-sm text-xs text-muted-foreground">
              {gt`Evaluating solid booleans, bevels, and watertight triangle meshes in C++ Manifold WASM.`}
            </p>
          )}
          {compileError !== null && cadEdits !== NO_CAD_EDITS ? (
            <Button size="xs" variant="outline" onClick={() => setStoredCadEdits(NO_CAD_EDITS)}>
              {gt`Revert`}
            </Button>
          ) : null}
          {props.revisions.length > 1 ? versionPicker : null}
        </div>
      );
      // The keys carry this view over to the workspace below, so it starts up while the model is made.
      return (
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
          <div key="workspace" className="relative flex min-h-0 flex-1 overflow-hidden">
            {compileError === null && activeTab !== "build" ? viewport : null}
            {waiting}
          </div>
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

  const diagnostics = isChecking
    ? []
    : (exactValidation?.report ?? validateBuild3DSpec(spec)).diagnostics;
  const revisionDiff =
    comparePrevious && previousRevision ? diffBuild3DSpecs(previousRevision.spec, spec) : null;
  const selectedPart = selectedPartId
    ? (spec.parts.find((part) => part.id === selectedPartId) ?? null)
    : null;
  const paramDefs = shownModel?.paramDefs ?? [];
  const hasParamOverrides = Object.keys(cadEdits.params).length > 0;
  const codeDraft = cadEdits.draft ?? activeCadScript ?? "";
  const runCodeDraft = () => editCad({ script: codeDraft, draft: null });

  const checkingLabel = gt`Checking…`;
  const dfmErrorCount = diagnostics.filter((d) => d.severity === "error").length;
  const dfmWarningCount = diagnostics.filter((d) => d.severity === "warning").length;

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
          {shownBuild && !isCompiled && !activeRevision?.isStreaming ? (
            <span className="shrink-0 text-2xs text-muted-foreground">{gt`Updating…`}</span>
          ) : null}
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
          {versionPicker ?? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
              {gt`Sample`}
            </span>
          )}
        </div>
      </div>

      {shownBuild && compileError !== null ? (
        <div
          role="alert"
          className="shrink-0 space-y-0.5 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          <p>{gt`This change did not build, so the last working version is shown.`}</p>
          <p className="max-h-16 overflow-y-auto font-mono text-2xs">{compileError}</p>
        </div>
      ) : null}

      {/* Main body */}
      {activeTab === "build" ? (
        <Build3DBuildTab
          spec={spec}
          compiledMeshes={effectiveCompiledMeshes}
          exactOverlaps={exactOverlaps}
          massProperties={massProperties}
          clearanceReport={clearanceReport}
          source={shownBuild?.source ?? null}
          options={buildOptions}
          onOptionsChange={(change) => setBuildOptions((prev) => ({ ...prev, ...change }))}
          selectedPartId={selectedPartId}
          onSelectPart={setSelectedPartId}
          onShowInEditor={(partIds) => {
            setHighlightedPartIds(new Set(partIds));
            selectTab("editor");
          }}
        />
      ) : (
        <div key="workspace" className="relative flex min-h-0 flex-1 overflow-hidden">
          {viewport}

          {/* Top-left DFM status pill & Diff badge in Editor */}
          {activeTab === "editor" ? (
            <div className="pointer-events-auto absolute top-3 left-3 z-20 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setDfmDrawerOpen((prev) => !prev)}
                className={cn(
                  "inline-flex w-fit items-center gap-1.5 rounded-lg border px-2.5 py-1 text-2xs font-medium shadow backdrop-blur transition-colors",
                  isChecking
                    ? "border-border bg-card/90 text-muted-foreground"
                    : dfmErrorCount > 0
                      ? "border-destructive/50 bg-card/90 text-destructive"
                      : dfmWarningCount > 0
                        ? "border-warning/50 bg-card/90 text-warning"
                        : "border-border bg-card/90 text-success",
                )}
              >
                {isChecking ? (
                  <ScanSearchIcon className="size-3.5" />
                ) : dfmErrorCount > 0 || dfmWarningCount > 0 ? (
                  <AlertTriangleIcon className="size-3.5" />
                ) : (
                  <CheckCircle2Icon className="size-3.5" />
                )}
                {isChecking
                  ? checkingLabel
                  : dfmErrorCount > 0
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
                  {diagnostics.length === 0 ? (
                    <p className="mt-2 text-muted-foreground">
                      {isChecking
                        ? checkingLabel
                        : gt`No geometry errors, floating parts, missed cutouts, thin walls, or collisions detected.`}
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {diagnostics.map((diag) => (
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
            <div className="pointer-events-none absolute top-3 right-3 bottom-20 z-10 flex max-w-[calc(100%-10rem)] flex-col items-end gap-2">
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
                {activeCadScript !== null ? (
                  <button
                    type="button"
                    onClick={() => {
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
                          onClick={() => editCad({ params: NO_CAD_EDITS.params })}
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
                    {paramDefs.map((param) => {
                      const value = cadEdits.params[param.key] ?? param.value;
                      return (
                        <label key={param.key} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-2xs">
                            <span className="font-medium text-foreground">{param.label}</span>
                            <span className="font-mono text-primary">
                              {`${Number(value.toFixed(2))}${param.unit ? ` ${param.unit}` : ""}`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={param.min}
                            max={param.max}
                            step={param.step}
                            value={value}
                            onChange={(event) =>
                              editCad({
                                params: {
                                  ...cadEdits.params,
                                  [param.key]: Number(event.target.value),
                                },
                              })
                            }
                            aria-label={param.label}
                            className="w-full accent-primary"
                          />
                        </label>
                      );
                    })}
                  </div>
                  {hasParamOverrides && props.onRequestPartChange ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => {
                        const summary = paramDefs
                          .filter((p) => cadEdits.params[p.key] !== undefined)
                          .map((p) => `${p.key}=${cadEdits.params[p.key]}${p.unit ?? ""}`)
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
              {codeDrawerOpen && activeCadScript !== null ? (
                <div className="pointer-events-auto flex min-h-0 w-96 max-w-full flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card/95 shadow-2xl backdrop-blur">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                    <span>{gt`Live Manifold CAD (t3-cad)`}</span>
                    <div className="flex items-center gap-1.5">
                      {codeDraft !== baseCadScript ? (
                        <button
                          type="button"
                          onClick={() => editCad({ script: null, draft: null })}
                          className="text-2xs font-normal text-warning hover:underline"
                        >
                          {gt`Revert`}
                        </button>
                      ) : null}
                      <Button size="xs" variant="default" onClick={runCodeDraft}>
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
                  <textarea
                    value={codeDraft}
                    onChange={(event) => editCad({ draft: event.target.value })}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                        event.preventDefault();
                        runCodeDraft();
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
            <div
              className={cn(
                "pointer-events-none absolute z-10",
                // The Editor's toolbar takes the middle of a narrow panel.
                activeTab === "editor" ? "top-12 left-3" : "top-3 left-1/2 -translate-x-1/2",
              )}
            >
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
            <Build3DTryControls
              spec={spec}
              playing={playingMotion}
              onPlayingChange={setPlayingMotion}
              onRestart={() => {
                setPlayingMotion(false);
                setSpinningPartIds(new Set());
                setPoweredOffPartIds(new Set());
                setMotionValues({});
                setMovedPartId(null);
                setAnalysisMode("none");
                triggerCameraPreset("iso");
              }}
              soundEnabled={soundEnabled}
              onSoundEnabledChange={setSoundEnabled}
              onRequestChange={() => {
                selectTab("editor");
                setToolMode("change");
              }}
              scene={tryScene}
              onSceneChange={setTryScene}
              showAllLabels={showAllCallouts}
              onShowAllLabelsChange={setShowAllCallouts}
              pathTrace={pathTrace}
              onTogglePathTrace={togglePathTrace}
              movedPartId={movedPartId}
              motionReadoutRef={motionReadoutRef}
              motionValues={motionValues}
              onSetMotionValue={movePart}
              onTriggerPartMotion={operatePart}
              analysisMode={analysisMode}
              onAnalysisModeChange={(mode) => {
                setPathTrace(false);
                setAnalysisMode(mode);
              }}
              onInspectUnderside={() => triggerCameraPreset("under")}
              analysisPartId={stressPartId}
              onAnalysisPartIdChange={setStressPartId}
              overhangSummary={overhangSummary}
              thicknessSummary={thicknessSummary}
              clearanceReport={clearanceReport}
              stressSummary={stressSummary}
              stressDirection={stressDirection}
              onStressDirectionChange={setStressDirection}
              stressLoadNewtons={stressLoadNewtons}
              onStressLoadNewtonsChange={setStressLoadNewtons}
            />
          )}
        </div>
      )}
    </div>
  );
}
