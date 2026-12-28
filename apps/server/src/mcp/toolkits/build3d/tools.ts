import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Build3DPreview from "../../../build3d/Build3DPreview.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const Build3DPreviewTool = Tool.make("build3d_preview", {
  description:
    "Compile and validate a t3-cad JavaScript CAD script (Manifold-3D and/or OpenCASCADE B-Rep cad.brep) or t3-3d JSON specification. Checks watertight geometry, exact solid-to-solid collisions, inter-part clearances (fused <0.14mm vs running fit), real material mass and Center-of-Gravity tip stability, thin walls, hinge pivots, and floor alignment, and renders a 2x2 multi-angle PNG contact sheet (Isometric, Front, Section A-A Cutaway, Top) of the exact compiled meshes so you can inspect internal cavities and wall thickness before replying.",
  parameters: Schema.Struct({
    cadScript: Schema.optional(
      Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(256_000)).annotate({
        description:
          "Programmatic t3-cad JavaScript source (or fenced ```t3-cad block) using the `cad` Manifold API.",
      }),
    ),
    specJson: Schema.optional(
      Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(256_000)).annotate({
        description: "Raw JSON (or fenced ```t3-3d block) for declarative 3D Build specs.",
      }),
    ),
    appearance: Schema.optional(
      Schema.Literals(["light", "dark"]).annotate({
        description:
          "Preview background theme. Defaults to light for clearest silhouette contrast.",
      }),
    ),
  }),
  success: Schema.Struct({
    ...Build3DPreview.Build3DPreviewReport.fields,
    screenshot: Schema.optional(
      Schema.Struct({
        mimeType: Schema.Literal("image/png"),
        data: Schema.String,
        width: Schema.Int,
        height: Schema.Int,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    Build3DPreview.Build3DPreview,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Validate & Preview 3D Build")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const Build3DPreviewToolkit = Toolkit.make(Build3DPreviewTool);
