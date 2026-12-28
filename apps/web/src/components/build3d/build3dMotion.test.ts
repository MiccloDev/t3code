import { parseBuild3DSpec } from "@t3tools/shared/build3d";
import { describe, expect, it } from "vite-plus/test";
import {
  controlsByKind,
  displayAfter,
  motionValueOf,
  movePart,
  playedMotionValueOf,
  releasePart,
  tapPart,
  UNTOUCHED,
  type Build3DMotionState,
} from "./build3dMotion";

const model = (motions: Readonly<Record<string, object | null>>) =>
  parseBuild3DSpec(
    JSON.stringify({
      title: "Model",
      parts: Object.entries(motions).map(([id, motion]) => ({
        id,
        shape: "box",
        size: [1, 1, 1],
        motion,
      })),
    }),
  )!;

const taps = (spec: ReturnType<typeof model>, ...ids: ReadonlyArray<string>) =>
  ids.reduce<Build3DMotionState>((state, id) => tapPart(spec, state, id).state, UNTOUCHED);

const arm = { type: "hinge", axis: "z", minDeg: -30, maxDeg: 90 };

describe("moving the parts of a model", () => {
  it("starts from where a part is drawn and comes back there", () => {
    const spec = model({ arm, lid: { type: "hinge", axis: "x", minDeg: -80, maxDeg: 0 } });
    const [armPart, lid] = spec.parts;
    expect(motionValueOf(armPart!, UNTOUCHED.values)).toBeCloseTo(0.25);
    expect(motionValueOf(lid!, UNTOUCHED.values)).toBe(1);
    expect(taps(spec, "arm").values).toEqual({ arm: 1 });
    expect(taps(spec, "arm", "arm").values).toEqual({ arm: 0.25 });
    expect(taps(spec, "lid").values).toEqual({ lid: 0 });
    expect([0, 0.5, 1].map((share) => playedMotionValueOf(armPart!, share))).toEqual([
      0.25, 0.625, 1,
    ]);
  });

  it("holds a button only while it is pressed, and leaves a drawer open", () => {
    const spec = model({
      key: { type: "press", axis: "-y", distance: 2, triggers: [{ targetPartId: "tray" }] },
      tray: { type: "slide", axis: "z", distance: 40, springBack: false },
    });
    const pressed = tapPart(spec, UNTOUCHED, "key");
    expect(pressed.pressedIds).toEqual(["key"]);
    expect(releasePart(spec, pressed.state, "key").values).toMatchObject({ key: 0 });
    const opened = tapPart(spec, UNTOUCHED, "tray");
    expect(opened).toMatchObject({ pressedIds: [], state: { values: { tray: 1 } } });
  });

  it("turns geared parts by their ratio of angles, along the whole train", () => {
    const follow = (targetPartId: string, ratio?: number) => [
      { targetPartId, mode: "follow", ratio },
    ];
    const spec = model({
      dial: { type: "dial", minDeg: 0, maxDeg: 180, triggers: follow("gear", -2) },
      gear: { type: "spin", axis: "z", triggers: follow("wheel", -0.5) },
      wheel: { type: "spin", axis: "z", triggers: follow("dial") },
      knob: { type: "dial", maxDeg: 300, triggers: follow("screen", 0.5) },
      screen: null,
    });
    expect(movePart(spec, UNTOUCHED, "dial", 1).values).toEqual({ dial: 1, gear: -1, wheel: 0.5 });
    expect(movePart(spec, UNTOUCHED, "knob", 0.6).values).toEqual({ knob: 0.6, screen: 0.3 });
  });

  it("turns a screen to its next page, and after the last to the first", () => {
    const display = {
      kind: "oled",
      title: "Front door",
      value: "LOCKED",
      accentColor: "#0f0",
      pages: [
        { value: "OPEN", accentColor: "#f00" },
        { title: "Battery", bars: [0.8] },
      ],
    };
    const spec = parseBuild3DSpec(
      JSON.stringify({
        title: "Lock",
        parts: [
          { id: "screen", shape: "box", size: [1, 1, 1], display },
          {
            id: "key",
            shape: "box",
            size: [1, 1, 1],
            motion: { type: "press", triggers: [{ targetPartId: "screen", mode: "next" }] },
          },
        ],
      }),
    )!;
    const shown = ["key", "key", "key"].map((_, index, keys) => {
      const { pageTurns } = taps(spec, ...keys.slice(0, index + 1));
      return displayAfter(spec.parts[0]!.display!, pageTurns.screen);
    });
    expect(shown).toMatchObject([
      { value: "OPEN", accentColor: "#f00" },
      { title: "Battery", bars: [0.8], accentColor: "#0f0" },
      { title: "Front door", value: "LOCKED" },
    ]);
    expect([shown[0]!.title, shown[1]!.value]).toEqual([undefined, undefined]);
  });

  it("picks the page of a screen by where a dial points", () => {
    const spec = parseBuild3DSpec(
      JSON.stringify({
        title: "Station",
        parts: [
          { id: "screen", display: { value: "1", pages: [{ value: "2" }, { value: "3" }] } },
          {
            id: "dial",
            motion: {
              type: "dial",
              minDeg: -90,
              maxDeg: 90,
              triggers: [{ targetPartId: "screen", mode: "next" }],
            },
          },
          {
            id: "key",
            motion: {
              type: "press",
              triggers: [
                { targetPartId: "dial", mode: "toggle" },
                { targetPartId: "screen", mode: "next" },
              ],
            },
          },
        ].map((part) => ({ ...part, shape: "box", size: [1, 1, 1] })),
      }),
    )!;
    const shownBy = ({ pageTurns }: Build3DMotionState) =>
      displayAfter(spec.parts[0]!.display!, pageTurns.screen).value;
    const turnedTo = (value: number) => shownBy(movePart(spec, UNTOUCHED, "dial", value));
    expect([0.5, 0.6, 0.75, 1, 0.25, 0].map(turnedTo)).toEqual(["1", "1", "2", "3", "3", "2"]);

    const tapped = [1, 2, 3].map((count) => taps(spec, ...Array<string>(count).fill("dial")));
    expect(tapped.map(shownBy)).toEqual(["2", "3", "1"]);
    expect(tapped.map(({ values }) => values.dial)).toEqual([0.75, 1, 0.5]);
    expect(shownBy(taps(spec, "key"))).toBe("2");
  });

  it("lists the controls for each kind of motion, first those that do something", () => {
    const follow = (targetPartId: string) => ({
      triggers: [{ targetPartId, mode: "follow" }],
    });
    const spec = model({
      bolt: { type: "slide", axis: "x", springBack: false },
      digit: { type: "press" },
      enter: { type: "press", triggers: [{ targetPartId: "thumb", mode: "toggle" }] },
      jaw: { type: "slide", axis: "x", springBack: false, ...follow("otherJaw") },
      otherJaw: { type: "slide", axis: "-x", springBack: false, ...follow("jaw") },
      thumb: { ...arm, ...follow("bolt") },
      case: null,
    });
    expect(controlsByKind(spec).map((parts) => parts.map(({ id }) => id))).toEqual([
      ["enter", "digit"],
      ["jaw", "otherJaw"],
      ["thumb"],
    ]);
  });

  it("does to other parts what a control's triggers say", () => {
    const key = (...triggers: ReadonlyArray<readonly [string, string]>) => ({
      type: "press",
      axis: "-y",
      triggers: triggers.map(([mode, targetPartId]) => ({ mode, targetPartId })),
    });
    const spec = model({
      play: key(["spin", "reel"]),
      stop: key(["stop", "reel"], ["release", "door"]),
      power: key(["power", "screen"], ["power", "fan"], ["power", "missing"]),
      open: key(["toggle", "door"], ["toggle", "lamp"], ["toggle", "open"]),
      reel: { type: "spin", axis: "z" },
      fan: { type: "spin", axis: "z" },
      door: arm,
      screen: null,
      lamp: null,
    });
    expect(taps(spec, "play", "play").spinningIds).toEqual(new Set(["reel"]));
    const stopped = tapPart(spec, taps(spec, "play", "open"), "stop");
    expect(stopped).toMatchObject({ stopsMotion: true, state: { values: { door: 0.25 } } });
    expect(stopped.state.spinningIds.size).toBe(0);

    const off = taps(spec, "power");
    expect([[...off.unlitIds], [...off.spinningIds]]).toEqual([["screen", "missing"], ["fan"]]);
    expect(taps(spec, "power", "power")).toMatchObject({
      unlitIds: new Set(),
      spinningIds: new Set(),
    });
    expect(taps(spec, "open")).toMatchObject({
      values: { door: 1 },
      unlitIds: new Set(["lamp"]),
    });
  });
});
