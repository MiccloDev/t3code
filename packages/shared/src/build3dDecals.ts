import type { Aabb3, Build3DDisplaySpec, Build3DLabelFace, Build3DPart } from "./build3d.ts";

type Vec3 = readonly [number, number, number];

/** A flat picture on a part, in the part's own coordinates. */
export interface Build3DDecalArea {
  readonly center: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly width: number;
  readonly height: number;
}

const FACES: Readonly<Record<Build3DLabelFace, { readonly right: Vec3; readonly up: Vec3 }>> = {
  front: { right: [1, 0, 0], up: [0, 1, 0] },
  back: { right: [-1, 0, 0], up: [0, 1, 0] },
  right: { right: [0, 0, -1], up: [0, 1, 0] },
  left: { right: [0, 0, 1], up: [0, 1, 0] },
  top: { right: [1, 0, 0], up: [0, 0, -1] },
};

const DECAL_GAP_MM = 0.15;

/** Where a part's screen goes, or its label when that is `labelAspect` times as wide as high. */
export function placeBuild3DDecal(
  part: Build3DPart,
  bounds: Aabb3,
  labelAspect?: number,
): Build3DDecalArea {
  const isLabel = labelAspect !== undefined;
  const face = (isLabel ? undefined : part.display?.face) ?? part.labelFace ?? "front";
  const { right, up } = FACES[face];
  const size = bounds.max.map((max, axis) => max - bounds.min[axis]!);
  const middle = bounds.max.map((max, axis) => (max + bounds.min[axis]!) / 2);
  const along = (direction: Vec3) =>
    Math.max(1, Math.abs(direction.reduce((sum, item, axis) => sum + item * size[axis]!, 0)));
  const out: Vec3 = [
    right[1] * up[2] - right[2] * up[1],
    right[2] * up[0] - right[0] * up[2],
    right[0] * up[1] - right[1] * up[0],
  ];
  const [faceWidth, faceHeight] = [along(right), along(up)];
  let width = faceWidth * (isLabel ? 0.82 : 0.93);
  let height = faceHeight * 0.9;
  let raise = 0;
  if (isLabel) {
    height = Math.min(width / labelAspect, faceHeight * (faceHeight > 40 ? 0.22 : 0.72));
    width = height * labelAspect;
    // On the front of a large body, a name belongs near the bottom.
    if (face === "front" && faceHeight > 55) raise = -faceHeight * 0.34;
  }
  const lift = along(out) / 2 + DECAL_GAP_MM;
  const center = middle.map((item, axis) => item + out[axis]! * lift + up[axis]! * raise);
  return { center: [center[0]!, center[1]!, center[2]!], right, up, width, height };
}

/** One thing to paint on a screen, in pixels from its top left corner. */
export type DisplayMark =
  | {
      readonly type: "text";
      readonly text: string;
      readonly x: number;
      /** The middle of the line. */
      readonly y: number;
      readonly size: number;
      readonly maxWidth: number;
      readonly color: string;
      readonly glow: boolean;
    }
  | {
      readonly type: "bar";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: string;
    };

/** Text is painted bold in a monospace font, so that its width is known here. */
export const DISPLAY_FONT = "ui-monospace, Consolas, Menlo, monospace";
export const DISPLAY_BACKGROUND = "#070a0f";
const LETTER_WIDTH = 0.6;
const DEFAULT_ACCENT = "#8fe3ff";
const FM_BAND = [87.5, 108] as const;

