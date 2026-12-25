import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import sampleCassettePlayerData from "./sampleCassettePlayer.json";

export type Build3DShape =
  | "box"
  | "cylinder"
  | "tube"
  | "sphere"
  | "cone"
  | "torus"
  | "capsule"
  | "extrude";

export type Build3DMaterialKind =
  | "pla"
  | "matte"
  | "glossy"
  | "metal"
  | "brass"
  | "glass"
  | "rubber"
  | "wood";

export type Build3DFabrication = "3d-print" | "laser-cut" | "cnc" | "assembly";

export type Build3DMotion =
  | {
      readonly type: "slide";
      readonly axis: readonly [number, number, number];
      readonly distance: number;
      readonly springBack?: boolean | undefined;
      readonly label?: string | undefined;
    }
  | {
      readonly type: "hinge";
      readonly axis: readonly [number, number, number];
      readonly pivot: readonly [number, number, number];
      readonly minDeg: number;
      readonly maxDeg: number;
      readonly label?: string | undefined;
    }
  | {
      readonly type: "spin";
      readonly axis: readonly [number, number, number];
      readonly rpm?: number | undefined;
      readonly label?: string | undefined;
    };

export interface Build3DStressHint {
  readonly loadFactor?: number | undefined;
  readonly note?: string | undefined;
}

export type Build3DCsgOp = "subtract" | "union" | "intersect";

export interface Build3DCutout {
  readonly shape: "box" | "cylinder" | "sphere" | "capsule";
  readonly op?: Build3DCsgOp | undefined;
  readonly size: readonly [number, number, number];
  readonly bevel?: number | undefined;
  readonly position: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number] | undefined;
}

export interface Build3DPart {
  readonly id: string;
  readonly name: string;
  readonly group?: string | undefined;
  readonly shape: Build3DShape;
  readonly size: readonly [number, number, number];
  readonly bevel?: number | undefined;
  readonly innerRadius?: number | undefined;
  readonly points?: ReadonlyArray<readonly [number, number]> | undefined;
  readonly holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>> | undefined;
  readonly cutouts?: ReadonlyArray<Build3DCutout> | undefined;
  readonly position: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number] | undefined;
  readonly color: string;
  readonly material?: Build3DMaterialKind | undefined;
  readonly opacity?: number | undefined;
  readonly label?: string | undefined;
  readonly motion?: Build3DMotion | undefined;
  readonly stress?: Build3DStressHint | undefined;
}

export interface Build3DStep {
  readonly title: string;
  readonly detail: string;
  readonly partIds?: ReadonlyArray<string> | undefined;
}

export interface Build3DBuildGuide {
  readonly recommendedPrinter?: string | undefined;
  readonly hardware?: ReadonlyArray<string> | undefined;
  readonly notes?: string | undefined;
  readonly steps: ReadonlyArray<Build3DStep>;
}

export interface Build3DSpec {
  readonly title: string;
  readonly summary?: string | undefined;
  readonly units: "mm";
  readonly fabrication: Build3DFabrication;
  readonly parts: ReadonlyArray<Build3DPart>;
  readonly build?: Build3DBuildGuide | undefined;
}

export interface Build3DRevision {
  readonly version: number;
  readonly messageId: string;
  readonly spec: Build3DSpec;
}

const VALID_SHAPES = new Set<Build3DShape>([
  "box",
  "cylinder",
  "tube",
  "sphere",
  "cone",
  "torus",
  "capsule",
  "extrude",
]);

const VALID_MATERIALS = new Set<Build3DMaterialKind>([
  "pla",
  "matte",
  "glossy",
  "metal",
  "brass",
  "glass",
  "rubber",
  "wood",
]);

const VALID_FABRICATIONS = new Set<Build3DFabrication>([
  "3d-print",
  "laser-cut",
  "cnc",
  "assembly",
]);

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asVec3(
  value: unknown,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length < 3) return fallback;
  return [
    asFiniteNumber(value[0], fallback[0]),
    asFiniteNumber(value[1], fallback[1]),
    asFiniteNumber(value[2], fallback[2]),
  ];
}

