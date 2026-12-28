/** Kill the worker or process compiling a build after this long. Ordinary builds take under 2 s. */
export const BUILD3D_TIMEOUT_MS = 45_000;

export type Build3DShape =
  | "box"
  | "rounded-rect"
  | "cylinder"
  | "tube"
  | "sphere"
  | "cone"
  | "torus"
  | "capsule"
  | "extrude"
  | "lathe"
  | "wedge";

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

export type Build3DPartFabrication = "3d-print" | "laser-cut" | "cnc" | "hardware" | "decal";

export type Build3DLabelFace = "front" | "top" | "back" | "left" | "right";

export type Build3DMotionTriggerMode =
  | "spin"
  | "stop"
  | "toggle"
  | "release"
  | "follow"
  | "power"
  | "next";

export type Build3DDisplayKind = "oled" | "dial-scale" | "vu-meter";

interface Build3DDisplayPage {
  readonly title?: string | undefined;
  readonly value?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly bars?: ReadonlyArray<number> | undefined;
  readonly accentColor?: string | undefined;
}

export interface Build3DDisplaySpec extends Build3DDisplayPage {
  readonly kind: Build3DDisplayKind;
  readonly face?: Build3DLabelFace | undefined;
  /** What the screen shows after this, one for each time that a trigger says "next". */
  readonly pages?: ReadonlyArray<Build3DDisplayPage> | undefined;
}

export interface Build3DMotionTrigger {
  readonly targetPartId: string;
  readonly mode: Build3DMotionTriggerMode;
  readonly ratio?: number | undefined;
}

export type Build3DMotion =
  | {
      readonly type: "slide";
      readonly axis: readonly [number, number, number];
      readonly distance: number;
      readonly springBack?: boolean | undefined;
      readonly label?: string | undefined;
      readonly calloutPoint?: readonly [number, number, number] | undefined;
      readonly triggers?: ReadonlyArray<Build3DMotionTrigger> | undefined;
    }
  | {
      readonly type: "hinge";
      readonly axis: readonly [number, number, number];
      readonly pivot: readonly [number, number, number];
      readonly pivotSpace?: "world" | "local" | undefined;
      readonly minDeg: number;
      readonly maxDeg: number;
      readonly label?: string | undefined;
      readonly calloutPoint?: readonly [number, number, number] | undefined;
      readonly triggers?: ReadonlyArray<Build3DMotionTrigger> | undefined;
    }
  | {
      readonly type: "spin";
      readonly axis: readonly [number, number, number];
      readonly rpm?: number | undefined;
      readonly label?: string | undefined;
      readonly calloutPoint?: readonly [number, number, number] | undefined;
      readonly triggers?: ReadonlyArray<Build3DMotionTrigger> | undefined;
    };

export interface Build3DStressHint {
  readonly loadFactor?: number | undefined;
  readonly note?: string | undefined;
}

export type Build3DCsgOp = "subtract" | "union" | "intersect";

export type Build3DCutoutShape = "box" | "rounded-rect" | "cylinder" | "sphere" | "capsule";

export type Build3DPattern =
  | {
      readonly type: "linear";
      readonly count: number;
      readonly step: readonly [number, number, number];
      readonly centered?: boolean | undefined;
    }
  | {
      readonly type: "polar";
      readonly count: number;
      readonly axis: "x" | "y" | "z";
      readonly radius: number;
      readonly startDeg?: number | undefined;
      readonly endDeg?: number | undefined;
      readonly rotateItems?: boolean | undefined;
    };

export interface Build3DCutout {
  readonly shape: Build3DCutoutShape;
  readonly op?: Build3DCsgOp | undefined;
  readonly size: readonly [number, number, number];
  readonly bevel?: number | undefined;
  readonly cornerRadius?: number | undefined;
  readonly position: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number] | undefined;
  readonly pattern?: Build3DPattern | undefined;
}

export interface Build3DPart {
  readonly id: string;
  readonly name: string;
  readonly group?: string | undefined;
  readonly parentId?: string | undefined;
  readonly fabrication?: Build3DPartFabrication | undefined;
  readonly shape: Build3DShape;
  readonly size: readonly [number, number, number];
  readonly bevel?: number | undefined;
  readonly cornerRadius?: number | undefined;
  readonly innerRadius?: number | undefined;
  readonly points?: ReadonlyArray<readonly [number, number]> | undefined;
  readonly holes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>> | undefined;
  readonly profile?: ReadonlyArray<readonly [number, number]> | undefined;
  readonly centerXy?: boolean | undefined;
  readonly cutouts?: ReadonlyArray<Build3DCutout> | undefined;
  readonly pattern?: Build3DPattern | undefined;
  readonly position: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number] | undefined;
  readonly color: string;
  readonly material?: Build3DMaterialKind | undefined;
  readonly opacity?: number | undefined;
  readonly emissive?: string | undefined;
  readonly emissiveIntensity?: number | undefined;
  readonly label?: string | undefined;
  readonly labelFace?: Build3DLabelFace | undefined;
  readonly display?: Build3DDisplaySpec | undefined;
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
  readonly params?: Readonly<Record<string, number>> | undefined;
  readonly parts: ReadonlyArray<Build3DPart>;
  /** The names of parts left out because their JSON has a mistake in it. */
  readonly unreadParts?: ReadonlyArray<string> | undefined;
  readonly build?: Build3DBuildGuide | undefined;
}

export interface Build3DRevision {
  readonly version: number;
  readonly messageId: string;
  readonly kind?: "json" | "cad" | undefined;
  readonly cadScript?: string | undefined;
  readonly spec: Build3DSpec;
  readonly isStreaming?: boolean | undefined;
}

export interface Build3DPatternInstance {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number];
}

export interface Build3DDiagnostic {
  readonly severity: "error" | "warning" | "info";
  readonly code:
    | "parse-error"
    | "duplicate-part-id"
    | "missing-parent"
    | "cyclic-parent"
    | "below-floor"
    | "floating-assembly"
    | "disconnected-part"
    | "cutout-misses-parent"
    | "empty-part"
    | "unread-part"
    | "thin-wall"
    | "part-overlap"
    | "invalid-motion"
    | "missing-trigger-target"
    | "exceeds-bed";
  readonly partIds: ReadonlyArray<string>;
  readonly message: string;
}

export interface Build3DValidationReport {
  readonly ok: boolean;
  readonly parseError: string | null;
  readonly spec: Build3DSpec | null;
  readonly summary: {
    readonly partCount: number;
    readonly printableCount: number;
    readonly hardwareCount: number;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly depthMm: number;
    readonly minY: number;
    readonly fitsStandardBed: boolean;
  } | null;
  readonly diagnostics: ReadonlyArray<Build3DDiagnostic>;
  /** What the JSON says that nothing reads, for the agent that wrote it. */
  readonly ignored?: ReadonlyArray<string> | undefined;
}

export interface Build3DPartDiff {
  readonly id: string;
  readonly name: string;
  readonly status: "added" | "removed" | "modified";
  readonly changes: ReadonlyArray<string>;
}

export interface Build3DSpecDiff {
  readonly addedIds: ReadonlyArray<string>;
  readonly removedIds: ReadonlyArray<string>;
  readonly modifiedIds: ReadonlyArray<string>;
  readonly unchangedCount: number;
  readonly entries: ReadonlyArray<Build3DPartDiff>;
}

export interface Build3DOverlapBox {
  readonly partIds: readonly [string, string];
  readonly partNames: readonly [string, string];
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly dims: readonly [number, number, number];
}

const VALID_SHAPES = new Set<Build3DShape>([
  "box",
  "rounded-rect",
  "cylinder",
  "tube",
  "sphere",
  "cone",
  "torus",
  "capsule",
  "extrude",
  "lathe",
  "wedge",
]);

const VALID_CUTOUT_SHAPES = new Set<Build3DCutoutShape>([
  "box",
  "rounded-rect",
  "cylinder",
  "sphere",
  "capsule",
]);

export const VALID_MATERIALS: ReadonlySet<Build3DMaterialKind> = new Set([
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

export const VALID_PART_FABRICATIONS: ReadonlySet<Build3DPartFabrication> = new Set([
  "3d-print",
  "laser-cut",
  "cnc",
  "hardware",
  "decal",
]);

export const VALID_LABEL_FACES: ReadonlySet<Build3DLabelFace> = new Set([
  "front",
  "top",
  "back",
  "left",
  "right",
]);

const VALID_TRIGGER_MODES = new Set<Build3DMotionTriggerMode>([
  "spin",
  "stop",
  "toggle",
  "release",
  "follow",
  "power",
  "next",
]);

const VALID_DISPLAY_KINDS = new Set<Build3DDisplayKind>(["oled", "dial-scale", "vu-meter"]);

function parseDisplayPage(raw: object): Build3DDisplayPage {
  const obj = raw as Record<string, unknown>;
  const textOf = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const bars = Array.isArray(obj.bars)
    ? obj.bars
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .slice(0, 16)
        .map((n) => Math.max(0, Math.min(1, n)))
    : [];
  return {
    title: textOf(obj.title),
    value: textOf(obj.value),
    subtitle: textOf(obj.subtitle),
    bars: bars.length > 0 ? bars : undefined,
    accentColor:
      typeof obj.accentColor === "string" && /^#[0-9a-fA-F]{3,8}$/.test(obj.accentColor.trim())
        ? obj.accentColor.trim()
        : undefined,
  };
}

export function parseBuild3DDisplay(raw: unknown): Build3DDisplaySpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const kind: Build3DDisplayKind =
    typeof obj.kind === "string" && VALID_DISPLAY_KINDS.has(obj.kind as Build3DDisplayKind)
      ? (obj.kind as Build3DDisplayKind)
      : "oled";
  const own = parseDisplayPage(obj);
  const given = Array.isArray(obj.pages)
    ? obj.pages
        .filter((page) => page !== null && typeof page === "object")
        .map((page) => parseDisplayPage({ accentColor: obj.accentColor, ...page }))
    : [];
  // Some builds list the first page among the others too, or give a screen only its pages.
  const isSame = (page?: Build3DDisplayPage, other?: Build3DDisplayPage) =>
    JSON.stringify(page) === JSON.stringify(other);
  const isEmpty = !(own.title ?? own.value ?? own.subtitle ?? own.bars);
  const shown = [...(isEmpty ? [] : [own]), ...given].filter(
    (page, index, all) => index === 0 || !isSame(page, all[index - 1]),
  );
  while (shown.length > 1 && isSame(shown[0], shown.at(-1))) shown.pop();
  const [first = own, ...pages] = shown;
  const face =
    typeof obj.face === "string" && VALID_LABEL_FACES.has(obj.face as Build3DLabelFace)
      ? (obj.face as Build3DLabelFace)
      : undefined;
  return {
    kind,
    ...first,
    face,
    pages: pages.length > 0 ? pages : undefined,
  };
}

const MAX_PATTERN_COUNT = 64;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Evaluates a safe arithmetic expression (numbers, +, -, *, /, parentheses, and named params)
 * without `eval` or `Function`.
 */
export function evaluateParamExpression(
  input: string,
  params: Readonly<Record<string, number>>,
): number | null {
  const src = input.trim();
  if (!src || src.length > 160) return null;
  let pos = 0;

  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos]!)) pos += 1;
  };

  const parseExpr = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = src[pos];
      if (ch !== "+" && ch !== "-") break;
      pos += 1;
      const right = parseTerm();
      if (right === null) return null;
      left = ch === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number | null => {
    let left = parseUnary();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = src[pos];
      if (ch !== "*" && ch !== "/") break;
      pos += 1;
      const right = parseUnary();
      if (right === null) return null;
      if (ch === "/" && Math.abs(right) < 1e-9) return null;
      left = ch === "*" ? left * right : left / right;
    }
    return left;
  };

  const parseUnary = (): number | null => {
    skipWs();
    if (src[pos] === "+") {
      pos += 1;
      return parseUnary();
    }
    if (src[pos] === "-") {
      pos += 1;
      const val = parseUnary();
      return val === null ? null : -val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number | null => {
    skipWs();
    if (pos >= src.length) return null;
    if (src[pos] === "(") {
      pos += 1;
      const val = parseExpr();
      skipWs();
      if (val === null || src[pos] !== ")") return null;
      pos += 1;
      return val;
    }
    const numMatch = /^(?:\d+\.?\d*|\.\d+)/.exec(src.slice(pos));
    if (numMatch) {
      pos += numMatch[0].length;
      const num = Number(numMatch[0]);
      return Number.isFinite(num) ? num : null;
    }
    const idMatch = /^\$?([a-zA-Z_][a-zA-Z0-9_]*)/.exec(src.slice(pos));
    if (idMatch) {
      pos += idMatch[0].length;
      const key = idMatch[1]!;
      const value = params[key];
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    }
    return null;
  };

  const result = parseExpr();
  skipWs();
  if (result === null || pos !== src.length || !Number.isFinite(result)) return null;
  return result;
}

function asFiniteNumber(
  value: unknown,
  fallback: number,
  params: Readonly<Record<string, number>>,
): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const evaluated = evaluateParamExpression(value, params);
    if (evaluated !== null) return evaluated;
  }
  return fallback;
}

