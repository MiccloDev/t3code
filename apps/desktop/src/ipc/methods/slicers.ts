import { DesktopOpenInSlicerInputSchema, SLICERS, SlicerId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

const INSTALLS: Readonly<
  Record<
    SlicerId,
    {
      /** Under "Program Files", where the installers for Windows put them. */
      readonly windows: readonly [string, ...string[]];
      readonly mac: string;
      readonly command: string;
    }
  >
> = {
  "bambu-studio": {
    windows: ["Bambu Studio", "bambu-studio.exe"],
    mac: "BambuStudio.app",
    command: "bambu-studio",
  },
  "orca-slicer": {
    windows: ["OrcaSlicer", "orca-slicer.exe"],
    mac: "OrcaSlicer.app",
    command: "orca-slicer",
  },
  "prusa-slicer": {
    windows: ["Prusa3D", "PrusaSlicer", "prusa-slicer.exe"],
    mac: "PrusaSlicer.app",
    command: "prusa-slicer",
  },
};

/** The program or Mac app of an installed slicer. */
const locateSlicer = Effect.fn("desktop.slicers.locate")(function* (slicer: SlicerId) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const { windows, mac, command } = INSTALLS[slicer];
  const candidates =
    platform === "win32"
      ? [env.ProgramW6432, env.ProgramFiles].flatMap((folder) =>
          folder ? [path.join(folder, ...windows)] : [],
        )
      : platform === "darwin"
        ? [path.join(yield* HostProcess.HomeDirectory, "Applications"), "/Applications"].map(
            (folder) => path.join(folder, mac),
          )
        : [];
  for (const candidate of candidates) {
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate;
  }
  // A Mac opens files with an app, not with a command.
  return platform === "darwin" ? null : yield* resolveCommandPath(command, { env });
});

export const findSlicers = makeIpcMethod({
  channel: IpcChannels.FIND_SLICERS_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Array(SlicerId),
  handler: Effect.fn("desktop.ipc.slicers.find")(function* () {
    const places = yield* Effect.forEach(SLICERS, ({ id }) => locateSlicer(id), {
      concurrency: "unbounded",
    });
    return SLICERS.flatMap(({ id }, index) => (places[index] === null ? [] : [id]));
  }),
});

/** Starts a slicer with a model and leaves it running, also after this app quits. */
export const openInSlicer = makeIpcMethod({
  channel: IpcChannels.OPEN_IN_SLICER_CHANNEL,
  payload: DesktopOpenInSlicerInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.slicers.open")(
    function* ({ slicer, name, model }) {
      const place = yield* locateSlicer(slicer);
      if (place === null) return false;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const folder = yield* fs.makeTempDirectory({ prefix: "t3code-slicer-" });
      const file = path.join(
        folder,
        `${name.replace(/[^\w-]+/g, "-").slice(0, 80) || "model"}.3mf`,
      );
      yield* fs.writeFile(file, model);
      if ((yield* HostProcess.Platform) === "darwin") {
        return (yield* spawner.exitCode(ChildProcess.make("open", ["-a", place, file]))) === 0;
      }
      const slicerProcess = yield* spawner.spawn(
        ChildProcess.make(place, [file], {
          cwd: folder,
          detached: true,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      );
      yield* slicerProcess.unref.pipe(Effect.asVoid);
      return true;
    },
    Effect.scoped,
    Effect.catch((cause) =>
      Effect.logWarning("Could not open a model in a slicer.", { cause }).pipe(Effect.as(false)),
    ),
  ),
});
