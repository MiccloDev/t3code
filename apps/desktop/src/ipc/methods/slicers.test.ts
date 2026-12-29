import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { SlicerId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { findSlicers, openInSlicer } from "./slicers.ts";

const RUNNING = ChildProcessSpawner.makeHandle({
  pid: ChildProcessSpawner.ProcessId(1),
  exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
  exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
  isRunning: Effect.succeed(true),
  kill: () => Effect.void,
  unref: Effect.succeed(Effect.void),
  stdin: Sink.drain,
  stdout: Stream.empty,
  stderr: Stream.empty,
  all: Stream.empty,
  getInputFd: () => Sink.drain,
  getOutputFd: () => Stream.empty,
});

it.effect.each([
  { platform: "win32", install: ["Programs", "OrcaSlicer", "orca-slicer.exe"] },
  { platform: "darwin", install: ["Applications", "OrcaSlicer.app"] },
] as const)("opens a copy of the model in a slicer that is installed on $platform", (host) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const install = path.join(home, ...host.install);
    yield* fs.makeDirectory(install, { recursive: true });

    const started: Array<ReadonlyArray<unknown>> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        if (ChildProcess.isStandardCommand(command))
          started.push([command.command, ...command.args]);
        return RUNNING;
      }),
    );
    const onHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcess.Platform, host.platform),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, {
          ProgramFiles: path.join(home, "Programs"),
        }),
      );
    const open = (slicer: SlicerId, name: string) =>
      onHost(openInSlicer.handler({ slicer, name, model: new Uint8Array([80, 75, 3, 4]) }));

    assert.include(yield* onHost(findSlicers.handler(undefined)), "orca-slicer");
    assert.isTrue(yield* open("orca-slicer", "../Desk lamp: plate 2"));
    const file = String(started[0]!.at(-1));
    assert.deepEqual(started, [
      host.platform === "darwin" ? ["open", "-a", install, file] : [install, file],
    ]);
    assert.strictEqual(path.basename(file), "-Desk-lamp-plate-2.3mf");
    assert.deepEqual([...(yield* fs.readFile(file))], [80, 75, 3, 4]);
    yield* fs.remove(path.dirname(file), { recursive: true });

    yield* fs.remove(install, { recursive: true });
    if (host.platform === "win32") {
      assert.deepEqual(yield* onHost(findSlicers.handler(undefined)), []);
      assert.isFalse(yield* open("orca-slicer", "Desk lamp"));
      assert.lengthOf(started, 1);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