function asOptionalPositiveNumber(
  value: unknown,
  params: Readonly<Record<string, number>>,
): number | undefined {
  const num = asFiniteNumber(value, Number.NaN, params);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function asVec3(
  value: unknown,
  fallback: readonly [number, number, number],
  params: Readonly<Record<string, number>>,
): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length < 3) return fallback;
  return [
    asFiniteNumber(value[0], fallback[0], params),
    asFiniteNumber(value[1], fallback[1], params),
    asFiniteNumber(value[2], fallback[2], params),
  ];
}

function asPoints2D(
  value: unknown,
  params: Readonly<Record<string, number>>,
  minPoints = 3,
): ReadonlyArray<readonly [number, number]> | undefined {
  if (!Array.isArray(value) || value.length < minPoints) return undefined;
  const pts: Array<readonly [number, number]> = [];
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length < 2) return undefined;
    pts.push([asFiniteNumber(entry[0], 0, params), asFiniteNumber(entry[1], 0, params)]);
  }
  return pts;
}

function parseParams(raw: unknown): Readonly<Record<string, number>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  // Two passes allow dependent parameters like wall -> innerW = outerW - wall * 2.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const [key, val] of entries) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
      const num = asFiniteNumber(val, Number.NaN, out);
      if (Number.isFinite(num)) out[key] = num;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parsePattern(
  raw: unknown,
  params: Readonly<Record<string, number>>,
): Build3DPattern | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const count = Math.min(
    MAX_PATTERN_COUNT,
    Math.max(1, Math.round(asFiniteNumber(obj.count, 1, params))),
  );
  if (count <= 1) return undefined;
  if (obj.type === "linear") {
    return {
      type: "linear",
      count,
      step: asVec3(obj.step, [0, 0, 0], params),
      centered: typeof obj.centered === "boolean" ? obj.centered : undefined,
    };
  }
  if (obj.type === "polar") {
    const axis = obj.axis === "x" || obj.axis === "y" || obj.axis === "z" ? obj.axis : "y";
    return {
      type: "polar",
      count,
      axis,
      radius: Math.max(0, asFiniteNumber(obj.radius, 0, params)),
      startDeg: obj.startDeg !== undefined ? asFiniteNumber(obj.startDeg, 0, params) : undefined,
      endDeg: obj.endDeg !== undefined ? asFiniteNumber(obj.endDeg, 360, params) : undefined,
      rotateItems: typeof obj.rotateItems === "boolean" ? obj.rotateItems : true,
    };
  }
  return undefined;
}

function parseTriggers(
  raw: unknown,
  params: Readonly<Record<string, number>>,
): ReadonlyArray<Build3DMotionTrigger> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const triggers: Build3DMotionTrigger[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.targetPartId !== "string" || !obj.targetPartId.trim()) continue;
    const mode: Build3DMotionTriggerMode =
      typeof obj.mode === "string" && VALID_TRIGGER_MODES.has(obj.mode as Build3DMotionTriggerMode)
        ? (obj.mode as Build3DMotionTriggerMode)
        : "follow";
    const ratio = obj.ratio !== undefined ? asFiniteNumber(obj.ratio, 1, params) : undefined;
    triggers.push({
      targetPartId: obj.targetPartId.trim(),
      mode,
      ratio,
    });
  }
  return triggers.length > 0 ? triggers : undefined;
}

const AXES: Readonly<Record<string, readonly [number, number, number]>> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
  "-x": [-1, 0, 0],
  "-y": [0, -1, 0],
  "-z": [0, 0, -1],
};

/** What agents call a motion, and how it moves: a press springs back, a dial turns in place. */
const MOTION_TYPES: Readonly<Record<string, Build3DMotion["type"]>> = {
  slide: "slide",
  press: "slide",
  hinge: "hinge",
  dial: "hinge",
  spin: "spin",
};

/** A hinge without a pivot turns about `origin`, which is where its part stands. */
function parseMotion(
  raw: unknown,
  params: Readonly<Record<string, number>>,
  origin: readonly [number, number, number],
): Build3DMotion | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined;
  const calloutPoint = obj.calloutPoint ? asVec3(obj.calloutPoint, [0, 0, 0], params) : undefined;
  const triggers = parseTriggers(obj.triggers, params);
  const type = typeof obj.type === "string" ? MOTION_TYPES[obj.type] : undefined;
  const axis = typeof obj.axis === "string" ? AXES[obj.axis] : obj.axis;
  if (type === "slide") {
    return {
      type: "slide",
      axis: asVec3(axis, [0, -1, 0], params),
      distance: asFiniteNumber(obj.distance, 4, params),
      springBack: typeof obj.springBack === "boolean" ? obj.springBack : true,
      label,
      calloutPoint,
      triggers,
    };
  }
  if (type === "hinge") {
    const pivotSpace =
      obj.pivotSpace === "local" || obj.pivotSpace === "world" ? obj.pivotSpace : undefined;
    const isDial = obj.type === "dial";
    return {
      type: "hinge",
      axis: asVec3(axis, isDial ? [0, 0, 1] : [1, 0, 0], params),
      pivot: asVec3(obj.pivot, pivotSpace === "local" ? [0, 0, 0] : origin, params),
      pivotSpace,
      minDeg: asFiniteNumber(obj.minDeg, 0, params),
      maxDeg: asFiniteNumber(obj.maxDeg, isDial ? 270 : 60, params),
      label,
      calloutPoint,
      triggers,
    };
  }
  if (type === "spin") {
    return {
      type: "spin",
      axis: asVec3(axis, [0, 0, 1], params),
      rpm: asFiniteNumber(obj.rpm, 30, params),
      label,
      calloutPoint,
      triggers,
    };
  }
  return undefined;
}

function parseCutouts(
  raw: unknown,
  params: Readonly<Record<string, number>>,
): ReadonlyArray<Build3DCutout> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cutouts: Build3DCutout[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const shape: Build3DCutoutShape =
      typeof obj.shape === "string" && VALID_CUTOUT_SHAPES.has(obj.shape as Build3DCutoutShape)
        ? (obj.shape as Build3DCutoutShape)
        : "box";
    const rawSize = asVec3(obj.size, [10, 10, 10], params);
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
      bevel: asOptionalPositiveNumber(obj.bevel, params),
      cornerRadius: asOptionalPositiveNumber(obj.cornerRadius, params),
      position: asVec3(obj.position, [0, 0, 0], params),
      rotation: obj.rotation ? asVec3(obj.rotation, [0, 0, 0], params) : undefined,
      pattern: parsePattern(obj.pattern, params),
    });
  }
  return cutouts.length > 0 ? cutouts : undefined;
}

function parsePart(
  raw: unknown,
  index: number,
  params: Readonly<Record<string, number>>,
): Build3DPart | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const shape: Build3DShape =
    typeof obj.shape === "string" && VALID_SHAPES.has(obj.shape as Build3DShape)
      ? (obj.shape as Build3DShape)
      : "box";
  const rawSize = asVec3(obj.size, [20, 20, 20], params);
  const size: readonly [number, number, number] = [
    Math.max(0.2, Math.abs(rawSize[0])),
    Math.max(0.2, Math.abs(rawSize[1])),
    Math.max(0.2, Math.abs(rawSize[2])),
  ];
  const material =
    typeof obj.material === "string" && VALID_MATERIALS.has(obj.material as Build3DMaterialKind)
      ? (obj.material as Build3DMaterialKind)
      : undefined;
  const fabrication =
    typeof obj.fabrication === "string" &&
    VALID_PART_FABRICATIONS.has(obj.fabrication as Build3DPartFabrication)
      ? (obj.fabrication as Build3DPartFabrication)
      : undefined;
  const labelFace =
    typeof obj.labelFace === "string" && VALID_LABEL_FACES.has(obj.labelFace as Build3DLabelFace)
      ? (obj.labelFace as Build3DLabelFace)
      : undefined;
  const color =
    typeof obj.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(obj.color.trim())
      ? obj.color.trim()
      : "#7b8a97";
  const holesRaw = Array.isArray(obj.holes)
    ? obj.holes
        .map((hole) => asPoints2D(hole, params))
        .filter((hole): hole is ReadonlyArray<readonly [number, number]> => hole !== undefined)
    : undefined;
  const opacityNum = obj.opacity !== undefined ? asFiniteNumber(obj.opacity, 1, params) : undefined;
  const parentId =
    typeof obj.parentId === "string" && obj.parentId.trim() ? obj.parentId.trim() : undefined;
  const position = asVec3(obj.position, [0, size[1] / 2, 0], params);
  return {
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `part-${index + 1}`,
    name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : `Part ${index + 1}`,
    group: typeof obj.group === "string" && obj.group.trim() ? obj.group.trim() : undefined,
    parentId,
    fabrication,
    shape,
    size,
    bevel: asOptionalPositiveNumber(obj.bevel, params),
    cornerRadius: asOptionalPositiveNumber(obj.cornerRadius, params),
    innerRadius: asOptionalPositiveNumber(obj.innerRadius, params),
    points: asPoints2D(obj.points, params),
    holes: holesRaw && holesRaw.length > 0 ? holesRaw : undefined,
    profile: asPoints2D(obj.profile, params, 2),
    centerXy: typeof obj.centerXy === "boolean" ? obj.centerXy : undefined,
    cutouts: parseCutouts(obj.cutouts, params),
    pattern: parsePattern(obj.pattern, params),
    position,
    rotation: obj.rotation ? asVec3(obj.rotation, [0, 0, 0], params) : undefined,
    color,
    material,
    opacity: opacityNum !== undefined ? Math.min(1, Math.max(0.05, opacityNum)) : undefined,
    emissive:
      typeof obj.emissive === "string" && /^#[0-9a-fA-F]{3,8}$/.test(obj.emissive.trim())
        ? obj.emissive.trim()
        : undefined,
    emissiveIntensity:
      obj.emissiveIntensity !== undefined
        ? Math.min(8, Math.max(0, asFiniteNumber(obj.emissiveIntensity, 1.5, params)))
        : undefined,
    label: typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : undefined,
    labelFace,
    display: parseBuild3DDisplay(obj.display),
    // An attached part gives its pivot from where it stands, and any other from the ground.
    motion: parseMotion(obj.motion, params, parentId === undefined ? position : [0, 0, 0]),
    stress: parseBuild3DStress(obj.stress, params),
  };
}

export function parseBuild3DStress(
  raw: unknown,
  params: Readonly<Record<string, number>> = {},
): Build3DStressHint | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    loadFactor:
      obj.loadFactor !== undefined
        ? Math.min(1, Math.max(0, asFiniteNumber(obj.loadFactor, 0.3, params)))
        : undefined,
    note: typeof obj.note === "string" ? obj.note : undefined,
  };
}

