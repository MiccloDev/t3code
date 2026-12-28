import { motionAtRest } from "@t3tools/shared/build3d";
import type { Build3DDisplaySpec, Build3DPart, Build3DSpec } from "./build3dSchema";

/** What someone has done to a model in Try it. */
export interface Build3DMotionState {
  /** How far along its motion a part is, for each that is not where it is drawn. */
  readonly values: Readonly<Record<string, number>>;
  readonly spinningIds: ReadonlySet<string>;
  /** Parts whose light or screen is off. */
  readonly unlitIds: ReadonlySet<string>;
  /** How many pages on from its first each screen is. */
  readonly pageTurns: Readonly<Record<string, number>>;
}

export const UNTOUCHED: Build3DMotionState = {
  values: {},
  spinningIds: new Set(),
  unlitIds: new Set(),
  pageTurns: {},
};

const restOf = ({ motion }: Build3DPart) => (motion ? motionAtRest(motion) : 0);

/** Whether a part is a button, which moves only while it is held down. */
export const springsBack = ({ motion }: Build3DPart): boolean =>
  motion?.type === "slide" && motion.springBack !== false;

/** The end of a motion that takes a part furthest from where it is drawn. */
const farEndOf = (part: Build3DPart) => (restOf(part) > 0.5 ? 0 : 1);

export const motionValueOf = (part: Build3DPart, values: Build3DMotionState["values"]): number =>
  values[part.id] ?? restOf(part);

/** Where a part is while the model shows its motion: there and back, `share` of the way. */
export const playedMotionValueOf = (part: Build3DPart, share: number): number =>
  restOf(part) + (farEndOf(part) - restOf(part)) * share;

/** How many degrees a part turns as its value goes from 0 to 1. */
const turnOf = ({ motion }: Build3DPart) => {
  if (motion?.type === "hinge") return motion.maxDeg - motion.minDeg;
  return motion?.type === "spin" ? 360 : 0;
};

const partsById = (spec: Build3DSpec) => new Map(spec.parts.map((part) => [part.id, part]));

const pageCountAfterFirst = (part: Build3DPart | undefined) => part?.display?.pages?.length ?? 0;

/** Whether a part keeps the place it is moved to, such as a dial, a switch or a door. */
const staysPut = (part: Build3DPart) =>
  part.motion !== undefined && part.motion.type !== "spin" && !springsBack(part);

/** How far a part is from its rest, where its far end is 1. */
const reachOf = (part: Build3DPart, value: number) =>
  (value - restOf(part)) / (farEndOf(part) - restOf(part));

/** What a screen shows this many pages on from its first. After the last comes the first again. */
export function displayAfter(display: Build3DDisplaySpec, pageTurns = 0): Build3DDisplaySpec {
  const { kind, face, pages = [] } = display;
  const count = pages.length + 1;
  const page = pages[(((pageTurns % count) + count) % count) - 1];
  return page ? { ...page, kind, face } : display;
}

const triggersOf = ({ motion }: Build3DPart) => motion?.triggers ?? [];

/** The controls of a model for each kind of motion, first those that make something else happen. */
export function controlsByKind(spec: Build3DSpec): ReadonlyArray<ReadonlyArray<Build3DPart>> {
  const moving = spec.parts.filter(({ motion }) => motion);
  const followerIds = new Set(
    moving
      .flatMap(triggersOf)
      .filter(({ mode }) => mode === "follow")
      .map(({ targetPartId }) => targetPartId),
  );
  const doesWork = (part: Build3DPart) => triggersOf(part).length > 0;
  const others = moving.filter((part) => !doesWork(part) && !followerIds.has(part.id));
  const kinds = new Map<string | undefined, Build3DPart[]>();
  for (const part of [...moving.filter(doesWork), ...others]) {
    const kind = springsBack(part) ? "press" : part.motion?.type;
    kinds.set(kind, [...(kinds.get(kind) ?? []), part]);
  }
  return [...kinds.values()];
}

