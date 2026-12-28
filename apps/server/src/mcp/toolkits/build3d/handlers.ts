import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as Build3DPreview from "../../../build3d/Build3DPreview.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { Build3DPreviewToolkit } from "./tools.ts";

const handlers = {
  build3d_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const build3dPreview = yield* Build3DPreview.Build3DPreview;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const appearance = input.appearance ?? "light";
      const { html, ...report } = yield* build3dPreview
        .compile({ cadScript: input.cadScript, specJson: input.specJson, appearance })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
      if (html === undefined) return report;
      return yield* htmlRender
        .preview({ html, threadId: scope.thread?.threadId, width: 880, appearance })
        .pipe(
          Effect.map((preview) => ({
            ...report,
            screenshot: {
              mimeType: "image/png" as const,
              data: preview.png,
              width: preview.width,
              height: preview.capturedHeight,
            },
          })),
          Effect.orElseSucceed(() => ({
            ...report,
            previewNote:
              "Validation completed, but headless screenshot rendering was unavailable in this environment.",
          })),
        );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof Build3DPreviewToolkit.tools>;

export const layer = McpToolAccess.toLayer(Build3DPreviewToolkit, handlers);