function parseBuildGuide(raw: unknown): Build3DBuildGuide | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const steps: Build3DStep[] = [];
  if (Array.isArray(obj.steps)) {
    for (const item of obj.steps) {
      const step = (typeof item === "string" ? { detail: item } : item) as Record<string, unknown>;
      if (!step || typeof step !== "object") continue;
      const title = typeof step.title === "string" ? step.title.trim() : "";
      const detail = typeof step.detail === "string" ? step.detail.trim() : "";
      if (!title && !detail) continue;
      const partIds = Array.isArray(step.partIds)
        ? step.partIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : undefined;
      steps.push({
        title: title || `Step ${steps.length + 1}`,
        detail,
        partIds: partIds && partIds.length > 0 ? partIds : undefined,
      });
    }
  }
  const textsOf = (value: unknown) =>
    (Array.isArray(value) ? value : [value]).filter(
      (item): item is string => typeof item === "string" && item.trim() !== "",
    );
  const hardware = textsOf(obj.hardware);
  const notes = textsOf(obj.notes).map((note) => note.trim());
  return {
    recommendedPrinter:
      typeof obj.recommendedPrinter === "string" && obj.recommendedPrinter.trim()
        ? obj.recommendedPrinter.trim()
        : undefined,
    hardware: hardware.length > 0 ? hardware : undefined,
    notes: notes.join("\n") || undefined,
    steps,
  };
}

function parseSpecObject(parsed: unknown): Build3DSpec | null {
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.parts) || obj.parts.length === 0) return null;
  const params = parseParams(obj.params);
  const paramMap = params ?? {};
  const parts: Build3DPart[] = [];
  for (let i = 0; i < obj.parts.length; i += 1) {
    const part = parsePart(obj.parts[i], i, paramMap);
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
      typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "Untitled 3D Build",
    summary: typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : undefined,
    units: "mm",
    fabrication,
    params,
    parts,
    build: parseBuildGuide(obj.build),
  };
}

function cleanBuild3DJson(rawJson: string): string {
  const trimmed = rawJson.trim();
  const fenced = /^```(?:t3-3d|3d-build|json)?\s*\n([\s\S]*?)```$/i.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  return body.trim().replace(/,\s*([}\]])/g, "$1");
}

export function parseBuild3DSpec(rawJson: string): Build3DSpec | null {
  const cleaned = cleanBuild3DJson(rawJson);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  return parseSpecObject(parsed);
}

/**
 * Reads what it can of an agent's `t3-3d` block: the finished parts of one still being written, and
 * the readable parts of one with a mistake in it.
 */
export function parsePartialBuild3DSpec(rawPartialJson: string): Build3DSpec | null {
  const full = parseBuild3DSpec(rawPartialJson);
  if (full) return full;

  const text = rawPartialJson.trim();
  const partsMatch = /"parts"\s*:\s*\[/.exec(text);
  if (!partsMatch) return null;

  const titleMatch = /"title"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text);
  const summaryMatch = /"summary"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text);
  const fabMatch = /"fabrication"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text);

  let params: Readonly<Record<string, number>> | undefined;
  const paramsMatch = /"params"\s*:\s*(\{[\s\S]*?\})/.exec(text);
  if (paramsMatch?.[1]) {
    try {
      params = parseParams(JSON.parse(paramsMatch[1].replace(/,\s*([}\]])/g, "$1")));
    } catch {
      params = undefined;
    }
  }

  const startIdx = partsMatch.index + partsMatch[0].length;
  const parts: Build3DPart[] = [];
  const unread: { readonly name: string; readonly json: string }[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && objStart >= 0) {
        const chunk = text.slice(objStart, i + 1).replace(/,\s*([}\]])/g, "$1");
        try {
          const parsedPart = parsePart(JSON.parse(chunk), parts.length, params ?? {});
          if (parsedPart) parts.push(parsedPart);
        } catch {
          const name = /"name"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(chunk)?.[1];
          unread.push({
            name: name ? decodeJsonString(name) : `#${parts.length + unread.length + 1}`,
            json: text.slice(objStart, i + 1),
          });
        }
        objStart = -1;
      }
    } else if (ch === "]" && depth === 0) {
      break;
    }
  }

  if (parts.length === 0) return null;
  const unreadParts = unread.length > 0 ? unread.map(({ name }) => name) : undefined;
  if (unreadParts) {
    const readable = unread.reduce((rest, { json }) => rest.replace(json, () => "null"), text);
    const spec = parseBuild3DSpec(readable);
    if (spec) return { ...spec, unreadParts };
  }
  const fabrication: Build3DFabrication =
    fabMatch?.[1] && VALID_FABRICATIONS.has(fabMatch[1] as Build3DFabrication)
      ? (fabMatch[1] as Build3DFabrication)
      : "3d-print";

  return {
    title: titleMatch?.[1] ? decodeJsonString(titleMatch[1]) : "Building 3D Model...",
    summary: summaryMatch?.[1] ? decodeJsonString(summaryMatch[1]) : undefined,
    units: "mm",
    fabrication,
    params,
    parts,
    unreadParts,
  };
}

function decodeJsonString(escaped: string): string {
  try {
    return JSON.parse(`"${escaped}"`) as string;
  } catch {
    return escaped;
  }
}

export function parseBuild3DMotion(
  raw: unknown,
  origin: readonly [number, number, number],
): Build3DMotion | undefined {
  return parseMotion(raw, {}, origin);
}

/** How far a motion is along before anyone moves its part, which then stands as it is drawn. */
export function motionAtRest(motion: Build3DMotion): number {
  if (motion.type !== "hinge") return 0;
  const range = motion.maxDeg - motion.minDeg;
  return range === 0 ? 0 : Math.min(1, Math.max(0, -motion.minDeg / range));
}

export function parseBuild3DGuide(raw: unknown): Build3DBuildGuide | undefined {
  return parseBuildGuide(raw);
}

/** What a field takes: one of a list, a hex colour, a direction, a point, numbers, or anything. */
type FieldKind = ReadonlyArray<string> | "color" | "axis" | "point" | "numbers" | "any";
type FieldKinds = Readonly<Record<string, FieldKind>>;

const anyOf = (...fields: ReadonlyArray<string>): FieldKinds =>
  Object.fromEntries(fields.map((field) => [field, "any"]));

const GUIDE_FIELDS = anyOf("recommendedPrinter", "hardware", "notes", "steps");
const SPEC_FIELDS: FieldKinds = {
  ...anyOf("title", "summary", "units", "params", "parts", "build"),
  fabrication: [...VALID_FABRICATIONS],
};
const STEP_FIELDS = anyOf("title", "detail", "partIds");
/** Of a part whose shape is a solid that a script made. */
const SOLID_PART_FIELDS: FieldKinds = {
  ...anyOf("id", "name", "group", "parentId", "solid"),
  color: "color",
  material: [...VALID_MATERIALS],
  opacity: "any",
  emissive: "color",
  emissiveIntensity: "any",
  label: "any",
  labelFace: [...VALID_LABEL_FACES],
  display: "any",
  motion: "any",
  stress: "any",
  fabrication: [...VALID_PART_FABRICATIONS],
  pos: "point",
  position: "point",
  rot: "point",
  rotation: "point",
};
const PART_FIELDS: FieldKinds = {
  ...SOLID_PART_FIELDS,
  shape: [...VALID_SHAPES],
  ...anyOf("size", "bevel", "cornerRadius", "innerRadius", "points", "holes", "profile"),
  ...anyOf("centerXy", "cutouts", "pattern"),
};
const DISPLAY_PAGE_FIELDS: FieldKinds = {
  ...anyOf("title", "value", "subtitle"),
  bars: "numbers",
  accentColor: "color",
};
const DISPLAY_FIELDS: FieldKinds = {
  ...DISPLAY_PAGE_FIELDS,
  kind: [...VALID_DISPLAY_KINDS],
  face: [...VALID_LABEL_FACES],
  pages: "any",
};
const MOTION_FIELDS: FieldKinds = {
  type: Object.keys(MOTION_TYPES),
  axis: "axis",
  ...anyOf("distance", "springBack"),
  pivot: "point",
  ...anyOf("pivotSpace", "minDeg", "maxDeg", "rpm", "label", "triggers"),
  calloutPoint: "point",
};
const TRIGGER_FIELDS: FieldKinds = {
  ...anyOf("targetPartId", "ratio"),
  mode: [...VALID_TRIGGER_MODES],
};

const isPoint = (value: unknown) =>
  Array.isArray(value) &&
  value.length === 3 &&
  // A t3-3d spec may give a coordinate as an expression of its params.
  value.every((item) => typeof item === "string" || Number.isFinite(item));

/** Why nothing reads a value, or null when something does. */
function describeUnreadValue(value: unknown, kind: FieldKind): string | null {
  if (kind === "any") return null;
  if (kind === "color") {
    return typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value.trim())
      ? null
      : 'must be a hex colour such as "#e9e2d3"';
  }
  if (kind === "axis") {
    return isPoint(value) || (typeof value === "string" && value in AXES)
      ? null
      : 'must be "x", "y", "z", "-x", "-y", "-z" or [x, y, z]';
  }
  if (kind === "point") return isPoint(value) ? null : "must be three numbers, [x, y, z]";
  if (kind === "numbers") {
    return Array.isArray(value) && value.every((item) => Number.isFinite(item))
      ? null
      : "must be a list of numbers from 0 to 1";
  }
  return kind.includes(value as string) ? null : `must be one of ${kind.join(", ")}`;
}

/**
 * What a build says that nothing reads, told to the agent that wrote it. Without this a part whose
 * motion has an unknown type or axis just does not move, or moves the wrong way.
 */
export function findIgnoredBuild3DFields(raw: unknown): ReadonlyArray<string> {
  const ownersOf = new Map<string, string[]>();
  const listed = new Set<FieldKinds>();
  const asObject = (value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Readonly<Record<string, unknown>>)
      : null;
  const asList = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
  const note = (problem: string, owner: string) => {
    ownersOf.set(problem, [...(ownersOf.get(problem) ?? []), owner]);
  };
  const read = (owner: string, path: string, value: unknown, kinds: FieldKinds) => {
    for (const [field, item] of Object.entries(asObject(value) ?? {})) {
      if (item === undefined || item === null) continue;
      const kind = kinds[field];
      const problem = kind === undefined ? "does not exist" : describeUnreadValue(item, kind);
      if (problem) note(`${path}${field} ${problem}, so it was ignored`, owner);
      if (kind === undefined) listed.add(kinds);
    }
  };

  const spec = asObject(raw);
  const guide = asObject(spec?.build);
  const parts = asList(spec?.parts).map(asObject);
  const partIds = new Set(parts.map((part) => part?.id));
  read("build", "", spec, SPEC_FIELDS);
  read("build", "", guide, GUIDE_FIELDS);
  for (const [index, step] of asList(guide?.steps).entries()) {
    const owner = `step ${index + 1}`;
    read(owner, "", step, STEP_FIELDS);
    for (const id of asList(asObject(step)?.partIds)) {
      if (!partIds.has(id)) note(`partIds has "${String(id)}", which is not a part`, owner);
    }
  }
  for (const [index, part] of parts.entries()) {
    const owner = String(part?.id ?? `part ${index + 1}`);
    read(owner, "", part, part?.solid ? SOLID_PART_FIELDS : PART_FIELDS);
    read(owner, "display.", part?.display, DISPLAY_FIELDS);
    for (const page of asList(asObject(part?.display)?.pages)) {
      read(owner, "display.pages.", page, DISPLAY_PAGE_FIELDS);
    }
    read(owner, "motion.", part?.motion, MOTION_FIELDS);
    for (const trigger of asList(asObject(part?.motion)?.triggers).map(asObject)) {
      read(owner, "motion.triggers.", trigger, TRIGGER_FIELDS);
      const target = parts.find((other) => other?.id === trigger?.targetPartId);
      if (trigger?.mode === "next" && target && !parseBuild3DDisplay(target.display)?.pages) {
        note(
          `"next" does nothing to "${String(target.id)}", which has no other display.pages`,
          owner,
        );
      }
    }
  }
  return [
    ...[...ownersOf].map(([problem, owners]) => `${problem}: ${owners.join(", ")}.`),
    ...[...listed].map((kinds) => `Fields that exist there: ${Object.keys(kinds).join(", ")}.`),
  ];
}

