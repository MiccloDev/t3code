import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Build3DPreview from "../../../build3d/Build3DPreview.ts";
import * as ThreadBuild3D from "../../../build3d/ThreadBuild3D.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const WholeSource = Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(256_000));

// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
export const Build3DPreviewTool = Tool.make("build3d_preview", {
  description:
    "Build or change this thread's 3D Build. The user sees each build that compiles at once in the 3D Build panel, so your reply never repeats its source. Start a new build with a short `cadScript`, then grow it with `add` and change it with `edits`, sending only what is new. Returns the checks (watertight solids, collisions, clearances under 0.14mm that fuse, mass and tip-over, thin walls, hinges, floor contact, fields nothing reads) and a picture of the exact meshes: from the front right, the front, the back, and cut open. A source that does not compile is kept for you to fix with `edits`; the user does not see it. Call it without arguments to read the current source.",
  parameters: Schema.Struct({
    edits: Schema.optional(
      Schema.Array(
        Schema.Struct({
          oldString: Schema.String.check(Schema.isMinLength(1)).annotate({
            description: "Text to replace, exactly as in the source. Must occur once.",
          }),
          newString: Schema.String,
          replaceAll: Schema.optional(
            Schema.Boolean.annotate({ description: "Replace every occurrence instead." }),
          ),
        }),
      ).annotate({
        description: "Changes to the current source, applied in order. If one fails, none is.",
      }),
    ),
    add: Schema.optional(
      Schema.String.check(Schema.isMaxLength(256_000)).annotate({
        description:
          "Statements to run after the current script, such as more cad.part calls. They can use its variables. Applied after `edits`.",
      }),
    ),
    cadScript: Schema.optional(
      WholeSource.annotate({
        description: "A whole t3-cad script, for a new build. It replaces the current one.",
      }),
    ),
    specJson: Schema.optional(
      WholeSource.annotate({ description: "A whole t3-3d JSON spec, instead of `cadScript`." }),
    ),
    appearance: Schema.optional(
      Schema.Literals(["light", "dark"]).annotate({
        description: "Background of the PNG. Light, the default, shows outlines best.",
      }),
    ),
  }),
  success: Schema.Struct({
    ...Build3DPreview.Build3DPreviewReport.fields,
    note: Schema.String,
    source: Schema.optional(Schema.String),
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
    ThreadManagementService.ThreadManagementService,
    ThreadBuild3D.ThreadBuild3D,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Build & Preview 3D")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const Build3DPreviewToolkit = Toolkit.make(Build3DPreviewTool);
