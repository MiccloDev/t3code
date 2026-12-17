// @effect-diagnostics nodeBuiltinImport:off -- Keep the loopback endpoint's signing key in process memory.
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { PreviewAutomationResponse, PreviewTabId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseThreadLinkHref, replaceThreadLinks } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const token = () => NodeCrypto.randomBytes(32).toString("hex");
const Token = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeChallenge = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ challenge: Token })),
);
const decodeShare = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ threadLink: Schema.String.check(Schema.isMaxLength(2048)) }),
      Schema.Struct({ background: Schema.Literal(true) }),
    ]),
  ),
);
const decodeReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      requestId: PreviewAutomationResponse.fields.requestId,
      ok: PreviewAutomationResponse.fields.ok,
      result: PreviewAutomationResponse.fields.result,
      error: PreviewAutomationResponse.fields.error,
    }),
  ),
);

function parseShareLink(value: string): ReturnType<typeof parseThreadLinkHref> {
  const text = value.trim();
  const href = parseThreadLinkHref(text);
  if (href) return href;
  let selected: ReturnType<typeof parseThreadLinkHref> = null;
  const replaced = replaceThreadLinks(text, (link) => {
    selected = link;
    return "\u0000";
  });
  return replaced === "\u0000" ? selected : null;
}

const run = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const config = yield* ServerConfig.ServerConfig;
  if (
    platform !== "win32" ||
    config.mode !== "desktop" ||
    config.desktopBrowserFd === undefined ||
    env.T3CODE_CHROME_TAB_BRIDGE !== "1" ||
    !env.LOCALAPPDATA
  )
    return;

  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  const eligibleThread = Effect.fn("SharedChromeTab.eligibleThread")(function* (
    threadId: Parameters<typeof threads.getThreadShell>[0],
  ) {
    const thread = yield* threads.getThreadShell(threadId);
    return (
      !!thread &&
      thread.deletedAt === null &&
      thread.archivedAt === null &&
      !thread.linkOrigin &&
      !thread.delegatedFrom &&
      !thread.workflowRun
    );
  });
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!path.isAbsolute(env.LOCALAPPDATA)) return;
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const endpoint = `/${token()}`;
  const server = yield* NodeSocketServer.makeWebSocket({
    host: "127.0.0.1",
    port: 0,
    path: endpoint,
    maxPayload: 512 * 1024,
    verifyClient: ({ origin }: { origin: string | undefined }) => !origin,
  });
  if (server.address._tag !== "InetAddressV4") return;
  const directory = path.join(env.LOCALAPPDATA, "T3CodeChromeBridge");
  const pending = path.join(directory, `bridge-${token()}.json`);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(
    pending,
    yield* encodeMessage({
      port: server.address.port,
      endpoint,
      publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    }),
    { flag: "wx" },
  );
  yield* fs
    .rename(pending, path.join(directory, "bridge.json"))
    .pipe(Effect.ensuring(fs.remove(pending, { force: true }).pipe(Effect.ignore)));

  let shared = false;
  let backgroundConnected = false;
  const decoder = new TextDecoder();
  yield* server
    .run((socket) =>
      Effect.gen(function* () {
        const writer = yield* socket.writer;
        const reader = yield* socket.reader;
        const send = (value: unknown) => encodeMessage(value).pipe(Effect.flatMap(writer.write));
        const inbox = yield* Queue.dropping<string>(1);
        const readSocket = Stream.fromPull(Effect.succeed(reader.pull)).pipe(
          Stream.runForEach((frame) =>
            Queue.offer(inbox, typeof frame === "string" ? frame : decoder.decode(frame)).pipe(
              Effect.flatMap((offered) => (offered ? Effect.void : Effect.interrupt)),
            ),
          ),
        );
        const receive = Queue.take(inbox);
        const share = Effect.gen(function* () {
          const { challenge } = yield* receive.pipe(
            Effect.flatMap(decodeChallenge),
            Effect.timeout("5 seconds"),
          );
          yield* send({
            proof: NodeCrypto.sign(null, Buffer.from(challenge), privateKey).toString("base64"),
          });
          const mode = yield* receive.pipe(
            Effect.flatMap(decodeShare),
            Effect.timeout("5 seconds"),
          );
          const relay = Effect.fn("SharedChromeTab.relay")(function* (
            clientId: string,
            tabId?: PreviewTabId,
            threadId?: Parameters<typeof threads.getThreadShell>[0],
          ) {
            const events = yield* broker.connect(
              {
                clientId,
                environmentId,
                supportedOperations: tabId
                  ? ["status", "snapshot", "click", "type"]
                  : [
                      "open",
                      "navigate",
                      "status",
                      "snapshot",
                      "click",
                      "type",
                      "upload",
                      "evaluate",
                      "close",
                    ],
              },
              tabId && threadId ? { sharedChromeTab: { threadId, tabId } } : { taskChrome: true },
            );
            yield* Stream.runForEach(events, (event) => {
              if (event.type === "connected") return send({ type: "ready", tabId });
              return Effect.gen(function* () {
                if (!tabId && !(yield* eligibleThread(event.request.threadId))) {
                  yield* broker.respond({
                    clientId,
                    connectionId: event.connectionId,
                    requestId: event.request.requestId,
                    ok: false,
                    error: {
                      _tag: "PreviewAutomationUnavailableError",
                      message: "This is not an active local thread.",
                    },
                  });
                  return;
                }
                yield* send({ type: "request", request: event.request });
                const reply = yield* receive.pipe(
                  Effect.flatMap(decodeReply),
                  Effect.timeout(
                    event.request.operation === "snapshot" ? "12 seconds" : "5 seconds",
                  ),
                );
                if (reply.requestId !== event.request.requestId) return yield* Effect.interrupt;
                yield* broker.respond({ ...reply, clientId, connectionId: event.connectionId });
              });
            });
          });
          if ("background" in mode) {
            if (backgroundConnected) {
              yield* send({
                type: "error",
                message: "Another Chrome profile is already connected.",
              });
              return;
            }
            backgroundConnected = true;
            yield* Effect.ensuring(
              relay(`chrome-task-host-${NodeCrypto.randomUUID()}`),
              Effect.sync(() => {
                backgroundConnected = false;
              }),
            );
            return;
          }
          const ref = parseShareLink(mode.threadLink);
          if (ref?.environmentId !== environmentId) {
            yield* send({
              type: "error",
              message: "Paste a link to a thread on this desktop environment.",
            });
            return;
          }
          if (!(yield* eligibleThread(ref.threadId))) {
            yield* send({ type: "error", message: "This thread is not an active local thread." });
            return;
          }
          if (shared) {
            yield* send({
              type: "error",
              message: "Disconnect the currently shared Chrome tab first.",
            });
            return;
          }
          shared = true;
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              shared = false;
            }),
          );
          const tabId = PreviewTabId.make(
            `${PreviewAutomationBroker.SHARED_CHROME_TAB_PREFIX}${NodeCrypto.randomUUID()}`,
          );
          yield* relay(tabId, tabId, ref.threadId).pipe(Effect.timeout("15 minutes"));
        });
        // Keep reading while idle so a Chrome disconnect immediately unregisters the host.
        yield* Effect.raceFirst(share, readSocket);
      }).pipe(Effect.scoped, Effect.ignore),
    )
    .pipe(Effect.forkScoped);
});

export const layer = Layer.effectDiscard(
  run.pipe(
    Effect.catch(() => Effect.logWarning("Could not start the optional Chrome tab bridge.")),
  ),
);
