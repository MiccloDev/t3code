import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { extractBuild3DRevisions } from "@t3tools/shared/build3d";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Build3DPreview from "./Build3DPreview.ts";
import * as ThreadBuild3D from "./ThreadBuild3D.ts";

const threadId = ThreadId.make("thread:build3d");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

const whole = (text: string) =>
  ({ type: "replace", source: { language: "t3-cad", text } }) as const;
const edit = (oldString: string, newString: string) =>
  ({ type: "edit", edits: [{ oldString, newString }] }) as const;

const add = (add: string, ...edits: ReadonlyArray<{ oldString: string; newString: string }>) =>
  ({ type: "edit", edits, add }) as const;

/** Builds every source that does not say "broken". */
const layerEngine = Layer.mock(Build3DPreview.Build3DPreview)({
  compile: ({ text }) => {
    const parseError = text.includes("broken") ? "broken is not defined" : null;
    return Effect.succeed({
      ok: parseError === null,
      parseError,
      summary: null,
      diagnostics: [],
      ...(parseError === null ? { html: "<main>Build</main>" } : {}),
    });
  },
});

/** A thread whose agent keeps every turn open until the test ends it. */
const openThread = Effect.fn("openThread")(function* (turnEnds: Queue.Queue<void>) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const builds = yield* ThreadBuild3D.ThreadBuild3D;
  const projection = orchestrator.getThreadProjection(threadId);

  const until = <E, R>(
    reached: (event: OrchestrationV2DomainEvent) => boolean,
    act: Effect.Effect<unknown, E, R>,
  ) =>
    Effect.gen(function* () {
      const seen = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(reached),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* act;
      yield* Fiber.join(seen);
    });
  const send = (name: string, mode: "start" | "steer") =>
    projection.pipe(
      Effect.flatMap(({ runs }) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(name),
          threadId,
          messageId: MessageId.make(`message:${name}`),
          text: name,
          attachments: [],
          modelSelection,
          dispatchMode:
            mode === "start"
              ? { type: "start_immediately" }
              : { type: "steer_active", targetRunId: runs.at(-1)!.id },
          createdBy: "user",
          creationSource: "web",
        }),
      ),
    );

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create"),
    threadId,
    projectId: ProjectId.make("project:build3d"),
    title: "Cassette player",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });

  return {
    change: (change: ThreadBuild3D.Build3DChange) =>
      builds.change({ threadId, change, appearance: "light" }),
    /** The versions the 3D Build panel lists. */
    versions: projection.pipe(
      Effect.map(({ visibleTurnItems }) =>
        extractBuild3DRevisions(
          visibleTurnItems.flatMap(({ item }) =>
            item.type === "assistant_message"
              ? [{ id: item.messageId, role: "assistant", text: item.text }]
              : [],
          ),
        ).map(({ cadScript }) => cadScript),
      ),
    ),
    startTurn: (name: string) =>
      until(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        send(name, "start"),
      ),
    steer: (name: string) => send(name, "steer"),
    endTurn: until(
      (event) => event.type === "run.updated" && event.payload.status === "completed",
      Queue.offer(turnEnds, undefined),
    ),
    undoLatestTurn: Effect.gen(function* () {
      const run = (yield* projection).runs.at(-1)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`undo:${run.id}`),
            type: "run.updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: { ...run, status: "rolled_back" },
          },
        ],
      });
    }),
  };
});

type TestThread = Effect.Success<ReturnType<typeof openThread>>;

const onThread = <E, R>(test: (thread: TestThread) => Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const turnEnds = yield* Queue.unbounded<void>();
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const adapter = makeCapturingCodexAdapter(turns, {
      response: "Done.",
      modelSelection,
      holdTurn: Queue.take(turnEnds),
    });
    yield* openThread(turnEnds).pipe(
      Effect.flatMap(test),
      Effect.provide(
        ThreadBuild3D.layer.pipe(
          Layer.provide(ThreadManagementService.layer),
          Layer.provideMerge(
            ProviderReplayHarness.layerWithRegistry(
              { name: "thread-build3d" },
              ProviderAdapterRegistry.layerSingle(adapter),
            ),
          ),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
          ),
          Layer.provide(layerEngine),
          Layer.provide(NodeCrypto.layer),
        ),
      ),
    );
  });