/** Moves a part, and with it every part that follows it. */
export function movePart(
  spec: Build3DSpec,
  state: Build3DMotionState,
  partId: string,
  value: number,
): Build3DMotionState {
  const parts = partsById(spec);
  const moved = new Map<string, number>();
  const pageTurns = { ...state.pageTurns };
  const move = (part: Build3DPart, to: number) => {
    moved.set(part.id, to);
    for (const { mode, targetPartId, ratio = 1 } of triggersOf(part)) {
      const target = parts.get(targetPartId);
      // A dial picks the page by where it points. A button turns to the next one, in `tapPart`.
      if (mode === "next" && staysPut(part)) {
        pageTurns[targetPartId] = Math.round(reachOf(part, to) * pageCountAfterFirst(target));
      }
      if (mode !== "follow" || !target || moved.has(targetPartId)) continue;
      // Between parts that turn, a ratio is one of angles, as it is for gears.
      const scale = turnOf(part) && turnOf(target) ? turnOf(part) / turnOf(target) : 1;
      move(target, restOf(target) + (to - restOf(part)) * ratio * scale);
    }
  };
  const part = parts.get(partId);
  if (part) move(part, value);
  return { ...state, pageTurns, values: { ...state.values, ...Object.fromEntries(moved) } };
}

export const releasePart = (spec: Build3DSpec, state: Build3DMotionState, partId: string) => {
  const part = partsById(spec).get(partId);
  return part ? movePart(spec, state, partId, restOf(part)) : state;
};

function withToggled(ids: ReadonlySet<string>, id: string, isIn = !ids.has(id)) {
  const next = new Set(ids);
  if (isIn) next.add(id);
  else next.delete(id);
  return next;
}

/** Works a part the way a tap does, along with what its triggers do to others. */
export function tapPart(
  spec: Build3DSpec,
  state: Build3DMotionState,
  partId: string,
): {
  readonly state: Build3DMotionState;
  /** Buttons that spring back once let go. */
  readonly pressedIds: ReadonlyArray<string>;
  readonly stopsMotion: boolean;
} {
  const parts = partsById(spec);
  const tapped = new Set<string>();
  const pressedIds: string[] = [];
  let next = state;
  let stopsMotion = false;
  const toggleSpin = (id: string, isSpinning?: boolean) => {
    next = { ...next, spinningIds: withToggled(next.spinningIds, id, isSpinning) };
  };
  const toggleLight = (id: string) => {
    next = { ...next, unlitIds: withToggled(next.unlitIds, id) };
  };
  const turnPage = (id: string) => {
    next = { ...next, pageTurns: { ...next.pageTurns, [id]: (next.pageTurns[id] ?? 0) + 1 } };
  };

  const tap = (id: string) => {
    const part = parts.get(id);
    if (!part || tapped.has(id)) return;
    tapped.add(id);
    const { motion } = part;
    if (!motion) {
      if (part.display?.pages) turnPage(id);
      else toggleLight(id);
      return;
    }
    // Before the rest: a dial that this works has the last word on what its screen shows.
    for (const { mode, targetPartId } of triggersOf(part)) {
      if (mode === "next" && !staysPut(part)) turnPage(targetPartId);
    }
    if (motion.type === "spin") {
      toggleSpin(id);
    } else if (springsBack(part)) {
      pressedIds.push(id);
      next = movePart(spec, next, id, 1);
    } else {
      // From end to end, or by one page.
      const steps = triggersOf(part).reduce(
        (most, { mode, targetPartId }) =>
          mode === "next" ? Math.max(most, pageCountAfterFirst(parts.get(targetPartId))) : most,
        1,
      );
      const step =
        Math.round(Math.abs(reachOf(part, motionValueOf(part, next.values))) * steps) + 1;
      const reach = step > steps ? 0 : step / steps;
      next = movePart(spec, next, id, restOf(part) + (farEndOf(part) - restOf(part)) * reach);
    }
    for (const { mode, targetPartId } of triggersOf(part)) {
      if (mode === "toggle") tap(targetPartId);
      else if (mode === "release") next = releasePart(spec, next, targetPartId);
      else if (mode === "spin" || mode === "stop") toggleSpin(targetPartId, mode === "spin");
      else if (mode === "power") {
        if (parts.get(targetPartId)?.motion?.type === "spin") toggleSpin(targetPartId);
        else toggleLight(targetPartId);
      }
      stopsMotion ||= mode === "stop";
    }
  };
  tap(partId);
  return { state: next, pressedIds, stopsMotion };
}
