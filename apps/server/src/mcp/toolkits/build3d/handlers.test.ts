import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread-build3d");

const caller = {
  environmentId: "env-local",
  capabilities: new Set(["read", "write"]),
  thread: {
    threadId,
    runId: RunId.make("run-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
} as unknown as McpInvocationContext.McpInvocationContext["Service"];

const client = {
  clientId: 1,
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t3-code", version: "0.0.1" },
  },
} as unknown as McpSchema.McpServerClient["Service"];

/** `pages` collects the pages the tool takes pictures of, and `shown` what it shows in the thread. */
const testLayer = (pages: Array<unknown> = [], shown: Array<string> = []) =>
  McpHttpServer.layerBuild3dToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mock(HtmlRender.HtmlRender)({
        preview: (input) =>
          Effect.sync(() => {
            pages.push("html" in input ? input.html : undefined);
            return {
              width: 880,
              contentHeight: 680,
              capturedHeight: 680,
              consoleMessages: [],
              png: Buffer.from("fake-png-bytes").toString("base64"),
            };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
        dispatch: (command) =>
          Effect.sync(() => {
            if (command.type === "build3d.record") shown.push(command.text);
            return { sequence: shown.length, storedEvents: [] };
          }),
      }),
    ),
    Layer.provide(McpProviderSessions.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );

const preview = Effect.fn("preview")(function* (input: Record<string, unknown>) {
  const server = yield* McpServer.McpServer;
  const { content, isError } = yield* server
    .callTool({ name: "build3d_preview", arguments: input })
    .pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
      Effect.provideService(McpSchema.McpServerClient, client),
    );
  const text = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  return isError
    ? { error: text }
    : { report: JSON.parse(text), hasPicture: content.some((block) => block.type === "image") };
});

describe("build3d_preview MCP tool", () => {
  it.effect("validates specs and returns diagnostics plus PNG preview from HtmlRender", () =>
    Effect.gen(function* () {
      const specJson = JSON.stringify({
        title: "Test Knob",
        fabrication: "3d-print",
        parts: [
          {
            id: "base",
            name: "Base",
            shape: "rounded-rect",
            size: [40, 20, 40],
            cornerRadius: 4,
            position: [0, 10, 0],
            color: "#e6dec8",
          },
          {
            id: "floater",
            name: "Detached Pin",
            shape: "cylinder",
            size: [4, 10, 4],
            position: [120, 60, 0],
            color: "#f56a35",
          },
        ],
      });

      const { report, hasPicture } = yield* preview({ specJson, appearance: "light" });

      assert.equal(report.ok, true);
      assert.equal(report.summary.partCount, 2);
      assert.isTrue(report.summary.estimatedPlaGrams > 1);
      assert.isTrue(report.summary.totalTriangles > 100);
      assert.isTrue(
        report.diagnostics.some((d: { code: string }) => d.code === "disconnected-part"),
      );
      assert.isTrue(hasPicture);
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "compiles t3-cad scripts with Manifold-3D and OpenCASCADE and returns exact metrics + Section A-A cutaway PNG",
    () => {
      const pages: Array<unknown> = [];
      return Effect.gen(function* () {
        const cadScript = `
        const body = cad.shell(cad.roundedBox([50, 36, 24], 4), 2.5, "front").alignBottom(0);
        const dial = cad.knurledCylinder(8, 6, 12, 0.9);
        const foot = cad.brep.cylinder(6, 4, { axis: "y", fillet: 1 });
        return {
          title: "CAD Enclosure",
          fabrication: "assembly",
          parts: [
            { id: "body", name: "Housing", solid: body, color: "#efe1be", fabrication: "3d-print" },
            { id: "dial", name: "Dial", solid: dial, pos: [27, 18, 0], rot: [0, 0, 90], color: "#f26934", fabrication: "3d-print" },
            { id: "foot", name: "Foot", solid: foot, pos: [0, -2, 0], color: "#232a30", fabrication: "3d-print" },
          ],
        };
      `;

        const { report, hasPicture } = yield* preview({ cadScript, appearance: "light" });

        assert.equal(report.ok, true);
        assert.equal(report.summary.partCount, 3);
        assert.isTrue(report.summary.usedBrep);
        assert.isTrue(report.summary.estimatedPlaGrams > 1);
        assert.isTrue(report.summary.totalMassGrams > 1);
        assert.isTrue(report.summary.totalTriangles > 100);
        assert.include(pages[0], "Section A-A Cutaway");
        assert.isTrue(hasPicture);
      }).pipe(Effect.provide(testLayer(pages)));
    },
  );

  it.effect("returns structured parse diagnostics on invalid JSON without failing the tool", () =>
    Effect.gen(function* () {
      const { report } = yield* preview({ specJson: "{ bad json" });
      assert.equal(report.ok, false);
      assert.equal(report.diagnostics[0].code, "parse-error");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("fixes a script that does not compile with edits before the user sees it", () => {
    const shown: Array<string> = [];
    return Effect.gen(function* () {
      const cadScript =
        'return { title: "Knob", parts: [{ id: "knob", name: "Knob", solid: cad.cylindre(8, 12) }] };';
      const failed = yield* preview({ cadScript });
      assert.deepEqual([failed.report.ok, failed.hasPicture], [false, false]);
      assert.deepEqual(shown, []);

      const both = yield* preview({ cadScript, edits: [{ oldString: "8", newString: "9" }] });
      assert.include(both.error, "Pass only one of");
      const misfit = yield* preview({ edits: [{ oldString: "cone", newString: "cylinder" }] });
      assert.include(misfit.error, "Edit 1 of 1 does not fit");

      const fixed = yield* preview({ edits: [{ oldString: "cylindre", newString: "cylinder" }] });
      assert.deepEqual([fixed.report.ok, fixed.hasPicture], [true, true]);
      assert.deepEqual(shown, [
        `\`\`\`t3-cad\n${cadScript.replace("cylindre", "cylinder")}\n\`\`\``,
      ]);
    }).pipe(Effect.provide(testLayer([], shown)));
  });
});
