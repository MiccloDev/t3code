import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { readBuild3DSourceText } from "@t3tools/shared/build3d";
import * as Effect from "effect/Effect";

import type { Build3DEdit } from "../../../build3d/build3dEdits.ts";
import * as ThreadBuild3D from "../../../build3d/ThreadBuild3D.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { Build3DPreviewToolkit } from "./tools.ts";

const NOTES = {
  shown: "The user sees this build now. Change it with `edits`; do not repeat its source.",
  kept: "This does not compile, so the user does not see it. Fix it with `edits`.",
  unshown:
    "This turn has ended, so the user does not see this build. Put its whole source in your reply as one fenced block.",
  read: "This is the current source. Change it with `edits`.",
};

const readChange = Effect.fn("Build3DToolkit.readChange")(function* (input: {
  readonly cadScript?: string | undefined;
  readonly specJson?: string | undefined;
  readonly edits?: ReadonlyArray<Build3DEdit> | undefined;
}): Effect.fn.Return<ThreadBuild3D.Build3DChange, OrchestratorMcpFailure> {
  const edits = input.edits?.length ? input.edits : undefined;
  if ([input.cadScript, input.specJson, edits].filter((given) => given !== undefined).length > 1) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "Pass only one of `cadScript`, `specJson` or `edits`. A whole source replaces the build, and `edits` change it.",
    });
  }
  if (edits !== undefined) return { type: "edit", edits };
  const source = input.cadScript ?? input.specJson;
  return source === undefined
    ? { type: "read" }
    : { type: "replace", source: readBuild3DSourceText(source) };
});

const INVALID_CHANGE_ERRORS = new Set(["Build3DEditError", "Build3DNotStartedError"]);

const handlers = {
  build3d_preview: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "build3d_preview");
      const builds = yield* ThreadBuild3D.ThreadBuild3D;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const appearance = input.appearance ?? "light";
      const change = yield* readChange(input);
      const { source, reply, outcome } = yield* builds
        .change({ threadId: thread.threadId, change, appearance })
        .pipe(
          Effect.mapError(
            ({ _tag, message }) =>
              new OrchestratorMcpFailure({
                code: INVALID_CHANGE_ERRORS.has(_tag) ? "invalid_request" : "orchestration_error",
                message,
              }),
          ),
        );
      const { html, ...report } = reply;
      const result = {
        ...report,
        note: NOTES[outcome],
        ...(outcome === "read" ? { source: source.text } : {}),
      };
      if (html === undefined) return result;
      return yield* htmlRender
        .preview({ html, threadId: thread.threadId, width: 880, appearance })
        .pipe(
          Effect.map((preview) => ({
            ...result,
            screenshot: {
              mimeType: "image/png" as const,
              data: preview.png,
              width: preview.width,
              height: preview.capturedHeight,
            },
          })),
          Effect.orElseSucceed(() => ({
            ...result,
            note: `${result.note} No picture: this environment could not render one.`,
          })),
        );
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof Build3DPreviewToolkit.tools>;

export const layer = McpToolAccess.toLayer(Build3DPreviewToolkit, handlers);
