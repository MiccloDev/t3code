import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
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

const testLayer = (htmlRender: Layer.Layer<HtmlRender.HtmlRender>) =>
  McpHttpServer.layerBuild3dToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(htmlRender),
    Layer.provide(McpProviderSessions.layer),
    Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
    Layer.provide(NodeServices.layer),
  );

describe("build3d_preview MCP tool", () => {
  it.effect("validates specs and returns diagnostics plus PNG preview from HtmlRender", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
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

      const result = yield* server
        .callTool({
          name: "build3d_preview",
          arguments: { specJson, appearance: "light" },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

      assert.equal(result.isError, false);
      const textBlock = result.content.find((block) => block.type === "text");
      assert.isDefined(textBlock);
      const parsed = JSON.parse(textBlock.type === "text" ? textBlock.text : "{}");
      assert.equal(parsed.ok, true);
      assert.equal(parsed.summary.partCount, 2);
      assert.isTrue(parsed.summary.estimatedPlaGrams > 1);
      assert.isTrue(parsed.summary.totalTriangles > 100);
      assert.isTrue(
        parsed.diagnostics.some((d: { code: string }) => d.code === "disconnected-part"),
      );
      assert.isTrue(result.content.some((block) => block.type === "image"));
    }).pipe(
      Effect.provide(
        testLayer(
          Layer.mock(HtmlRender.HtmlRender)({
            preview: () =>
              Effect.succeed({
                width: 880,
                contentHeight: 680,
                capturedHeight: 680,
                consoleMessages: [],
                png: Buffer.from("fake-png-bytes").toString("base64"),
              }),
          }),
        ),
      ),
    ),
  );

  it.effect(
    "compiles t3-cad scripts with Manifold-3D and OpenCASCADE and returns exact metrics + Section A-A cutaway PNG",
    () => {
      let capturedHtml = "";
      return Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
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

        const result = yield* server
          .callTool({
            name: "build3d_preview",
            arguments: { cadScript, appearance: "light" },
          })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

        assert.equal(result.isError, false);
        const textBlock = result.content.find((block) => block.type === "text");
        assert.isDefined(textBlock);
        const parsed = JSON.parse(textBlock.type === "text" ? textBlock.text : "{}");
        assert.equal(parsed.ok, true);
        assert.equal(parsed.summary.partCount, 3);
        assert.isTrue(parsed.summary.usedBrep);
        assert.isTrue(parsed.summary.estimatedPlaGrams > 1);
        assert.isTrue(parsed.summary.totalMassGrams > 1);
        assert.isTrue(parsed.summary.totalTriangles > 100);
        assert.isTrue(capturedHtml.includes("Section A-A Cutaway"));
        assert.isTrue(result.content.some((block) => block.type === "image"));
      }).pipe(
        Effect.provide(
          testLayer(
            Layer.mock(HtmlRender.HtmlRender)({
              preview: (req) => {
                capturedHtml = "html" in req && typeof req.html === "string" ? req.html : "";
                return Effect.succeed({
                  width: 880,
                  contentHeight: 680,
                  capturedHeight: 680,
                  consoleMessages: [],
                  png: Buffer.from("fake-png-bytes").toString("base64"),
                });
              },
            }),
          ),
        ),
      );
    },
  );

  it.effect("returns structured parse diagnostics on invalid JSON without failing the tool", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "build3d_preview",
          arguments: { specJson: "{ bad json" },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

      assert.equal(result.isError, false);
      const textBlock = result.content.find((block) => block.type === "text");
      assert.isDefined(textBlock);
      const parsed = JSON.parse(textBlock.type === "text" ? textBlock.text : "{}");
      assert.equal(parsed.ok, false);
      assert.equal(parsed.diagnostics[0].code, "parse-error");
    }).pipe(Effect.provide(testLayer(Layer.mock(HtmlRender.HtmlRender)({})))),
  );
});
