import { describe, expect, it } from "vite-plus/test";

import type { Build3DDisplaySpec, Build3DPart } from "./build3d.ts";
import { layOutBuild3DDisplay, placeBuild3DDecal } from "./build3dDecals.ts";

const bounds = { min: [-30, -10, -2], max: [30, 10, 2] } as const;
const part = { id: "a", name: "A", shape: "box", size: [60, 20, 4], color: "#fff" } as const;

describe("placeBuild3DDecal", () => {
  it.each([
    ["front", [0, 0, 2.15], [55.8, 18]],
    ["back", [0, 0, -2.15], [55.8, 18]],
    ["top", [0, 10.15, 0], [55.8, 3.6]],
    ["right", [30.15, 0, 0], [3.72, 18]],
  ] as const)("covers the %s of a part with its screen", (face, center, [width, height]) => {
    const screen: Build3DPart = {
      ...part,
      position: [0, 0, 0],
      display: { kind: "oled", face },
    };
    const area = placeBuild3DDecal(screen, bounds);
    expect(area.center.map((value) => value + 0)).toEqual(center);
    expect(area.width).toBeCloseTo(width);
    expect(area.height).toBeCloseTo(height);
  });

  it("keeps a label inside its face at the shape of its text", () => {
    const { width, height } = placeBuild3DDecal({ ...part, position: [0, 0, 0] }, bounds, 5);
    expect(width / height).toBeCloseTo(5);
    expect(width).toBeLessThan(60);
    expect(height).toBeLessThan(20);
  });
});

describe("layOutBuild3DDisplay", () => {
  const everything: Omit<Build3DDisplaySpec, "kind"> = {
    title: "Living room",
    value: "98.6 MHz",
    subtitle: "Night Drive by The Example Band",
    bars: [0, 0.4, 1],
  };
  const textsOf = (display: Build3DDisplaySpec, turn = 0) =>
    layOutBuild3DDisplay(display, { width: 400, height: 200 }, turn).flatMap((mark) =>
      mark.type === "text" ? [mark.text] : [],
    );

  it.each([
    [400, 200],
    [900, 90],
    [90, 400],
    [40, 30],
  ])("fits everything on a screen of %i by %i", (width, height) => {
    for (const kind of ["oled", "dial-scale", "vu-meter"] as const) {
      const marks = layOutBuild3DDisplay({ ...everything, kind }, { width, height });
      expect(marks.length).toBeGreaterThan(5);
      for (const mark of marks) {
        const [top, bottom, right] =
          mark.type === "text"
            ? [
                mark.y - mark.size / 2,
                mark.y + mark.size / 2,
                mark.x + mark.text.length * mark.size * 0.6,
              ]
            : [mark.y, mark.y + mark.height, mark.x + mark.width];
        expect(Math.min(mark.x, top)).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width + 0.01);
        expect(bottom).toBeLessThanOrEqual(height + 0.01);
      }
    }
  });

  it("shows only what the build gives it", () => {
    expect(textsOf({ kind: "oled", value: "21 °C" })).toEqual(["21 °C"]);
    expect(textsOf({ kind: "vu-meter" })).toEqual([]);
    expect(layOutBuild3DDisplay({ kind: "oled" }, { width: 400, height: 200 })).toEqual([]);
  });

  it("follows the dial that turns it, within what it can show", () => {
    expect(textsOf({ kind: "dial-scale", value: "98.6 MHz" }, 0.5)).toEqual(["101.8 MHz"]);
    expect(textsOf({ kind: "dial-scale", value: "98.6 MHz" }, 5)).toEqual(["108.0 MHz"]);
    expect(textsOf({ kind: "oled", value: "40%" }, -1)).toEqual(["0%"]);
    expect(textsOf({ kind: "oled", value: "READY" }, 1)).toEqual(["READY"]);
  });
});
