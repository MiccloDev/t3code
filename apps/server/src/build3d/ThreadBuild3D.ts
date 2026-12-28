import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts";
import {
  type Build3DSourceText,
  findBuild3DBlocks,
  formatBuild3DBlock,
} from "@t3tools/shared/build3d";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Build3DPreview from "./Build3DPreview.ts";
import { applyBuild3DEdits, type Build3DEdit, type Build3DEditError } from "./build3dEdits.ts";

const MAX_DRAFTS = 20;
const TIMELINE_PAGE_SIZE = 50;
/** A script that returns its parts instead has ended before anything put after it would run. */
const MAKES_PARTS_AS_IT_RUNS = /\bcad\.(part|describe)\(/;

export type Build3DChange =
  | { readonly type: "replace"; readonly source: Build3DSourceText }
  | {
      readonly type: "edit";
      readonly edits: ReadonlyArray<Build3DEdit>;
      /** Statements to put after the edited script. */
      readonly add?: string | undefined;
    }
  | { readonly type: "read" };

export class Build3DNotStartedError extends Schema.TaggedError<Build3DNotStartedError>()(
  "Build3DNotStartedError",
  {},
) {
  override get message(): string {
    return "This thread has no 3D build yet. Pass its whole source in cadScript.";
  }
}

export class Build3DCannotGrowError extends Schema.TaggedError<Build3DCannotGrowError>()(
  "Build3DCannotGrowError",
  {},
) {
  override get message(): string {
    return "`add` only works on a script that makes its parts with cad.part: nothing after this one's return would run. Change it with `edits`.";
  }
}

interface ThreadBuild3DResult {
  readonly source: Build3DSourceText;
  readonly reply: Build3DPreview.Build3DWorkerReply;
  /** `kept`: it does not build, so only the agent has it. `unshown`: no turn can show it. */
  readonly outcome: "shown" | "kept" | "unshown" | "read";
}

export class ThreadBuild3D extends Context.Service<
  ThreadBuild3D,
  {
    /** Compiles the thread's build with a change and, if it builds, shows it to the user. */
    readonly change: (input: {
      readonly threadId: ThreadId;
      readonly change: Build3DChange;
      readonly appearance: Build3DPreview.Build3DPreviewRequest["appearance"];
    }) => Effect.Effect<
      ThreadBuild3DResult,
      | Build3DNotStartedError
      | Build3DCannotGrowError
      | Build3DEditError
      | Build3DPreview.Build3DPreviewError
      | OrchestratorV2Error
    >;
  }
>()("t3/build3d/ThreadBuild3D") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const engine = yield* Build3DPreview.Build3DPreview;
  const random = yield* SecureRandom.SecureRandom;
  const locks = yield* KeyedLock.make<ThreadId>();
  // Sources the user does not see. Each lasts until it builds or its turn ends, because
  // the next turn's request is about the build on screen.
  const drafts = new Map<
    ThreadId,
    { readonly runId: RunId | null; readonly source: Build3DSourceText }
  >();

  const findShownBuild = Effect.fn("ThreadBuild3D.findShownBuild")(function* (threadId: ThreadId) {
    let beforePosition = Number.POSITIVE_INFINITY;
    while (true) {
      const { items, hasEarlier } = yield* threads.getTimelinePage(threadId, {
        view: "messages",
        beforePosition,
        limit: TIMELINE_PAGE_SIZE,
      });
      const build = items
        .flatMap(({ item }) =>
          item.type === "assistant_message" ? findBuild3DBlocks(item.text) : [],
        )
        .findLast(({ closed }) => closed);
      const oldest = items[0];
      if (build !== undefined || !hasEarlier || oldest === undefined) return build;
      beforePosition = oldest.position;
    }
  });

  const show = Effect.fn("ThreadBuild3D.show")(
    function* (threadId: ThreadId, runId: RunId, source: Build3DSourceText) {
      yield* threads.dispatch({
        type: "build3d.record",
        commandId: CommandId.make(`command:build3d:${yield* random.uuidV4()}`),
        threadId,
        runId,
        text: formatBuild3DBlock(source),
      });
    },
    (effect) =>
      effect.pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Could not show a 3D build in its thread.", error).pipe(
            Effect.as(false),
          ),
        ),
      ),
  );

  const change = Effect.fn("ThreadBuild3D.change")(
    function* (input: Parameters<ThreadBuild3D["Service"]["change"]>[0]) {
      const { threadId, change, appearance } = input;
      const activeRunId = (yield* threads.getThreadShell(threadId))?.activeRunId ?? null;
      const readCurrent = Effect.gen(function* () {
        const draft = drafts.get(threadId);
        if (draft !== undefined && draft.runId === activeRunId) return draft.source;
        return (yield* findShownBuild(threadId)) ?? (yield* new Build3DNotStartedError());
      });
      if (change.type === "read") {
        const source = yield* readCurrent;
        const reply = yield* engine.compile({ ...source, appearance });
        return { source, reply, outcome: "read" as const };
      }
      let source: Build3DSourceText;
      if (change.type === "replace") {
        source = change.source;
      } else {
        const current = yield* readCurrent;
        let text = yield* Effect.fromResult(applyBuild3DEdits(current.text, change.edits));
        if (change.add !== undefined) {
          if (!MAKES_PARTS_AS_IT_RUNS.test(text)) return yield* new Build3DCannotGrowError();
          text = `${text.trimEnd()}\n\n${change.add.trim()}`;
        }
        source = { ...current, text };
      }

      // Kept before it compiles, so a source that hangs or crashes the engine can be edited too.
      drafts.delete(threadId);
      drafts.set(threadId, { runId: activeRunId, source });
      const stalest = drafts.keys().next().value;
      if (drafts.size > MAX_DRAFTS && stalest !== undefined) drafts.delete(stalest);
      const reply = yield* engine.compile({ ...source, appearance });
      if (reply.html === undefined) return { source, reply, outcome: "kept" as const };
      if (activeRunId === null || !(yield* show(threadId, activeRunId, source))) {
        return { source, reply, outcome: "unshown" as const };
      }
      drafts.delete(threadId);
      return { source, reply, outcome: "shown" as const };
    },
    (effect, { threadId }) => locks.withLock(threadId, effect),
  );

  return ThreadBuild3D.of({ change });
});

export const layer = Layer.effect(ThreadBuild3D, make);