export interface CadScriptMetadata {
  readonly title: string;
  readonly summary?: string | undefined;
  readonly fabrication: Build3DFabrication;
}

export function extractCadScriptMetadata(rawScript: string): CadScriptMetadata {
  // A screen has a title too, so look where a script describes its build first.
  const described = Math.max(rawScript.indexOf("cad.describe("), rawScript.lastIndexOf("\nreturn"));
  const titleMatch = /\btitle\s*:\s*(["'`])(.+?)\1/.exec(rawScript.slice(Math.max(0, described)));
  const summaryMatch = /\bsummary\s*:\s*(["'`])(.+?)\1/.exec(rawScript);
  const fabMatch = /\bfabrication\s*:\s*["'`](3d-print|laser-cut|cnc|assembly)["'`]/.exec(
    rawScript,
  );
  return {
    title: titleMatch?.[2]?.trim() || "Parametric CAD Build",
    summary: summaryMatch?.[2]?.trim() || undefined,
    fabrication: (fabMatch?.[1] as Build3DFabrication | undefined) ?? "assembly",
  };
}

/** What an agent writes a build in: a `t3-cad` script or a `t3-3d` JSON spec. */
export interface Build3DSourceText {
  readonly language: "t3-cad" | "t3-3d";
  readonly text: string;
}

interface Build3DBlock extends Build3DSourceText {
  /** False for a block the agent is still writing, which can only be a message's last one. */
  readonly closed: boolean;
}

const FENCE_CLOSED_RE = /```(t3-3d|3d-build|t3-cad)\s*\n([\s\S]*?)```/g;
const FENCE_OPEN_RE = /```(t3-3d|3d-build|t3-cad)\s*\n([\s\S]*)$/;
const WHOLE_FENCE_RE = /^```([\w-]*)[^\n]*\n([\s\S]*?)\n?```$/;

export function findBuild3DBlocks(message: string): ReadonlyArray<Build3DBlock> {
  const block = (language: string | undefined, body: string | undefined, closed: boolean) => {
    const text = body?.trim();
    if (!text) return [];
    return [{ language: language === "t3-cad" ? "t3-cad" : "t3-3d", text, closed } as const];
  };
  const closed = [...message.matchAll(FENCE_CLOSED_RE)];
  const last = closed.at(-1);
  const open = FENCE_OPEN_RE.exec(last ? message.slice(last.index + last[0].length) : message);
  return [
    ...closed.flatMap((match) => block(match[1], match[2], true)),
    ...block(open?.[1], open?.[2], false),
  ];
}

export function formatBuild3DBlock(source: Build3DSourceText): string {
  return `\`\`\`${source.language}\n${source.text}\n\`\`\``;
}

/** Reads a build an agent passes to a tool, which may come fenced or under the other format's name. */
export function readBuild3DSourceText(raw: string): Build3DSourceText {
  const trimmed = raw.replaceAll("\r\n", "\n").trim();
  const fence = WHOLE_FENCE_RE.exec(trimmed);
  const text = (fence?.[2] ?? trimmed).trim();
  const isScript = fence?.[1] === "t3-cad" || (!text.startsWith("{") && /\bcad\./.test(text));
  return { language: isScript ? "t3-cad" : "t3-3d", text };
}

export function extractBuild3DRevisions(
  messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly text: string }>,
): ReadonlyArray<Build3DRevision> {
  const revisions: Build3DRevision[] = [];
  let previous: Build3DBlock | undefined;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of findBuild3DBlocks(message.text)) {
      const repeatsPrevious =
        previous?.language === block.language &&
        (block.closed ? previous.text === block.text : previous.text.startsWith(block.text));
      if (repeatsPrevious) continue;
      const revision = {
        version: revisions.length + 1,
        messageId: message.id,
        ...(block.closed ? {} : { isStreaming: true }),
      };
      if (block.language === "t3-cad") {
        const meta = extractCadScriptMetadata(block.text);
        revisions.push({
          ...revision,
          kind: "cad",
          cadScript: block.text,
          spec: {
            title: meta.title,
            summary: meta.summary,
            units: "mm",
            fabrication: meta.fabrication,
            parts: [],
          },
        });
      } else {
        const spec = parsePartialBuild3DSpec(block.text);
        if (!spec) continue;
        revisions.push({ ...revision, kind: "json", spec });
      }
      previous = block;
    }
  }
  return revisions;
}

export function inferPartFabrication(
  part: Build3DPart,
  specFabrication: Build3DFabrication = "3d-print",
): Build3DPartFabrication {
  if (part.fabrication) return part.fabrication;
  const group = (part.group ?? "").toLowerCase();
  if (/\b(decal|sticker|label|graphics?)\b/.test(group)) return "decal";
  if (/\b(buy|hardware|fastener|purchased|electronics?|off[- ]the[- ]shelf)\b/.test(group)) {
    return "hardware";
  }
  if (/\b(laser|acrylic|sheet)\b/.test(group)) return "laser-cut";
  if (/\b(cnc|milled|machined)\b/.test(group)) return "cnc";
  if (part.material === "glass") return "laser-cut";
  if (specFabrication === "assembly") return "3d-print";
  return specFabrication;
}

export function expandPatternInstances(
  pattern: Build3DPattern | undefined,
): ReadonlyArray<Build3DPatternInstance> {
  if (!pattern || pattern.count <= 1) {
    return [{ position: [0, 0, 0], rotation: [0, 0, 0] }];
  }
  const count = Math.min(MAX_PATTERN_COUNT, Math.max(1, Math.round(pattern.count)));
  const out: Build3DPatternInstance[] = [];
  if (pattern.type === "linear") {
    const startOffset = pattern.centered ? -(count - 1) / 2 : 0;
    for (let i = 0; i < count; i += 1) {
      const k = startOffset + i;
      out.push({
        position: [pattern.step[0] * k, pattern.step[1] * k, pattern.step[2] * k],
        rotation: [0, 0, 0],
      });
    }
    return out;
  }
  const startDeg = pattern.startDeg ?? 0;
  const endDeg = pattern.endDeg ?? 360;
  const spanDeg = endDeg - startDeg;
  const fullCircle = Math.abs(Math.abs(spanDeg) - 360) < 0.01;
  const denom = fullCircle ? count : Math.max(1, count - 1);
  const rotateItems = pattern.rotateItems !== false;
  for (let i = 0; i < count; i += 1) {
    const deg = startDeg + (spanDeg * i) / denom;
    const rad = deg * DEG_TO_RAD;
    const c = Math.cos(rad) * pattern.radius;
    const s = Math.sin(rad) * pattern.radius;
    if (pattern.axis === "x") {
      out.push({
        position: [0, c, s],
        rotation: rotateItems ? [deg, 0, 0] : [0, 0, 0],
      });
    } else if (pattern.axis === "z") {
      out.push({
        position: [c, s, 0],
        rotation: rotateItems ? [0, 0, deg] : [0, 0, 0],
      });
    } else {
      out.push({
        position: [c, 0, s],
        rotation: rotateItems ? [0, -deg, 0] : [0, 0, 0],
      });
    }
  }
  return out;
}

export interface Mat4 {
  readonly m: Float64Array;
}

type Vec3 = readonly [number, number, number];