function asPoints2D(value: unknown): ReadonlyArray<readonly [number, number]> | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined;
  const pts: Array<readonly [number, number]> = [];
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length < 2) return undefined;
    pts.push([asFiniteNumber(entry[0], 0), asFiniteNumber(entry[1], 0)]);
  }
  return pts;
}

function parseMotion(raw: unknown): Build3DMotion | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined;
  if (obj.type === "slide") {
    return {
      type: "slide",
      axis: asVec3(obj.axis, [0, -1, 0]),
      distance: asFiniteNumber(obj.distance, 4),
      springBack: typeof obj.springBack === "boolean" ? obj.springBack : true,
      label,
    };
  }
  if (obj.type === "hinge") {
    return {
      type: "hinge",
      axis: asVec3(obj.axis, [1, 0, 0]),
      pivot: asVec3(obj.pivot, [0, 0, 0]),
      minDeg: asFiniteNumber(obj.minDeg, 0),
      maxDeg: asFiniteNumber(obj.maxDeg, 60),
      label,
    };
  }
  if (obj.type === "spin") {
    return {
      type: "spin",
      axis: asVec3(obj.axis, [0, 0, 1]),
      rpm: asFiniteNumber(obj.rpm, 30),
      label,
    };
  }
  return undefined;
}

const VALID_CUTOUT_SHAPES = new Set<Build3DCutout["shape"]>([
  "box",
  "cylinder",
  "sphere",
  "capsule",
]);

function parseCutouts(raw: unknown): ReadonlyArray<Build3DCutout> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cutouts: Build3DCutout[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const shape: Build3DCutout["shape"] =
      typeof obj.shape === "string" && VALID_CUTOUT_SHAPES.has(obj.shape as Build3DCutout["shape"])
        ? (obj.shape as Build3DCutout["shape"])
        : "box";
    const rawSize = asVec3(obj.size, [10, 10, 10]);
    const op: Build3DCsgOp =
      obj.op === "union" || obj.op === "intersect" || obj.op === "subtract" ? obj.op : "subtract";
    cutouts.push({
      shape,
      op,
      size: [
        Math.max(0.5, Math.abs(rawSize[0])),
        Math.max(0.5, Math.abs(rawSize[1])),
        Math.max(0.5, Math.abs(rawSize[2])),
      ],
      bevel: typeof obj.bevel === "number" && obj.bevel > 0 ? obj.bevel : undefined,
      position: asVec3(obj.position, [0, 0, 0]),
      rotation: obj.rotation ? asVec3(obj.rotation, [0, 0, 0]) : undefined,
    });
  }
  return cutouts.length > 0 ? cutouts : undefined;
}

function parsePart(raw: unknown, index: number): Build3DPart | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const shape: Build3DShape =
    typeof obj.shape === "string" && VALID_SHAPES.has(obj.shape as Build3DShape)
      ? (obj.shape as Build3DShape)
      : "box";
  const rawSize = asVec3(obj.size, [20, 20, 20]);
  const size: readonly [number, number, number] = [
    Math.max(0.5, Math.abs(rawSize[0])),
    Math.max(0.5, Math.abs(rawSize[1])),
    Math.max(0.5, Math.abs(rawSize[2])),
  ];
  const material =
    typeof obj.material === "string" && VALID_MATERIALS.has(obj.material as Build3DMaterialKind)
      ? (obj.material as Build3DMaterialKind)
      : undefined;
  const color =
    typeof obj.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(obj.color.trim())
      ? obj.color.trim()
      : "#7b8a97";
  const holesRaw = Array.isArray(obj.holes)
    ? obj.holes
        .map((hole) => asPoints2D(hole))
        .filter((hole): hole is ReadonlyArray<readonly [number, number]> => hole !== undefined)
    : undefined;
  const stressObj =
    obj.stress && typeof obj.stress === "object" ? (obj.stress as Record<string, unknown>) : null;
  return {
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `part-${index + 1}`,
    name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : `Part ${index + 1}`,
    group: typeof obj.group === "string" && obj.group.trim() ? obj.group.trim() : undefined,
    shape,
    size,
    bevel: typeof obj.bevel === "number" && obj.bevel > 0 ? obj.bevel : undefined,
    innerRadius:
      typeof obj.innerRadius === "number" && obj.innerRadius > 0 ? obj.innerRadius : undefined,
    points: asPoints2D(obj.points),
    holes: holesRaw && holesRaw.length > 0 ? holesRaw : undefined,
    cutouts: parseCutouts(obj.cutouts),
    position: asVec3(obj.position, [0, size[1] / 2, 0]),
    rotation: obj.rotation ? asVec3(obj.rotation, [0, 0, 0]) : undefined,
    color,
    material,
    opacity:
      typeof obj.opacity === "number" && Number.isFinite(obj.opacity)
        ? Math.min(1, Math.max(0.05, obj.opacity))
        : undefined,
    label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined,
    motion: parseMotion(obj.motion),
    stress: stressObj
      ? {
          loadFactor:
            typeof stressObj.loadFactor === "number" && Number.isFinite(stressObj.loadFactor)
              ? Math.min(1, Math.max(0, stressObj.loadFactor))
              : undefined,
          note: typeof stressObj.note === "string" ? stressObj.note : undefined,
        }
      : undefined,
  };
}