const withAlpha = (hex: string, alpha: number) => {
  const digits = hex.slice(1);
  const full = digits.length < 6 ? digits.slice(0, 3).replaceAll(/./g, "$&$&") : digits.slice(0, 6);
  return `#${full}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
};

/** What a screen shows once a dial that it follows has moved it by `turn`. */
function turnedValue(display: Build3DDisplaySpec, turn: number): string | undefined {
  const match = /^(-?\d+(?:\.(\d+))?)(.*)$/.exec(display.value ?? "");
  if (!match || Math.abs(turn) < 0.001) return display.value;
  const start = Number(match[1]);
  const unit = match[3] ?? "";
  const tunes = display.kind === "dial-scale" && start >= FM_BAND[0] && start <= FM_BAND[1];
  const [least, most, reach] = tunes
    ? [...FM_BAND, 6.4]
    : unit.trim().startsWith("%")
      ? [0, 100, 100]
      : [-Infinity, Infinity, Math.max(1, Math.abs(start) * 0.5)];
  const value = Math.min(most, Math.max(least, start + turn * reach));
  return `${value.toFixed(match[2]?.length ?? 0)}${unit}`;
}

/**
 * Lays out a screen of any shape. Each thing a build gives it has a row of its own, and nothing is
 * shown that the build did not give.
 */
export function layOutBuild3DDisplay(
  display: Build3DDisplaySpec,
  size: { readonly width: number; readonly height: number },
  turn = 0,
): ReadonlyArray<DisplayMark> {
  const accent = display.accentColor ?? DEFAULT_ACCENT;
  const dim = withAlpha(accent, 0.72);
  const faint = withAlpha(accent, 0.24);
  const value = turnedValue(display, turn);
  const pad = Math.min(size.width, size.height) * 0.1;
  const marks: DisplayMark[] = [];

  interface Area {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }
  interface Row {
    readonly share: number;
    readonly draw: (area: Area) => void;
  }
  const textRow = (text: string, share: number, color: string, glow = false): Row => ({
    share,
    draw: ({ x, y, width, height }) =>
      marks.push({
        type: "text",
        text,
        x,
        y: y + height / 2,
        size: Math.min(height * 0.86, width / (text.length * LETTER_WIDTH)),
        maxWidth: width,
        color,
        glow,
      }),
  });
  const bar = (area: Area, color: string) => marks.push({ type: "bar", ...area, color });

  const spectrumRow = (levels: ReadonlyArray<number>): Row => ({
    share: 1.8,
    draw: ({ x, y, width, height }) => {
      const step = width / levels.length;
      for (const [index, level] of levels.entries()) {
        const tall = Math.max(0.05, level) * height;
        const area = { x: x + index * step, y: y + height - tall, width: step * 0.7, height: tall };
        bar(area, accent);
      }
    },
  });
  const levelRow = (level: number): Row => ({
    share: 0.8,
    draw: ({ x, y, width, height }) => {
      const count = Math.max(8, Math.round(width / (height * 0.7)));
      const step = width / count;
      for (let index = 0; index < count; index += 1) {
        const at = index / count;
        const lit = at > 0.86 ? "#ff5a3c" : at > 0.68 ? "#ffc13c" : accent;
        const area = { x: x + index * step, y: y + height * 0.15, width: step * 0.74 };
        bar({ ...area, height: height * 0.7 }, at < level ? lit : faint);
      }
    },
  });
  const scaleRow: Row = {
    share: 1.2,
    draw: ({ x, y, width, height }) => {
      const thin = Math.max(1, size.height * 0.012);
      for (let index = 0; index <= 28; index += 1) {
        const tall = height * (index % 7 === 0 ? 0.72 : 0.36);
        const area = { x: x + (index / 28) * width - thin / 2, y: y + height - tall };
        bar(
          { ...area, width: thin, height: tall },
          index % 7 === 0 ? accent : withAlpha(accent, 0.45),
        );
      }
      const station = Number.parseFloat(value ?? "");
      const [from, to] = FM_BAND;
      const at =
        station >= from && station <= to ? (station - from) / (to - from) : 0.5 + turn * 0.4;
      const needle = Math.min(0.98, Math.max(0.02, at));
      bar({ x: x + needle * width - thin * 1.5, y, width: thin * 3, height }, "#ff7a2f");
    },
  };

  const captions = [
    ...(display.title ? [textRow(display.title.toUpperCase(), 0.9, dim)] : []),
    ...(display.subtitle ? [textRow(display.subtitle, 0.9, dim)] : []),
  ];
  const levels = display.bars ?? (display.kind === "vu-meter" ? [0.78, 0.64] : []);
  const readings = [
    ...(value ? [textRow(value, 2.4, accent, true)] : []),
    ...(display.kind === "dial-scale" ? [scaleRow] : []),
    ...(display.kind === "vu-meter" && levels.length <= 2
      ? levels.map(levelRow)
      : levels.length > 0
        ? [spectrumRow(levels)]
        : []),
  ];
  const stack = (rows: ReadonlyArray<Row>, area: Area) => {
    const shares = rows.reduce((sum, { share }) => sum + share, 0);
    let y = area.y;
    for (const row of rows) {
      const height = (area.height * row.share) / shares;
      row.draw({ ...area, y, height: height * 0.92 });
      y += height;
    }
  };

  const whole = { x: pad, y: pad, width: size.width - pad * 2, height: size.height - pad * 2 };
  // A long strip has room beside the reading, but not above it.
  const isStrip = size.width > size.height * 3 && captions.length > 0 && readings.length > 0;
  if (isStrip) {
    const captionWidth = whole.width * 0.36;
    stack(captions, { ...whole, width: captionWidth - pad });
    stack(readings, { ...whole, x: pad + captionWidth, width: whole.width - captionWidth });
  } else {
    stack([...captions.slice(0, 1), ...readings, ...captions.slice(1)], whole);
  }
  const [only] = marks;
  if (marks.length === 1 && only?.type === "text") {
    const textWidth = Math.min(only.maxWidth, only.text.length * LETTER_WIDTH * only.size);
    return [{ ...only, x: (size.width - textWidth) / 2 }];
  }
  return marks;
}