export interface Aabb3 {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

function mat4Identity(): Float64Array {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function mat4Multiply(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += a[k * 4 + row]! * b[col * 4 + k]!;
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function mat4FromPosRotDeg(
  pos: readonly [number, number, number],
  rotDeg: readonly [number, number, number] = [0, 0, 0],
): Float64Array {
  // Matches Three.js Euler XYZ order (R = Rx * Ry * Rz)
  const rx = rotDeg[0] * DEG_TO_RAD;
  const ry = rotDeg[1] * DEG_TO_RAD;
  const rz = rotDeg[2] * DEG_TO_RAD;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  const m = mat4Identity();
  m[0] = cy * cz;
  m[4] = -cy * sz;
  m[8] = sy;

  m[1] = cx * sz + cz * sx * sy;
  m[5] = cx * cz - sx * sy * sz;
  m[9] = -cy * sx;

  m[2] = sx * sz - cx * cz * sy;
  m[6] = cz * sx + cx * sy * sz;
  m[10] = cx * cy;

  m[12] = pos[0];
  m[13] = pos[1];
  m[14] = pos[2];
  return m;
}

function transformPoint(
  m: Float64Array,
  p: readonly [number, number, number],
): [number, number, number] {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/** Turns a direction the opposite way to how `m` turns it. */
function rotateBack(m: Float64Array, [x, y, z]: Vec3): Vec3 {
  return [
    m[0]! * x + m[1]! * y + m[2]! * z,
    m[4]! * x + m[5]! * y + m[6]! * z,
    m[8]! * x + m[9]! * y + m[10]! * z,
  ];
}

/** The angles that turn the axes to these directions, as `mat4FromPosRotDeg` takes them. */
function rotationOf(right: Vec3, up: Vec3, front: Vec3): Vec3 {
  const ry = Math.asin(Math.min(1, Math.max(-1, front[0])));
  // Looking straight along X, the other two angles turn about the same axis.
  const [rx, rz] =
    Math.abs(front[0]) > 0.999999
      ? [Math.atan2(up[2], up[1]), 0]
      : [Math.atan2(-front[1], front[2]), Math.atan2(-up[0], right[0])];
  return [rx / DEG_TO_RAD, ry / DEG_TO_RAD, rz / DEG_TO_RAD];
}

/**
 * Takes parts that are placed in the finished object, with their motions, and places each attached
 * one from its parent instead, which is how a spec stores it.
 */
export function attachPlacedParts(parts: ReadonlyArray<Build3DPart>): ReadonlyArray<Build3DPart> {
  const byId = new Map(parts.map((part) => [part.id, part]));
  return parts.map((part) => {
    const own = mat4FromPosRotDeg(part.position, part.rotation);
    const parent = part.parentId === undefined ? undefined : byId.get(part.parentId);
    const base = mat4FromPosRotDeg(parent?.position ?? [0, 0, 0], parent?.rotation);
    const from = ([x, y, z]: Vec3, origin: Vec3): Vec3 => [
      x - origin[0],
      y - origin[1],
      z - origin[2],
    ];
    return {
      ...part,
      position: parent ? rotateBack(base, from(part.position, parent.position)) : part.position,
      rotation: parent?.rotation
        ? rotationOf(
            rotateBack(base, [own[0]!, own[1]!, own[2]!]),
            rotateBack(base, [own[4]!, own[5]!, own[6]!]),
            rotateBack(base, [own[8]!, own[9]!, own[10]!]),
          )
        : part.rotation,
      motion: part.motion && {
        ...part.motion,
        axis: rotateBack(base, part.motion.axis),
        calloutPoint:
          part.motion.calloutPoint &&
          rotateBack(own, from(part.motion.calloutPoint, part.position)),
        ...(part.motion.type === "hinge" && {
          pivotSpace: "local",
          pivot: rotateBack(
            base,
            part.motion.pivotSpace === "local"
              ? part.motion.pivot
              : from(part.motion.pivot, part.position),
          ),
        }),
      },
    };
  });
}

function getPartLocalBounds(part: Build3DPart): Aabb3 {
  const [w, h, d] = part.size;
  if (part.shape === "extrude" && part.points && part.points.length >= 3) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [px, py] of part.points) {
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
    }
    const bevel = part.bevel ?? 0;
    const hw = (maxX - minX) / 2 + bevel;
    const hh = (maxY - minY) / 2 + bevel;
    const hd = d / 2 + bevel;
    if (part.centerXy === false) {
      return {
        min: [minX - bevel, minY - bevel, -hd],
        max: [maxX + bevel, maxY + bevel, hd],
      };
    }
    return {
      min: [-hw, -hh, -hd],
      max: [hw, hh, hd],
    };
  }
  if (part.shape === "lathe" && part.profile && part.profile.length >= 2) {
    let maxR = 0.5;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [r, y] of part.profile) {
      maxR = Math.max(maxR, Math.abs(r));
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const hh = Math.max(0.25, (maxY - minY) / 2);
    return {
      min: [-maxR, -hh, -maxR],
      max: [maxR, hh, maxR],
    };
  }
  if (part.shape === "tube") {
    const r = w / 2;
    return { min: [-r, -r, -d / 2], max: [r, r, d / 2] };
  }
  if (part.shape === "cylinder" || part.shape === "cone") {
    const r = w / 2;
    return { min: [-r, -h / 2, -r], max: [r, h / 2, r] };
  }
  if (part.shape === "sphere") {
    const r = Math.max(w, h, d) / 2;
    return { min: [-r, -r, -r], max: [r, r, r] };
  }
  return {
    min: [-w / 2, -h / 2, -d / 2],
    max: [w / 2, h / 2, d / 2],
  };
}

function transformAabb(m: Float64Array, local: Aabb3): Aabb3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let xi = 0; xi < 2; xi += 1) {
    const x = xi === 0 ? local.min[0] : local.max[0];
    for (let yi = 0; yi < 2; yi += 1) {
      const y = yi === 0 ? local.min[1] : local.max[1];
      for (let zi = 0; zi < 2; zi += 1) {
        const z = zi === 0 ? local.min[2] : local.max[2];
        const [wx, wy, wz] = transformPoint(m, [x, y, z]);
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

export interface ResolvedPartWorld {
  readonly part: Build3DPart;
  readonly matrix: Float64Array;
  readonly worldCenter: readonly [number, number, number];
  readonly worldAabb: Aabb3;
}

export function resolveSpecWorldTransforms(
  spec: Build3DSpec,
  localBoundsByPartId?: ReadonlyMap<string, Aabb3>,
): ReadonlyMap<string, ResolvedPartWorld> {
  const byId = new Map<string, Build3DPart>();
  for (const part of spec.parts) {
    if (!byId.has(part.id)) byId.set(part.id, part);
  }
  const cache = new Map<string, Float64Array>();
  const visiting = new Set<string>();

  const computeMatrix = (part: Build3DPart): Float64Array => {
    const existing = cache.get(part.id);
    if (existing) return existing;
    const local = mat4FromPosRotDeg(part.position, part.rotation ?? [0, 0, 0]);
    if (!part.parentId || visiting.has(part.id)) {
      cache.set(part.id, local);
      return local;
    }
    const parent = byId.get(part.parentId);
    if (!parent) {
      cache.set(part.id, local);
      return local;
    }
    visiting.add(part.id);
    const parentMat = computeMatrix(parent);
    visiting.delete(part.id);
    const world = mat4Multiply(parentMat, local);
    cache.set(part.id, world);
    return world;
  };

  const result = new Map<string, ResolvedPartWorld>();
  for (const part of spec.parts) {
    const matrix = computeMatrix(part);
    const localBounds = localBoundsByPartId?.get(part.id) ?? getPartLocalBounds(part);
    const instances = expandPatternInstances(part.pattern);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const inst of instances) {
      const instMat = mat4Multiply(matrix, mat4FromPosRotDeg(inst.position, inst.rotation));
      const box = transformAabb(instMat, localBounds);
      minX = Math.min(minX, box.min[0]);
      minY = Math.min(minY, box.min[1]);
      minZ = Math.min(minZ, box.min[2]);
      maxX = Math.max(maxX, box.max[0]);
      maxY = Math.max(maxY, box.max[1]);
      maxZ = Math.max(maxZ, box.max[2]);
    }
    const worldAabb: Aabb3 = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
    result.set(part.id, {
      part,
      matrix,
      worldCenter: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
      worldAabb,
    });
  }
  return result;
}

function aabbIntersects(a: Aabb3, b: Aabb3, margin = 0): boolean {
  return (
    a.min[0] <= b.max[0] + margin &&
    a.max[0] >= b.min[0] - margin &&
    a.min[1] <= b.max[1] + margin &&
    a.max[1] >= b.min[1] - margin &&
    a.min[2] <= b.max[2] + margin &&
    a.max[2] >= b.min[2] - margin
  );
}

function aabbOverlapDims(a: Aabb3, b: Aabb3): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0])),
    Math.max(0, Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1])),
    Math.max(0, Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2])),
  ];
}

function aabbVolume(box: Aabb3): number {
  return (
    Math.max(0, box.max[0] - box.min[0]) *
    Math.max(0, box.max[1] - box.min[1]) *
    Math.max(0, box.max[2] - box.min[2])
  );
}

export function computePartOverlaps(
  spec: Build3DSpec,
  localBoundsByPartId?: ReadonlyMap<string, Aabb3>,
): ReadonlyArray<Build3DOverlapBox> {
  const worldMap = resolveSpecWorldTransforms(spec, localBoundsByPartId);
  const entries = spec.parts.map((part) => worldMap.get(part.id)!);
  const hasCavity = (part: Build3DPart): boolean =>
    part.shape === "tube" ||
    (part.holes !== undefined && part.holes.length > 0) ||
    (part.cutouts !== undefined &&
      part.cutouts.some((c) => c.op === undefined || c.op === "subtract"));

  const overlaps: Build3DOverlapBox[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    const fabA = inferPartFabrication(a.part, spec.fabrication);
    if (fabA === "decal" || a.part.material === "glass") continue;
    const volA = aabbVolume(a.worldAabb);
    if (volA < 1) continue;

    for (let j = i + 1; j < entries.length; j += 1) {
      const b = entries[j]!;
      if (a.part.parentId === b.part.id || b.part.parentId === a.part.id) continue;
      const fabB = inferPartFabrication(b.part, spec.fabrication);
      if (fabB === "decal" || b.part.material === "glass") continue;
      if (!aabbIntersects(a.worldAabb, b.worldAabb, -0.5)) continue;

      const [ox, oy, oz] = aabbOverlapDims(a.worldAabb, b.worldAabb);
      if (ox < 2.2 || oy < 2.2 || oz < 2.2) continue;
      const volB = aabbVolume(b.worldAabb);
      if (volB < 1) continue;
      const overlapVol = ox * oy * oz;
      const smallerVol = Math.min(volA, volB);
      const largerEntry = volA >= volB ? a : b;
      if (hasCavity(largerEntry.part)) continue;

      if (overlapVol / smallerVol > 0.45) {
        overlaps.push({
          partIds: [a.part.id, b.part.id],
          partNames: [a.part.name, b.part.name],
          min: [
            Math.max(a.worldAabb.min[0], b.worldAabb.min[0]),
            Math.max(a.worldAabb.min[1], b.worldAabb.min[1]),
            Math.max(a.worldAabb.min[2], b.worldAabb.min[2]),
          ],
          max: [
            Math.min(a.worldAabb.max[0], b.worldAabb.max[0]),
            Math.min(a.worldAabb.max[1], b.worldAabb.max[1]),
            Math.min(a.worldAabb.max[2], b.worldAabb.max[2]),
          ],
          dims: [ox, oy, oz],
        });
      }
    }
  }
  return overlaps;
}

