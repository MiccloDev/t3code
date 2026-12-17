// @effect-diagnostics nodeBuiltinImport:off -- Drive the real native host's binary Chrome stdio.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { formatHostedThreadLink } from "@t3tools/shared/threadLinks";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { v2PullRequestThread } from "../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as SharedChromeTab from "./SharedChromeTab.ts";

const environmentId = EnvironmentId.make("local-environment");
const threadId = ThreadId.make("local-thread");
const providerInstanceId = ProviderInstanceId.make("codex");
const thread = v2PullRequestThread({
  id: threadId,
  projectId: ProjectId.make("project"),
  title: "Chrome fixture",
  modelSelection: { instanceId: providerInstanceId, model: "fixture" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  pullRequests: [],
  latestUserMessageAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
});

const connectNative = Effect.fn("SharedChromeTab.test.connectNative")(function* (
  directory: string,
  threadLink?: string,
) {
  const exe = yield* HostProcess.ExecutablePath;
  const code = NodeURL.fileURLToPath(
    new URL("../../../chrome-extension/native-host.mjs", import.meta.url),
  );
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeChildProcess.spawn(exe, [code], {
        env: { LOCALAPPDATA: directory },
        stdio: ["pipe", "pipe", "inherit"],
      }),
    ),
    (child) =>
      Effect.sync(() => {
        child.kill();
      }),
  );
  const stdout = child.stdout[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  const receive = Effect.promise(async (): Promise<Record<string, unknown>> => {
    while (true) {
      if (pending.length >= 4) {
        const size = pending.readUInt32LE();
        if (pending.length >= size + 4) {
          const result = JSON.parse(pending.toString("utf8", 4, size + 4));
          pending = pending.subarray(size + 4);
          return result;
        }
      }
      const chunk = await stdout.next();
      if (chunk.done) throw new Error("Native helper closed without replying.");
      pending = Buffer.concat([pending, chunk.value]);
    }
  });
  const send = (message: unknown) =>
    Effect.sync(() => {
      const body = Buffer.from(JSON.stringify(message));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([size, body]));
    });
  yield* send(threadLink ? { type: "share", threadLink } : { type: "background" });
  return { receive, send };
});

it.live("authenticates the native helper, refuses remote links, and relays the shared tab", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const config = yield* ServerConfig.ServerConfig;
    yield* Layer.build(
      SharedChromeTab.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ServerConfig.ServerConfig, {
              ...config,
              mode: "desktop",
              desktopBrowserFd: 6,
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(environmentId),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: (requested) =>
                Effect.succeed(requested === thread.id ? thread : null),
            }),
          ),
        ),
        Layer.provide(Layer.succeed(HostProcess.Platform, "win32")),
        Layer.provide(
          Layer.succeed(HostProcess.Environment, {
            LOCALAPPDATA: dir,
            T3CODE_CHROME_TAB_BRIDGE: "1",
          }),
        ),
      ),
    );

    yield* Effect.scoped(
      Effect.gen(function* () {
        const native = yield* connectNative(
          dir,
          formatHostedThreadLink(
            { environmentId: EnvironmentId.make("other"), threadId },
            "Wrong thread",
          ),
        );
        expect(yield* native.receive).toMatchObject({
          type: "error",
          message: expect.stringContaining("this desktop"),
        });
      }),
    );
    const native = yield* connectNative(
      dir,
      formatHostedThreadLink({ environmentId, threadId }, "Chrome fixture"),
    );
    const ready = yield* native.receive;
    expect(ready).toMatchObject({ type: "ready", tabId: expect.stringMatching(/^shared-chrome-/) });

    const broker = yield* Broker.PreviewAutomationBroker;
    const pending = yield* broker
      .invoke({
        scope: {
          environmentId,
          capabilities: new Set(["preview"]),
          issuedAt: 1,
          requestNamespace: "test-session",
          thread: { threadId, providerSessionId: "test-session", providerInstanceId },
          client: undefined,
        },
        operation: "status",
        input: {},
      })
      .pipe(Effect.forkScoped);
    const request = yield* native.receive;
    expect(request).toMatchObject({
      type: "request",
      request: { requestId: "preview-0", operation: "status", tabId: ready.tabId },
    });
    const result = { tabId: ready.tabId, available: true };
    yield* native.send({ requestId: "preview-0", ok: true, result });
    expect(yield* Fiber.join(pending)).toEqual(result);

    const background = yield* connectNative(dir);
    expect(yield* background.receive).toEqual({ type: "ready" });
    const open = {
      scope: {
        environmentId,
        capabilities: new Set(["preview"] as const),
        issuedAt: 1,
        requestNamespace: "test-session",
        thread: { threadId, providerSessionId: "test-session", providerInstanceId },
        client: undefined,
      },
      operation: "open",
      browser: "chrome",
      input: { url: "https://example.test/" },
    } as const;
    const refused = yield* broker
      .invoke({
        ...open,
        scope: {
          ...open.scope,
          thread: { ...open.scope.thread, threadId: ThreadId.make("not-local") },
        },
      })
      .pipe(Effect.asVoid, Effect.flip);
    expect(refused._tag).toBe("PreviewAutomationRemoteUnavailableError");
    const opening = yield* broker.invoke(open).pipe(Effect.forkScoped);
    expect(yield* background.receive).toMatchObject({
      type: "request",
      request: {
        requestId: "preview-2",
        operation: "open",
        input: { url: "https://example.test/" },
      },
    });
    const task = { tabId: "task-chrome-fixture", available: true };
    yield* background.send({ requestId: "preview-2", ok: true, result: task });
    expect(yield* Fiber.join(opening)).toEqual(task);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.ServerConfig.layerTest(".", { prefix: "chrome-tab-bridge-" }),
        Broker.layer.pipe(Layer.provide(NodeCrypto.layer)),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);
