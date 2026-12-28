import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BUILD3D_TIMEOUT_MS } from "@t3tools/shared/build3d";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as Build3DPreview from "./Build3DPreview.ts";

it.effect("kills a build that never finishes", () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const started = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>();
    const observedSpawner = ChildProcessSpawner.make((command) =>
      spawner.spawn(command).pipe(Effect.tap((child) => Deferred.succeed(started, child))),
    );
    const build = yield* Build3DPreview.Build3DPreview.pipe(
      Effect.flatMap((preview) =>
        preview.compile({
          language: "t3-cad",
          // One engine call that sorts four billion empty slots, which no script limit can stop.
          text: "const slots = []; slots.length = 2 ** 32 - 1; slots.sort();",
          appearance: "light",
        }),
      ),
      Effect.flip,
      Effect.provide(
        Build3DPreview.layer.pipe(
          Layer.provide(ProcessRunner.layer),
          Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, observedSpawner)),
        ),
      ),
      Effect.forkChild,
    );

    const child = yield* Deferred.await(started);
    yield* TestClock.adjust(BUILD3D_TIMEOUT_MS);
    const error = yield* Fiber.join(build);
    assert.equal(error._tag, "Build3DPreviewTimeoutError");
    assert.isFalse(yield* child.isRunning);
  }).pipe(Effect.provide(NodeServices.layer)),
);
