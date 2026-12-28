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
  shown: "The user sees this build now. Go on with `add` or `edits`; do not repeat its source.",
  kept: "This does not compile, so the user does not see it. What you sent is kept: fix it with `edits`, do not send it again.",
  unshown:
    "This turn has ended, so the user does not see this build. Put its whole source in your reply as one fenced block.",
  read: "This is the current source. Change it with `edits`.",
};

/** Four views of the build, about as large as models see a picture. */
const PICTURE_WIDTH = 1240;

const readChange = Effect.fn("Build3DToolkit.readChange")(function* (input: {
  readonly cadScript?: string | undefined;
  readonly specJson?: string | undefined;
  readonly edits?: ReadonlyArray<Build3DEdit> | undefined;
  readonly add?: string | undefined;
}): Effect.fn.Return<ThreadBuild3D.Build3DChange, OrchestratorMcpFailure> {
  const { edits = [], add = "" } = input;
  const changes = edits.length > 0 || add.trim() !== "";
  const wholeSources = [input.cadScript, input.specJson].filter((given) => given !== undefined);
  if (wholeSources.length > 1 || (wholeSources.length === 1 && changes)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "`cadScript` and `specJson` replace the whole build, so pass only one of them and nothing else. `add` and `edits` change the current build.",
    });
  }
  if (changes) return { type: "edit", edits, ...(add.trim() && { add }) };
  const source = input.cadScript ?? input.specJson;
  return source === undefined
    ? { type: "read" }
    : { type: "replace", source: readBuild3DSourceText(source) };
});

const INVALID_CHANGE_ERRORS = new Set([
  "Build3DEditError",
  "Build3DNotStartedError",
  "Build3DCannotGrowError",
]);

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
        .preview({ html, threadId: thread.threadId, width: PICTURE_WIDTH, appearance })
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
