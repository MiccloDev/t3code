import { describe, expect, it } from "vite-plus/test";
import {
  diffBuild3DSpecs,
  evaluateParamExpression,
  expandPatternInstances,
  inferPartFabrication,
  parseAndValidateBuild3DSpec,
  parseBuild3DDisplay,
  parsePartialBuild3DSpec,
  renderBuild3DPreviewHtml,
} from "./build3d.ts";

describe("build3d shared core", () => {
  it("evaluates parametric expressions safely without eval", () => {
    const params = { shellW: 88, wall: 4 };
    expect(evaluateParamExpression("shellW - wall * 2", params)).toBe(80);
    expect(evaluateParamExpression("-(shellW / 2) + wall", params)).toBe(-40);
    expect(evaluateParamExpression("$shellW + 2", params)).toBe(90);
    expect(evaluateParamExpression("unknown + 1", params)).toBeNull();
    expect(evaluateParamExpression("10 / 0", params)).toBeNull();
  });

  it("parses params, parentId hierarchy, rounded-rect, patterns, and validates geometry issues", () => {
    const report = parseAndValidateBuild3DSpec(
      JSON.stringify({
        title: "Parametric Box",
        fabrication: "assembly",
        params: { w: 80, h: 100, d: 30, wall: 4 },
        parts: [
          {
            id: "shell",
            name: "Shell",
            fabrication: "3d-print",
            shape: "rounded-rect",
            size: ["w", "h", "d"],
            cornerRadius: 6,
            position: [0, "h / 2", 0],
            color: "#f2e2bc",
            cutouts: [
              {
                shape: "box",
                op: "subtract",
                size: [10, 10, 10],
                position: [200, 0, 0],
              },
            ],
          },
          {
            id: "door",
            name: "Door",
            parentId: "shell",
            shape: "box",
            size: [70, 80, 3],
            position: [0, 0, 16.5],
            color: "#12656a",
            motion: {
              type: "hinge",
              axis: [0, -1, 0],
              pivot: [-35, 0, 1.5],
              pivotSpace: "local",
              minDeg: 0,
              maxDeg: 90,
            },
          },
          {
            id: "floating-knob",
            name: "Floating Knob",
            shape: "lathe",
            size: [12, 10, 12],
            profile: [
              [6, 0],
              [5, 10],
            ],
            position: [90, 90, 0],
            color: "#f56a35",
          },
        ],
      }),
    );

    expect(report.ok).toBe(true);
    expect(report.spec?.parts[0]?.size).toEqual([80, 100, 30]);
    expect(report.spec?.parts[0]?.position).toEqual([0, 50, 0]);
    expect(report.diagnostics.some((d) => d.code === "cutout-misses-parent")).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "disconnected-part")).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "invalid-motion")).toBe(false);

    const html = renderBuild3DPreviewHtml(report.spec!, report, "light");
    expect(html).toContain("Parametric Box");
    expect(html).toContain("Isometric");
  });

  it("starts a screen on its first page, whether or not that is listed again", () => {
    const [locked, open] = [{ value: "LOCKED" }, { value: "OPEN" }];
    const displays = [
      { ...locked, pages: [open] },
      { ...locked, pages: [locked, open] },
      { ...locked, pages: [open, locked] },
      { pages: [locked, open] },
      { ...locked, pages: [locked] },
      { ...locked, pages: [{}] },
    ].map((display) => parseBuild3DDisplay({ accentColor: "#0f0", ...display }));
    expect(
      displays.map((display) => [display?.value, display?.pages?.map(({ value }) => value)]),
    ).toEqual([
      ["LOCKED", ["OPEN"]],
      ["LOCKED", ["OPEN"]],
      ["LOCKED", ["OPEN"]],
      ["LOCKED", ["OPEN"]],
      ["LOCKED", undefined],
      ["LOCKED", [undefined]],
    ]);
    expect(displays[3]).toMatchObject({ accentColor: "#0f0", pages: [{ accentColor: "#0f0" }] });
  });

  it("expands linear and polar patterns and infers per-part fabrication", () => {
    const linear = expandPatternInstances({
      type: "linear",
      count: 3,
      step: [10, 0, 0],
      centered: true,
    });
    expect(linear.map((i) => i.position[0])).toEqual([-10, 0, 10]);

    const polar = expandPatternInstances({
      type: "polar",
      count: 4,
      axis: "y",
      radius: 10,
    });
    expect(polar).toHaveLength(4);
    expect(polar[0]?.position[0]).toBeCloseTo(10, 4);

    expect(
      inferPartFabrication(
        {
          id: "screw",
          name: "M3 Screw",
          group: "Buy",
          shape: "cylinder",
          size: [3, 10, 3],
          position: [0, 5, 0],
          color: "#999999",
        },
        "assembly",
      ),
    ).toBe("hardware");
  });

  it("extracts partial streaming specs and computes revision diffs", () => {
    const partial = parsePartialBuild3DSpec(
      `{"title":"Live Lamp","parts":[{"id":"base","name":"Base","shape":"cylinder","size":[60,10,60],"position":[0,5,0],"color":"#222222"},{"id":"stem","name":"Stem","shape":"cylin`,
    );
    expect(partial?.title).toBe("Live Lamp");
    expect(partial?.parts).toHaveLength(1);
    expect(partial?.parts[0]?.id).toBe("base");

    const v1 = parseAndValidateBuild3DSpec(
      JSON.stringify({
        title: "Clip",
        parts: [
          {
            id: "a",
            name: "A",
            shape: "box",
            size: [10, 10, 10],
            position: [0, 5, 0],
            color: "#111111",
          },
          {
            id: "b",
            name: "B",
            shape: "box",
            size: [10, 10, 10],
            position: [10, 5, 0],
            color: "#222222",
          },
        ],
      }),
    ).spec!;
    const v2 = parseAndValidateBuild3DSpec(
      JSON.stringify({
        title: "Clip",
        parts: [
          {
            id: "a",
            name: "A",
            shape: "box",
            size: [20, 10, 10],
            position: [0, 5, 0],
            color: "#ff0000",
          },
          {
            id: "c",
            name: "C",
            shape: "sphere",
            size: [8, 8, 8],
            position: [0, 14, 0],
            color: "#333333",
          },
        ],
      }),
    ).spec!;
    const diff = diffBuild3DSpecs(v1, v2);
    expect(diff.addedIds).toEqual(["c"]);
    expect(diff.removedIds).toEqual(["b"]);
    expect(diff.modifiedIds).toEqual(["a"]);
  });
});