export function validateBuild3DSpec(
  spec: Build3DSpec,
  options?: {
    readonly localBoundsByPartId?: ReadonlyMap<string, Aabb3> | undefined;
    readonly exactOverlaps?: ReadonlyArray<Build3DOverlapBox> | undefined;
  },
): Build3DValidationReport {
  const diagnostics: Build3DDiagnostic[] = [];
  const seenIds = new Set<string>();
  const byId = new Map<string, Build3DPart>();

  for (const part of spec.parts) {
    if (seenIds.has(part.id)) {
      diagnostics.push({
        severity: "error",
        code: "duplicate-part-id",
        partIds: [part.id],
        message: `Duplicate part id "${part.id}". Every part id must be unique.`,
      });
    } else {
      seenIds.add(part.id);
      byId.set(part.id, part);
    }
  }

  // Validate parentId references and cycles
  for (const part of spec.parts) {
    if (!part.parentId) continue;
    if (!byId.has(part.parentId)) {
      diagnostics.push({
        severity: "error",
        code: "missing-parent",
        partIds: [part.id],
        message: `Part "${part.id}" references missing parentId "${part.parentId}".`,
      });
      continue;
    }
    const chain = new Set<string>([part.id]);
    let cursor: string | undefined = part.parentId;
    while (cursor) {
      if (chain.has(cursor)) {
        diagnostics.push({
          severity: "error",
          code: "cyclic-parent",
          partIds: [...chain],
          message: `Circular parentId chain involving "${part.id}".`,
        });
        break;
      }
      chain.add(cursor);
      cursor = byId.get(cursor)?.parentId;
    }
  }

  for (const name of spec.unreadParts ?? []) {
    diagnostics.push({
      severity: "error",
      code: "unread-part",
      partIds: [],
      message: `Part "${name}" is missing: its description has a mistake in it.`,
    });
  }

  const isEmpty = ({ id }: Build3DPart) => {
    const bounds = options?.localBoundsByPartId?.get(id);
    return bounds !== undefined && bounds.max[0] < bounds.min[0];
  };
  for (const part of spec.parts.filter(isEmpty)) {
    diagnostics.push({
      severity: "error",
      code: "empty-part",
      partIds: [part.id],
      message: `Part "${part.name}" is missing: nothing solid is left of it. Check its cutouts and its outline.`,
    });
  }

  const worldMap = resolveSpecWorldTransforms(spec, options?.localBoundsByPartId);
  const entries = spec.parts.filter((part) => !isEmpty(part)).map((part) => worldMap.get(part.id)!);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let printableCount = 0;
  let hardwareCount = 0;
  let fitsStandardBed = true;

  for (const entry of entries) {
    const { part, worldAabb } = entry;
    minX = Math.min(minX, worldAabb.min[0]);
    maxX = Math.max(maxX, worldAabb.max[0]);
    minY = Math.min(minY, worldAabb.min[1]);
    maxY = Math.max(maxY, worldAabb.max[1]);
    minZ = Math.min(minZ, worldAabb.min[2]);
    maxZ = Math.max(maxZ, worldAabb.max[2]);

    const fab = inferPartFabrication(part, spec.fabrication);
    if (fab === "3d-print") {
      printableCount += 1;
      const localBounds = options?.localBoundsByPartId?.get(part.id) ?? getPartLocalBounds(part);
      const lx = localBounds.max[0] - localBounds.min[0];
      const ly = localBounds.max[1] - localBounds.min[1];
      const lz = localBounds.max[2] - localBounds.min[2];
      const minDim = Math.min(lx, ly, lz);
      if (minDim < 1.2) {
        diagnostics.push({
          severity: "warning",
          code: "thin-wall",
          partIds: [part.id],
          message: `3D-printed part "${part.name}" has a ${minDim.toFixed(1)}mm section (<1.2mm minimum recommended for FDM).`,
        });
      }
      const dimsSorted = [lx, ly, lz].sort((a, b) => a - b);
      if (dimsSorted[2]! > 256 || dimsSorted[1]! > 256 || dimsSorted[0]! > 256) {
        fitsStandardBed = false;
        diagnostics.push({
          severity: "warning",
          code: "exceeds-bed",
          partIds: [part.id],
          message: `Printable part "${part.name}" (${lx.toFixed(0)}×${ly.toFixed(0)}×${lz.toFixed(0)}mm) exceeds a 256mm build plate.`,
        });
      }
    } else if (fab === "hardware") {
      hardwareCount += 1;
    }

    // Check cutouts intersect parent bounds
    if (part.cutouts && part.cutouts.length > 0) {
      const parentLocal = getPartLocalBounds(part);
      for (const cutout of part.cutouts) {
        if (cutout.op !== undefined && cutout.op !== "subtract") continue;
        const cutLocal: Aabb3 = {
          min: [-cutout.size[0] / 2, -cutout.size[1] / 2, -cutout.size[2] / 2],
          max: [cutout.size[0] / 2, cutout.size[1] / 2, cutout.size[2] / 2],
        };
        const instances = expandPatternInstances(cutout.pattern);
        const anyHits = instances.some((inst) => {
          const cutMat = mat4Multiply(
            mat4FromPosRotDeg(cutout.position, cutout.rotation ?? [0, 0, 0]),
            mat4FromPosRotDeg(inst.position, inst.rotation),
          );
          return aabbIntersects(parentLocal, transformAabb(cutMat, cutLocal), 0.1);
        });
        if (!anyHits) {
          diagnostics.push({
            severity: "warning",
            code: "cutout-misses-parent",
            partIds: [part.id],
            message: `A subtract cutout on "${part.name}" at [${cutout.position.join(", ")}] does not intersect its parent solid (remember cutout positions are local to the part).`,
          });
        }
      }
    }

    // Validate motion definitions
    if (part.motion) {
      const axisLen = Math.hypot(part.motion.axis[0], part.motion.axis[1], part.motion.axis[2]);
      if (axisLen < 0.001) {
        diagnostics.push({
          severity: "error",
          code: "invalid-motion",
          partIds: [part.id],
          message: `Motion axis on "${part.name}" cannot be [0, 0, 0].`,
        });
      }
      if (part.motion.type === "hinge") {
        if (Math.abs(part.motion.maxDeg - part.motion.minDeg) < 0.5) {
          diagnostics.push({
            severity: "warning",
            code: "invalid-motion",
            partIds: [part.id],
            message: `Hinge on "${part.name}" has zero angle range (${part.motion.minDeg}° to ${part.motion.maxDeg}°).`,
          });
        }
        const { pivot, pivotSpace } = part.motion;
        const parent = part.parentId === undefined ? undefined : worldMap.get(part.parentId);
        const [px, py, pz] = parent || pivotSpace === "local" ? part.position : [0, 0, 0];
        const pivotWorld = transformPoint(parent?.matrix ?? mat4Identity(), [
          px + pivot[0],
          py + pivot[1],
          pz + pivot[2],
        ]);
        const dx = Math.max(0, worldAabb.min[0] - pivotWorld[0], pivotWorld[0] - worldAabb.max[0]);
        const dy = Math.max(0, worldAabb.min[1] - pivotWorld[1], pivotWorld[1] - worldAabb.max[1]);
        const dz = Math.max(0, worldAabb.min[2] - pivotWorld[2], pivotWorld[2] - worldAabb.max[2]);
        const distFromBox = Math.hypot(dx, dy, dz);
        const span = Math.max(
          worldAabb.max[0] - worldAabb.min[0],
          worldAabb.max[1] - worldAabb.min[1],
          worldAabb.max[2] - worldAabb.min[2],
        );
        if (distFromBox > Math.max(25, span * 0.85)) {
          diagnostics.push({
            severity: "warning",
            code: "invalid-motion",
            partIds: [part.id],
            message: `Hinge pivot [${part.motion.pivot.join(", ")}] on "${part.name}" is ${distFromBox.toFixed(1)}mm outside the part bounds (check world vs local pivotSpace).`,
          });
        }
      }
      if (part.motion.triggers) {
        for (const trigger of part.motion.triggers) {
          if (!byId.has(trigger.targetPartId)) {
            diagnostics.push({
              severity: "warning",
              code: "missing-trigger-target",
              partIds: [part.id],
              message: `Motion trigger on "${part.name}" targets unknown part "${trigger.targetPartId}".`,
            });
          }
        }
      }
    }
  }

  if (Number.isFinite(minY)) {
    if (minY < -1.5) {
      diagnostics.push({
        severity: "warning",
        code: "below-floor",
        partIds: [],
        message: `Assembly extends ${Math.abs(minY).toFixed(1)}mm below y = 0. Shift Y positions up so the bottom rests at y = 0.`,
      });
    } else if (minY > 2.5) {
      diagnostics.push({
        severity: "warning",
        code: "floating-assembly",
        partIds: [],
        message: `Assembly floats ${minY.toFixed(1)}mm above y = 0. Rest the bottom of the object at y = 0.`,
      });
    }
  }

  // Connectivity check: flag floating/disconnected parts relative to largest connected group
  if (entries.length > 1) {
    const adjacency = entries.map(() => new Set<number>());
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const a = entries[i]!;
        const b = entries[j]!;
        const linkedByParent = a.part.parentId === b.part.id || b.part.parentId === a.part.id;
        if (linkedByParent || aabbIntersects(a.worldAabb, b.worldAabb, 2.0)) {
          adjacency[i]!.add(j);
          adjacency[j]!.add(i);
        }
      }
    }
    const visited = new Set<number>();
    const components: number[][] = [];
    for (let i = 0; i < entries.length; i += 1) {
      if (visited.has(i)) continue;
      const comp: number[] = [];
      const queue = [i];
      visited.add(i);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        for (const next of adjacency[cur]!) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      components.push(comp);
    }
    if (components.length > 1) {
      components.sort((a, b) => b.length - a.length);
      for (const detached of components.slice(1)) {
        const names = detached.map((idx) => entries[idx]!.part.name);
        const ids = detached.map((idx) => entries[idx]!.part.id);
        diagnostics.push({
          severity: "warning",
          code: "disconnected-part",
          partIds: ids,
          message: `Detached/floating part${ids.length > 1 ? "s" : ""}: ${names.join(", ")} (no contact with main assembly within 2mm).`,
        });
      }
    }
  }

  // Accidental solid overlap check (uses exact Manifold intersections when supplied)
  const overlaps = options?.exactOverlaps ?? computePartOverlaps(spec);
  for (const overlap of overlaps) {
    const [ox, oy, oz] = overlap.dims;
    diagnostics.push({
      severity: "warning",
      code: "part-overlap",
      partIds: overlap.partIds,
      message: `"${overlap.partNames[0]}" and "${overlap.partNames[1]}" overlap (${ox.toFixed(1)}×${oy.toFixed(1)}×${oz.toFixed(1)}mm); check clearance or cutouts.`,
    });
  }

  const widthMm = Number.isFinite(maxX - minX) ? Math.max(0, maxX - minX) : 0;
  const heightMm = Number.isFinite(maxY - minY) ? Math.max(0, maxY - minY) : 0;
  const depthMm = Number.isFinite(maxZ - minZ) ? Math.max(0, maxZ - minZ) : 0;
  const hasError = diagnostics.some((d) => d.severity === "error");

  return {
    ok: !hasError,
    parseError: null,
    spec,
    summary: {
      partCount: spec.parts.length,
      printableCount,
      hardwareCount,
      widthMm: Number(widthMm.toFixed(1)),
      heightMm: Number(heightMm.toFixed(1)),
      depthMm: Number(depthMm.toFixed(1)),
      minY: Number((Number.isFinite(minY) ? minY : 0).toFixed(1)),
      fitsStandardBed,
    },
    diagnostics,
  };
}

export function parseAndValidateBuild3DSpec(rawJson: string): Build3DValidationReport {
  const cleaned = cleanBuild3DJson(rawJson);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid JSON syntax.";
    return {
      ok: false,
      parseError: message,
      spec: null,
      summary: null,
      diagnostics: [
        {
          severity: "error",
          code: "parse-error",
          partIds: [],
          message: `JSON parse failed: ${message}`,
        },
      ],
    };
  }
  const spec = parseSpecObject(parsed);
  if (!spec) {
    return {
      ok: false,
      parseError: "JSON parsed, but missing a non-empty `parts` array.",
      spec: null,
      summary: null,
      diagnostics: [
        {
          severity: "error",
          code: "parse-error",
          partIds: [],
          message: "Spec must be a JSON object with a non-empty `parts` array.",
        },
      ],
    };
  }
  return { ...validateBuild3DSpec(spec), ignored: findIgnoredBuild3DFields(parsed) };
}