function parseBuildGuide(raw: unknown): Build3DBuildGuide | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const steps: Build3DStep[] = [];
  if (Array.isArray(obj.steps)) {
    for (const item of obj.steps) {
      if (!item || typeof item !== "object") continue;
      const step = item as Record<string, unknown>;
      const title = typeof step.title === "string" ? step.title.trim() : "";
      const detail = typeof step.detail === "string" ? step.detail.trim() : "";
      if (!title && !detail) continue;
      const partIds = Array.isArray(step.partIds)
        ? step.partIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : undefined;
      steps.push({
        title: title || m(msg`Step ${{ number: steps.length + 1 }}`),
        detail,
        partIds: partIds && partIds.length > 0 ? partIds : undefined,
      });
    }
  }
  const hardware = Array.isArray(obj.hardware)
    ? obj.hardware.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : undefined;
  return {
    recommendedPrinter:
      typeof obj.recommendedPrinter === "string" && obj.recommendedPrinter.trim()
        ? obj.recommendedPrinter.trim()
        : undefined,
    hardware: hardware && hardware.length > 0 ? hardware : undefined,
    notes: typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim() : undefined,
    steps,
  };
}

export function parseBuild3DSpec(rawJson: string): Build3DSpec | null {
  const cleaned = rawJson.trim().replace(/,\s*([}\]])/g, "$1");
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.parts) || obj.parts.length === 0) return null;
  const parts: Build3DPart[] = [];
  for (let i = 0; i < obj.parts.length; i += 1) {
    const part = parsePart(obj.parts[i], i);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return null;
  const fabrication: Build3DFabrication =
    typeof obj.fabrication === "string" &&
    VALID_FABRICATIONS.has(obj.fabrication as Build3DFabrication)
      ? (obj.fabrication as Build3DFabrication)
      : "3d-print";
  return {
    title:
      typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : m(msg("Untitled 3D Build")),
    summary: typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : undefined,
    units: "mm",
    fabrication,
    parts,
    build: parseBuildGuide(obj.build),
  };
}

const FENCE_RE = /```(?:t3-3d|3d-build)\s*\n([\s\S]*?)```/g;

export function extractBuild3DRevisions(
  messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly text: string }>,
): ReadonlyArray<Build3DRevision> {
  const revisions: Build3DRevision[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    FENCE_RE.lastIndex = 0;
    let match: RegExpExecArray | null = FENCE_RE.exec(message.text);
    while (match !== null) {
      const body = match[1];
      if (body) {
        const spec = parseBuild3DSpec(body);
        if (spec) {
          revisions.push({
            version: revisions.length + 1,
            messageId: message.id,
            spec,
          });
        }
      }
      match = FENCE_RE.exec(message.text);
    }
  }
  return revisions;
}

export const SAMPLE_CASSETTE_PLAYER_SPEC: Build3DSpec =
  sampleCassettePlayerData as unknown as Build3DSpec;
