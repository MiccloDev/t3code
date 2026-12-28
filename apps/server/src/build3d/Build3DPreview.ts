import { BUILD3D_TIMEOUT_MS } from "@t3tools/shared/build3d";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";

/** The hidden bin.ts subcommand that runs `build3dPreviewWorker.ts`. */
const WORKER_COMMAND = "__build3d-preview";
const MAX_REPORT_BYTES = 64 * 1024 * 1024;

const Build3DPreviewRequest = Schema.Struct({
  language: Schema.Literals(["t3-cad", "t3-3d"]),
  text: Schema.String,
  appearance: Schema.Literals(["light", "dark"]),
});
export type Build3DPreviewRequest = typeof Build3DPreviewRequest.Type;

export const Build3DPreviewReport = Schema.Struct({
  ok: Schema.Boolean,
  parseError: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(
    Schema.Struct({
      partCount: Schema.Int,
      printableCount: Schema.Int,
      hardwareCount: Schema.Int,
      widthMm: Schema.Number,
      heightMm: Schema.Number,
      depthMm: Schema.Number,
      minY: Schema.Number,
      fitsStandardBed: Schema.Boolean,
      estimatedPlaGrams: Schema.optional(Schema.Number),
      totalMassGrams: Schema.optional(Schema.Number),
      stable: Schema.optional(Schema.Boolean),
      stabilityMarginMm: Schema.optional(Schema.Number),
      minClearanceMm: Schema.optional(Schema.NullOr(Schema.Number)),
      fusedCount: Schema.optional(Schema.Int),
      usedBrep: Schema.optional(Schema.Boolean),
      totalTriangles: Schema.optional(Schema.Int),
    }),
  ),
  diagnostics: Schema.Array(
    Schema.Struct({
      severity: Schema.Literals(["error", "warning", "info"]),
      code: Schema.String,
      partIds: Schema.Array(Schema.String),
      message: Schema.String,
    }),
  ),
});

const WorkerReply = Schema.Struct({
  ...Build3DPreviewReport.fields,
  /** The page that shows the build. Absent when the source did not compile. */
  html: Schema.optional(Schema.String),
});
export type Build3DWorkerReply = typeof WorkerReply.Type;

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Build3DPreviewRequest));
const decodeWorkerReply = Schema.decodeEffect(Schema.fromJsonString(WorkerReply));

class Build3DPreviewTimeoutError extends Schema.TaggedError<Build3DPreviewTimeoutError>()(
  "Build3DPreviewTimeoutError",
  { timeoutMs: Schema.Number },
) {
  override get message(): string {
    return `The build took longer than ${this.timeoutMs / 1000} seconds and was stopped. Use \`edits\` to make its shapes fewer or simpler.`;
  }
}

class Build3DPreviewWorkerError extends Schema.TaggedError<Build3DPreviewWorkerError>()(
  "Build3DPreviewWorkerError",
  { exitCode: Schema.optional(Schema.Number), cause: Schema.Defect() },
) {
  override get message(): string {
    return "The 3D Build engine stopped before it finished. A shape may be too large or too detailed: change it with `edits`.";
  }
}

export type Build3DPreviewError = Build3DPreviewTimeoutError | Build3DPreviewWorkerError;

export class Build3DPreview extends Context.Service<
  Build3DPreview,
  {
    /** Compiles and checks an agent-written build in a process that is killed if it hangs. */
    readonly compile: (
      request: Build3DPreviewRequest,
    ) => Effect.Effect<Build3DWorkerReply, Build3DPreviewError>;
  }
>()("t3/build3d/Build3DPreview") {}

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const executable = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = yield* path
    .fromFileUrl(
      new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
    )
    .pipe(Effect.orDie);
  // A precise CAD build can use several hundred megabytes.
  const lock = yield* Semaphore.make(2);

  const compile = Effect.fn("Build3DPreview.compile")(function* (request: Build3DPreviewRequest) {
    const result = yield* processRunner
      .run({
        command: executable,
        args: [...(isExecutable ? [] : [entry]), WORKER_COMMAND],
        env: { ELECTRON_RUN_AS_NODE: "1" },
        stdin: encodeRequest(request),
        timeout: BUILD3D_TIMEOUT_MS,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: MAX_REPORT_BYTES,
      })
      .pipe(Effect.mapError((cause) => new Build3DPreviewWorkerError({ cause })));
    if (result.timedOut) {
      return yield* new Build3DPreviewTimeoutError({ timeoutMs: BUILD3D_TIMEOUT_MS });
    }
    return yield* decodeWorkerReply(result.stdout).pipe(
      Effect.mapError(
        (cause) =>
          new Build3DPreviewWorkerError({
            ...(result.code === null ? {} : { exitCode: result.code }),
            cause: result.stderr || cause,
          }),
      ),
    );
  }, lock.withPermits(1));

  return Build3DPreview.of({ compile });
});

export const layer = Layer.effect(Build3DPreview, make);