export function diffBuild3DSpecs(prev: Build3DSpec, next: Build3DSpec): Build3DSpecDiff {
  const prevById = new Map(prev.parts.map((part) => [part.id, part]));
  const nextById = new Map(next.parts.map((part) => [part.id, part]));
  const addedIds: string[] = [];
  const removedIds: string[] = [];
  const modifiedIds: string[] = [];
  const entries: Build3DPartDiff[] = [];
  let unchangedCount = 0;

  for (const part of next.parts) {
    const before = prevById.get(part.id);
    if (!before) {
      addedIds.push(part.id);
      entries.push({ id: part.id, name: part.name, status: "added", changes: ["Added part"] });
      continue;
    }
    const changes: string[] = [];
    if (before.shape !== part.shape) changes.push(`shape ${before.shape} -> ${part.shape}`);
    if (
      Math.abs(before.size[0] - part.size[0]) > 0.05 ||
      Math.abs(before.size[1] - part.size[1]) > 0.05 ||
      Math.abs(before.size[2] - part.size[2]) > 0.05
    ) {
      changes.push(
        `size ${before.size.map((n) => Math.round(n)).join("×")} -> ${part.size.map((n) => Math.round(n)).join("×")}mm`,
      );
    }
    if (
      Math.abs(before.position[0] - part.position[0]) > 0.05 ||
      Math.abs(before.position[1] - part.position[1]) > 0.05 ||
      Math.abs(before.position[2] - part.position[2]) > 0.05
    ) {
      changes.push("moved");
    }
    if (
      JSON.stringify(before.rotation ?? [0, 0, 0]) !== JSON.stringify(part.rotation ?? [0, 0, 0])
    ) {
      changes.push("rotated");
    }
    if (before.color.toLowerCase() !== part.color.toLowerCase()) {
      changes.push(`color ${before.color} -> ${part.color}`);
    }
    if (before.material !== part.material) {
      changes.push(`material ${before.material ?? "pla"} -> ${part.material ?? "pla"}`);
    }
    if (JSON.stringify(before.cutouts ?? []) !== JSON.stringify(part.cutouts ?? [])) {
      changes.push("cutouts updated");
    }
    if (JSON.stringify(before.motion ?? null) !== JSON.stringify(part.motion ?? null)) {
      changes.push("motion updated");
    }
    if (before.parentId !== part.parentId) {
      changes.push("hierarchy updated");
    }
    if (changes.length > 0) {
      modifiedIds.push(part.id);
      entries.push({ id: part.id, name: part.name, status: "modified", changes });
    } else {
      unchangedCount += 1;
    }
  }

  for (const part of prev.parts) {
    if (!nextById.has(part.id)) {
      removedIds.push(part.id);
      entries.push({ id: part.id, name: part.name, status: "removed", changes: ["Removed part"] });
    }
  }

  return { addedIds, removedIds, modifiedIds, unchangedCount, entries };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Generates a self-contained HTML contact-sheet renderer (2×2 multi-angle per-pixel Z-buffer
 * with real per-pixel CSG cutout carving and collision highlights) for headless inspection.
 */
export function renderBuild3DPreviewHtml(
  spec: Build3DSpec,
  report: Build3DValidationReport,
  appearance: "light" | "dark" = "light",
): string {
  const flaggedPartIds = Array.from(new Set(report.diagnostics.flatMap((d) => d.partIds)));
  const worldMap = resolveSpecWorldTransforms(spec);
  const overlaps = computePartOverlaps(spec);
  const serializedParts = spec.parts.map((part) => {
    const resolved = worldMap.get(part.id)!;
    return {
      id: part.id,
      name: part.name,
      shape: part.shape,
      size: part.size,
      cornerRadius: part.cornerRadius ?? Math.min(part.size[0], part.size[1]) * 0.14,
      innerRadius: part.innerRadius ?? part.size[0] * 0.25,
      points: part.points ?? null,
      holes: part.holes ?? null,
      profile: part.profile ?? null,
      centerXy: part.centerXy !== false,
      color: part.color,
      opacity:
        part.material === "glass" ? Math.min(part.opacity ?? 0.34, 0.34) : (part.opacity ?? 1),
      label: part.label ?? null,
      cutouts: (part.cutouts ?? []).map((c) => ({
        shape: c.shape,
        op: c.op ?? "subtract",
        size: c.size,
        cornerRadius: c.cornerRadius ?? Math.min(c.size[0], c.size[1]) * 0.18,
        position: c.position,
        rotation: c.rotation ?? [0, 0, 0],
        instances: expandPatternInstances(c.pattern),
      })),
      instances: expandPatternInstances(part.pattern),
      matrix: Array.from(resolved.matrix),
      flagged: flaggedPartIds.includes(part.id),
    };
  });

  const payloadJson = JSON.stringify({
    title: spec.title,
    appearance,
    parts: serializedParts,
    overlaps,
    summary: report.summary,
  }).replaceAll("</script", "<\\/script");

  const bg = appearance === "dark" ? "#0f1115" : "#f4f6f8";
  const card = appearance === "dark" ? "#171b22" : "#ffffff";
  const fg = appearance === "dark" ? "#eef2f6" : "#111827";
  const muted = appearance === "dark" ? "#94a3b8" : "#4b5563";
  const border = appearance === "dark" ? "#262c36" : "#d8dee6";
  const errors = report.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = report.diagnostics.filter((d) => d.severity === "warning").length;
  const summaryText = report.summary
    ? `${report.summary.partCount} parts (${report.summary.printableCount} printed) · ${report.summary.widthMm}×${report.summary.depthMm}×${report.summary.heightMm} mm · minY=${report.summary.minY}mm`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: ${bg}; color: ${fg}; font-family: Inter, system-ui, sans-serif; width: 880px; padding: 14px; }
  .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 12px; }
  .title { font-size: 15px; font-weight: 700; }
  .meta { font-size: 12px; color: ${muted}; }
  .badges { display: flex; gap: 6px; font-size: 11px; font-weight: 600; }
  .badge { padding: 3px 8px; border-radius: 999px; border: 1px solid ${border}; background: ${card}; }
  .badge.ok { color: #16a34a; }
  .badge.warn { color: #d97706; }
  .badge.err { color: #dc2626; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .cell { background: ${card}; border: 1px solid ${border}; border-radius: 10px; overflow: hidden; }
  .cell-label { font-size: 11px; font-weight: 600; color: ${muted}; padding: 6px 10px; border-bottom: 1px solid ${border}; display: flex; justify-content: space-between; }
  canvas { display: block; width: 420px; height: 280px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">${escapeHtml(spec.title)}</div>
      <div class="meta">${escapeHtml(summaryText)}</div>
    </div>
    <div class="badges">
      <span class="badge ${errors > 0 ? "err" : warnings > 0 ? "warn" : "ok"}">${errors > 0 ? `${errors} errors` : warnings > 0 ? `${warnings} warnings` : "Checks passed"}</span>
    </div>
  </div>
  <div class="grid">
    <div class="cell"><div class="cell-label"><span>Isometric (3/4 Front-Right)</span><span>+Y up · +Z front</span></div><canvas id="v0" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Front (+Z)</span><span>X horizontal · Y vertical</span></div><canvas id="v1" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Right Side (+X)</span><span>Z horizontal · Y vertical</span></div><canvas id="v2" width="420" height="280"></canvas></div>
    <div class="cell"><div class="cell-label"><span>Top (+Y)</span><span>X horizontal · Z depth</span></div><canvas id="v3" width="420" height="280"></canvas></div>
  </div>
<script>
const DATA = ${payloadJson};
const DEG = Math.PI / 180;

function hexToRgb(hex) {
  let c = (hex || "#8899aa").replace("#", "");
  if (c.length === 3) c = c[0]+c[0]+c[1]+c[1]+c[2]+c[2];
  const n = parseInt(c.slice(0, 6), 16) || 0x8899aa;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mulMat(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k*4+r] * b[c*4+k];
    o[c*4+r] = s;
  }
  return o;
}
function invRigidMat(m) {
  // Exact inverse for rigid rotation+translation matrix (R^T, -R^T * t)
  const r00=m[0], r10=m[1], r20=m[2], r01=m[4], r11=m[5], r21=m[6], r02=m[8], r12=m[9], r22=m[10];
  const tx=m[12], ty=m[13], tz=m[14];
  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00*tx + r10*ty + r20*tz),
    -(r01*tx + r11*ty + r21*tz),
    -(r02*tx + r12*ty + r22*tz),
    1
  ];
}
function posRotMat(pos, rot) {
  const rx = (rot[0]||0)*DEG, ry = (rot[1]||0)*DEG, rz = (rot[2]||0)*DEG;
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    cy*cz, cx*sz + cz*sx*sy, sx*sz - cx*cz*sy, 0,
    -cy*sz, cx*cz - sx*sy*sz, cz*sx + cx*sy*sz, 0,
    sy, -cy*sx, cx*cy, 0,
    pos[0]||0, pos[1]||0, pos[2]||0, 1
  ];
}
function xform(m, p) {
  return [
    m[0]*p[0] + m[4]*p[1] + m[8]*p[2] + m[12],
    m[1]*p[0] + m[5]*p[1] + m[9]*p[2] + m[13],
    m[2]*p[0] + m[6]*p[1] + m[10]*p[2] + m[14],
  ];
}
function boxTris(w, h, d) {
  const x = w/2, y = h/2, z = d/2;
  const v = [[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z],[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]];
  const q = [[4,5,6,7],[1,0,3,2],[0,4,7,3],[5,1,2,6],[3,7,6,2],[0,1,5,4]];
  const out = [];
  for (const [a,b,c,e] of q) { out.push([v[a],v[b],v[c]], [v[a],v[c],v[e]]); }
  return out;
}
function roundedRectPts(w, h, r) {
  const hw = w/2, hh = h/2, rr = Math.min(Math.max(0, r), hw*0.95, hh*0.95);
  if (rr < 0.2) return [[-hw,-hh],[hw,-hh],[hw,hh],[-hw,hh]];
  const corners = [[hw-rr,-hh+rr,-Math.PI/2,0],[hw-rr,hh-rr,0,Math.PI/2],[-hw+rr,hh-rr,Math.PI/2,Math.PI],[-hw+rr,-hh+rr,Math.PI,Math.PI*1.5]];
  const pts = [];
  for (const [cx,cy,a0,a1] of corners) {
    for (let i = 0; i <= 4; i++) {
      const a = a0 + (a1-a0)*(i/4);
      pts.push([cx + Math.cos(a)*rr, cy + Math.sin(a)*rr]);
    }
  }
  return pts;
}
function cylTris(rTop, rBot, h, segs, axisZ) {
  const out = [], hh = h/2;
  const pt = (r, a, y) => axisZ ? [Math.cos(a)*r, Math.sin(a)*r, y] : [Math.cos(a)*r, y, Math.sin(a)*r];
  for (let i = 0; i < segs; i++) {
    const a0 = (i/segs)*Math.PI*2, a1 = ((i+1)/segs)*Math.PI*2;
    const t0 = pt(rTop, a0, hh), t1 = pt(rTop, a1, hh), b0 = pt(rBot, a0, -hh), b1 = pt(rBot, a1, -hh);
    out.push([b0,b1,t1],[b0,t1,t0]);
    if (rTop > 0.01) out.push([axisZ?[0,0,hh]:[0,hh,0], t0, t1]);
    if (rBot > 0.01) out.push([axisZ?[0,0,-hh]:[0,-hh,0], b1, b0]);
  }
  return out;
}
function extrudeTris(pts, depth, centerXy) {
  let minX=1e9, maxX=-1e9, minY=1e9, maxY=-1e9;
  for (const [x,y] of pts) { minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y); }
  const cx = centerXy ? (minX+maxX)/2 : 0, cy = centerXy ? (minY+maxY)/2 : 0;
  const norm = pts.map(([x,y]) => [x-cx, y-cy]);
  const hd = depth/2, out = [], n = norm.length;
  for (let i = 0; i < n; i++) {
    const p0 = norm[i], p1 = norm[(i+1)%n];
    out.push([[p0[0],p0[1],-hd],[p1[0],p1[1],-hd],[p1[0],p1[1],hd]]);
    out.push([[p0[0],p0[1],-hd],[p1[0],p1[1],hd],[p0[0],p0[1],hd]]);
  }
  let ax=0, ay=0;
  for (const [x,y] of norm) { ax+=x; ay+=y; }
  ax/=n; ay/=n;
  for (let i = 0; i < n; i++) {
    const p0 = norm[i], p1 = norm[(i+1)%n];
    out.push([[ax,ay,hd],[p0[0],p0[1],hd],[p1[0],p1[1],hd]]);
    out.push([[ax,ay,-hd],[p1[0],p1[1],-hd],[p0[0],p0[1],-hd]]);
  }
  return out;
}
function partTris(p) {
  const [w,h,d] = p.size;
  if (p.shape === "rounded-rect") return extrudeTris(roundedRectPts(w, h, p.cornerRadius), d, true);
  if (p.shape === "cylinder" || p.shape === "capsule") return cylTris(w/2, w/2, h, 22, false);
  if (p.shape === "cone") return cylTris(0, w/2, h, 22, false);
  if (p.shape === "tube") return cylTris(w/2, w/2, d, 24, true);
  if (p.shape === "sphere") {
    const r = Math.max(w,h,d)/2, out = [], rings = 8, segs = 14;
    for (let i = 0; i < rings; i++) {
      const p0 = (i/rings)*Math.PI, p1 = ((i+1)/rings)*Math.PI;
      for (let j = 0; j < segs; j++) {
        const t0 = (j/segs)*Math.PI*2, t1 = ((j+1)/segs)*Math.PI*2;
        const s = (ph, th) => [r*Math.sin(ph)*Math.cos(th), r*Math.cos(ph), r*Math.sin(ph)*Math.sin(th)];
        out.push([s(p0,t0),s(p1,t0),s(p1,t1)],[s(p0,t0),s(p1,t1),s(p0,t1)]);
      }
    }
    return out;
  }
  if (p.shape === "extrude" && p.points && p.points.length >= 3) return extrudeTris(p.points, d, p.centerXy);
  if (p.shape === "wedge") return extrudeTris([[-w/2,-h/2],[w/2,-h/2],[-w/2,h/2]], d, false);
  if (p.shape === "lathe" && p.profile && p.profile.length >= 2) {
    const segs = 20, out = [];
    let minY=1e9, maxY=-1e9;
    for (const [,y] of p.profile) { minY=Math.min(minY,y); maxY=Math.max(maxY,y); }
    const cy = (minY+maxY)/2;
    for (let k = 0; k < p.profile.length - 1; k++) {
      const [r0, y0] = p.profile[k], [r1, y1] = p.profile[k+1];
      for (let i = 0; i < segs; i++) {
        const a0 = (i/segs)*Math.PI*2, a1 = ((i+1)/segs)*Math.PI*2;
        const v00 = [r0*Math.cos(a0), y0-cy, r0*Math.sin(a0)];
        const v10 = [r0*Math.cos(a1), y0-cy, r0*Math.sin(a1)];
        const v01 = [r1*Math.cos(a0), y1-cy, r1*Math.sin(a0)];
        const v11 = [r1*Math.cos(a1), y1-cy, r1*Math.sin(a1)];
        out.push([v00,v10,v11],[v00,v11,v01]);
      }
    }
    return out;
  }
  return boxTris(w, h, d);
}
function pointInPoly2D(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi)) inside = !inside;
  }
  return inside;
}
function pointInsideCutout(lp, cut) {
  const q = xform(cut.invLocal, lp);
  const [w,h,d] = cut.size;
  if (cut.shape === "cylinder") {
    return Math.abs(q[1]) <= h/2 + 0.05 && (q[0]*q[0] + q[2]*q[2]) <= (w/2)*(w/2);
  }
  if (cut.shape === "sphere") {
    const r = Math.max(w,h,d)/2;
    return q[0]*q[0] + q[1]*q[1] + q[2]*q[2] <= r*r;
  }
  return Math.abs(q[0]) <= w/2 - 0.02 && Math.abs(q[1]) <= h/2 - 0.02 && Math.abs(q[2]) <= d/2 - 0.02;
}
function pointInsidePartBounds(lp, p) {
  const [w,h,d] = p.size;
  if (p.shape === "tube") {
    const r2 = lp[0]*lp[0] + lp[1]*lp[1];
    return Math.abs(lp[2]) <= d/2 + 0.08 && r2 <= (w/2 + 0.08)*(w/2 + 0.08) && r2 >= Math.max(0, p.innerRadius - 0.08)*(p.innerRadius - 0.08);
  }
  return Math.abs(lp[0]) <= w/2 + 0.08 && Math.abs(lp[1]) <= h/2 + 0.08 && Math.abs(lp[2]) <= d/2 + 0.08;
}