it.effect("keeps one version per prompt, changed in place and carried into later turns", () =>
  onThread((thread) =>
    Effect.gen(function* () {
      yield* thread.startTurn("Build a cassette player");
      const built = yield* thread.change(whole("return cad.box([10, 10, 10]);"));
      assert.equal(built.outcome, "shown");
      assert.deepEqual(yield* thread.versions, ["return cad.box([10, 10, 10]);"]);

      yield* thread.change(edit("[10, 10, 10]", "[20, 10, 10]"));
      assert.deepEqual(yield* thread.versions, ["return cad.box([20, 10, 10]);"]);

      yield* thread.steer("Make it taller");
      yield* thread.change(edit("[20, 10, 10]", "[20, 30, 10]"));
      yield* thread.endTurn;
      yield* thread.startTurn("Make it deeper");
      yield* thread.change(edit("[20, 30, 10]", "[20, 30, 40]"));
      yield* thread.endTurn;
      assert.deepEqual(yield* thread.versions, [
        "return cad.box([20, 10, 10]);",
        "return cad.box([20, 30, 10]);",
        "return cad.box([20, 30, 40]);",
      ]);

      // Changes build on what the user sees, so an undone turn's build is not the one to change.
      yield* thread.undoLatestTurn;
      yield* thread.startTurn("Make it wider");
      yield* thread.change(edit("[20, 30, 10]", "[50, 30, 10]"));
      assert.deepEqual(yield* thread.versions, [
        "return cad.box([20, 10, 10]);",
        "return cad.box([20, 30, 10]);",
        "return cad.box([50, 30, 10]);",
      ]);
    }),
  ),
);

it.effect(
  "keeps a source that does not build for its turn, while the user sees the last good one",
  () =>
    onThread((thread) =>
      Effect.gen(function* () {
        yield* thread.startTurn("Build a cassette player");
        yield* thread.change(whole("return cad.box(size);"));

        const failed = yield* thread.change(edit("size", "broken, more"));
        assert.equal(failed.outcome, "kept");
        assert.deepEqual(yield* thread.versions, ["return cad.box(size);"]);
        const read = yield* thread.change({ type: "read" });
        assert.deepEqual(
          [read.outcome, read.source.text],
          ["read", "return cad.box(broken, more);"],
        );
        yield* thread.change(edit("broken", "size"));
        assert.deepEqual(yield* thread.versions, ["return cad.box(size, more);"]);

        yield* thread.change(edit("more", "broken"));
        yield* thread.endTurn;
        yield* thread.startTurn("Round its corners");
        yield* thread.change(edit("more", "radius"));
        assert.deepEqual(yield* thread.versions, [
          "return cad.box(size, more);",
          "return cad.box(size, radius);",
        ]);
      }),
    ),
);

it.effect("grows a script that makes its parts as it runs, after changing what is there", () =>
  onThread((thread) =>
    Effect.gen(function* () {
      yield* thread.startTurn("Build a cassette player");
      yield* thread.change(whole("return cad.box(size);"));
      const ended = yield* Effect.flip(thread.change(add("cad.part(key);")));
      assert.equal(ended._tag, "Build3DCannotGrowError");

      yield* thread.change(whole("cad.part(shell);\n"));
      yield* thread.change(add("\ncad.part(key);\n", { oldString: "shell", newString: "case" }));
      assert.deepEqual(yield* thread.versions, ["cad.part(case);\n\ncad.part(key);"]);

      const failed = yield* thread.change(add("cad.part(broken);"));
      assert.equal(failed.outcome, "kept");
      yield* thread.change(edit("broken", "lid"));
      assert.deepEqual(yield* thread.versions, [
        "cad.part(case);\n\ncad.part(key);\n\ncad.part(lid);",
      ]);
    }),
  ),
);

it.effect("does not show a build without a turn to show it in", () =>
  onThread((thread) =>
    Effect.gen(function* () {
      yield* thread.startTurn("Build a cassette player");
      const missing = yield* Effect.flip(thread.change(edit("size", "radius")));
      assert.equal(missing._tag, "Build3DNotStartedError");
      yield* thread.endTurn;

      const late = yield* thread.change(whole("return cad.box(size);"));
      assert.equal(late.outcome, "unshown");
      assert.deepEqual(yield* thread.versions, []);
    }),
  ),
);