const opaqueTris = [];
const alphaTris = [];
let minX=1e9, minY=1e9, minZ=1e9, maxX=-1e9, maxY=-1e9, maxZ=-1e9;

for (const part of DATA.parts) {
  const baseTris = partTris(part);
  const rgb = hexToRgb(part.color);
  const subCuts = [];
  for (const cut of part.cutouts) {
    if (cut.op !== "subtract") continue;
    for (const ci of cut.instances) {
      const localMat = mulMat(posRotMat(cut.position, cut.rotation), posRotMat(ci.position, ci.rotation));
      subCuts.push({ shape: cut.shape, size: cut.size, localMat, invLocal: invRigidMat(localMat) });
    }
  }
  const hasBore = part.shape === "tube" && part.innerRadius > 0.1;
  const holes = part.holes || null;

  for (const inst of part.instances) {
    const m = mulMat(part.matrix, posRotMat(inst.position, inst.rotation));
    const clipCtx = (subCuts.length > 0 || hasBore || holes)
      ? { invWorld: invRigidMat(m), subCuts, hasBore, innerR2: part.innerRadius*part.innerRadius, holes }
      : null;
    const targetList = part.opacity < 0.95 ? alphaTris : opaqueTris;

    for (const tri of baseTris) {
      const a = xform(m, tri[0]), b = xform(m, tri[1]), c = xform(m, tri[2]);
      for (const v of [a,b,c]) {
        if (v[0]<minX) minX=v[0]; if (v[1]<minY) minY=v[1]; if (v[2]<minZ) minZ=v[2];
        if (v[0]>maxX) maxX=v[0]; if (v[1]>maxY) maxY=v[1]; if (v[2]>maxZ) maxZ=v[2];
      }
      targetList.push({ a, b, c, rgb, opacity: part.opacity, clipCtx, parentClip: null, darken: 1 });
    }

    // Add carved interior cavity walls for subtract cutouts so hollow bays show depth
    for (const cut of subCuts) {
      const cutTris = cut.shape === "cylinder"
        ? cylTris(cut.size[0]/2, cut.size[0]/2, cut.size[1], 16, false)
        : boxTris(cut.size[0], cut.size[1], cut.size[2]);
      const cm = mulMat(m, cut.localMat);
      for (const tri of cutTris) {
        // Flip winding for inner wall shading
        const a = xform(cm, tri[0]), b = xform(cm, tri[2]), c = xform(cm, tri[1]);
        opaqueTris.push({
          a, b, c, rgb, opacity: 1,
          clipCtx: null,
          parentClip: { invWorld: invRigidMat(m), part, selfCut: cut, otherCuts: subCuts },
          darken: 0.72
        });
      }
    }
  }
}

const cx = isFinite(minX) ? (minX+maxX)/2 : 0;
const cy = isFinite(minY) ? (minY+maxY)/2 : 0;
const cz = isFinite(minZ) ? (minZ+maxZ)/2 : 0;
const span = Math.max(20, maxX-minX, maxY-minY, maxZ-minZ);

const VIEWS = [
  { id: "v0", yaw: -35*DEG, pitch: 22*DEG },
  { id: "v1", yaw: 0, pitch: 0 },
  { id: "v2", yaw: -90*DEG, pitch: 0 },
  { id: "v3", yaw: 0, pitch: 89.5*DEG },
];

function project(v, yaw, pitch, scale, w, h) {
  const x0 = v[0] - cx, y0 = v[1] - cy, z0 = v[2] - cz;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const x1 = x0 * cyaw - z0 * syaw;
  const z1 = x0 * syaw + z0 * cyaw;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const y2 = y0 * cp - z1 * sp;
  const z2 = y0 * sp + z1 * cp;
  return [w/2 + x1 * scale, h/2 - y2 * scale, z2];
}

function rasterizeTri(imgData, zbuf, W, H, t, pa, pb, pc, shade) {
  const minPx = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0])));
  const maxPx = Math.min(W - 1, Math.ceil(Math.max(pa[0], pb[0], pc[0])));
  const minPy = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1])));
  const maxPy = Math.min(H - 1, Math.ceil(Math.max(pa[1], pb[1], pc[1])));
  const area = (pb[0]-pa[0])*(pc[1]-pa[1]) - (pc[0]-pa[0])*(pb[1]-pa[1]);
  if (Math.abs(area) < 0.01) return;
  const invArea = 1 / area;
  const r = Math.min(255, Math.round(t.rgb[0] * shade * t.darken));
  const g = Math.min(255, Math.round(t.rgb[1] * shade * t.darken));
  const b = Math.min(255, Math.round(t.rgb[2] * shade * t.darken));
  const alpha = t.opacity;
  const needWorld = t.clipCtx !== null || t.parentClip !== null;

  for (let py = minPy; py <= maxPy; py++) {
    const sy = py + 0.5;
    for (let px = minPx; px <= maxPx; px++) {
      const sx = px + 0.5;
      const w0 = ((pb[0]-sx)*(pc[1]-sy) - (pc[0]-sx)*(pb[1]-sy)) * invArea;
      const w1 = ((pc[0]-sx)*(pa[1]-sy) - (pa[0]-sx)*(pc[1]-sy)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.001 || w1 < -0.001 || w2 < -0.001) continue;
      const z = w0*pa[2] + w1*pb[2] + w2*pc[2];
      const idx = py * W + px;
      if (z <= zbuf[idx]) continue;

      if (needWorld) {
        const wp = [
          w0*t.a[0] + w1*t.b[0] + w2*t.c[0],
          w0*t.a[1] + w1*t.b[1] + w2*t.c[1],
          w0*t.a[2] + w1*t.b[2] + w2*t.c[2],
        ];
        if (t.clipCtx) {
          const lp = xform(t.clipCtx.invWorld, wp);
          if (t.clipCtx.hasBore && (lp[0]*lp[0] + lp[1]*lp[1]) < t.clipCtx.innerR2) continue;
          let cut = false;
          for (const c of t.clipCtx.subCuts) {
            if (pointInsideCutout(lp, c)) { cut = true; break; }
          }
          if (cut) continue;
          if (t.clipCtx.holes) {
            for (const h of t.clipCtx.holes) {
              if (pointInPoly2D(lp[0], lp[1], h)) { cut = true; break; }
            }
            if (cut) continue;
          }
        } else if (t.parentClip) {
          const lp = xform(t.parentClip.invWorld, wp);
          if (!pointInsidePartBounds(lp, t.parentClip.part)) continue;
          let cutByOther = false;
          for (const oc of t.parentClip.otherCuts) {
            if (oc !== t.parentClip.selfCut && pointInsideCutout(lp, oc)) { cutByOther = true; break; }
          }
          if (cutByOther) continue;
        }
      }

      const pIdx = idx * 4;
      if (alpha >= 0.99) {
        zbuf[idx] = z;
        imgData[pIdx] = r; imgData[pIdx+1] = g; imgData[pIdx+2] = b; imgData[pIdx+3] = 255;
      } else {
        const inv = 1 - alpha;
        imgData[pIdx] = Math.round(r * alpha + imgData[pIdx] * inv);
        imgData[pIdx+1] = Math.round(g * alpha + imgData[pIdx+1] * inv);
        imgData[pIdx+2] = Math.round(b * alpha + imgData[pIdx+2] * inv);
        imgData[pIdx+3] = 255;
      }
    }
  }
}

for (const view of VIEWS) {
  const canvas = document.getElementById(view.id);
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = DATA.appearance === "dark" ? "#11151b" : "#f8fafc";
  ctx.fillRect(0, 0, W, H);
  const scale = (Math.min(W, H) * 0.74) / span;

  // Draw millimeter ground grid on y=0
  ctx.strokeStyle = DATA.appearance === "dark" ? "rgba(255,255,255,0.07)" : "rgba(15,23,42,0.08)";
  ctx.lineWidth = 1;
  const step = Math.max(10, Math.pow(10, Math.floor(Math.log10(span / 4))));
  const half = Math.ceil(span / step) * step;
  for (let g = -half; g <= half; g += step) {
    const p1 = project([cx + g, 0, cz - half], view.yaw, view.pitch, scale, W, H);
    const p2 = project([cx + g, 0, cz + half], view.yaw, view.pitch, scale, W, H);
    ctx.beginPath(); ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
    const p3 = project([cx - half, 0, cz + g], view.yaw, view.pitch, scale, W, H);
    const p4 = project([cx + half, 0, cz + g], view.yaw, view.pitch, scale, W, H);
    ctx.beginPath(); ctx.moveTo(p3[0], p3[1]); ctx.lineTo(p4[0], p4[1]); ctx.stroke();
  }

  const image = ctx.getImageData(0, 0, W, H);
  const zbuf = new Float32Array(W * H).fill(-1e9);

  const drawPass = (list) => {
    for (const t of list) {
      const pa = project(t.a, view.yaw, view.pitch, scale, W, H);
      const pb = project(t.b, view.yaw, view.pitch, scale, W, H);
      const pc = project(t.c, view.yaw, view.pitch, scale, W, H);
      const ux = t.b[0]-t.a[0], uy = t.b[1]-t.a[1], uz = t.b[2]-t.a[2];
      const vx = t.c[0]-t.a[0], vy = t.c[1]-t.a[1], vz = t.c[2]-t.a[2];
      let nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const shade = 0.44 + 0.56 * Math.max(0, Math.abs(nx*0.38 + ny*0.74 + nz*0.55));
      rasterizeTri(image.data, zbuf, W, H, t, pa, pb, pc, shade);
    }
  };
  drawPass(opaqueTris);
  drawPass(alphaTris);
  ctx.putImageData(image, 0, 0);

  // Overlay crimson boxes around detected part collisions
  if (DATA.overlaps && DATA.overlaps.length > 0) {
    ctx.strokeStyle = "rgba(239, 68, 68, 0.9)";
    ctx.lineWidth = 1.6;
    for (const ov of DATA.overlaps) {
      const [x0,y0,z0] = ov.min, [x1,y1,z1] = ov.max;
      const corners = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]].map(p => project(p, view.yaw, view.pitch, scale, W, H));
      for (const [i,j] of [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]]) {
        ctx.beginPath(); ctx.moveTo(corners[i][0], corners[i][1]); ctx.lineTo(corners[j][0], corners[j][1]); ctx.stroke();
      }
    }
  }
}
</script>
</body>
</html>`;
}
