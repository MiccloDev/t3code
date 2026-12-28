import { BUILD3D_TIMEOUT_MS } from "@t3tools/shared/build3d";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type {
  Build3DWorkerResponse,
  Build3DWorkerResults,
  Build3DWorkerTask,
} from "./build3d.worker";

/** How long a build that is no longer wanted may keep a warm worker busy. */
const SUPERSEDED_GRACE_MS = 1_000;

let worker: Worker | null = null;
/** The newest task that has not finished; null when the worker is idle. */
let lastTask: Promise<void> | null = null;

/** Loads the engines, unless they are loaded. Call it when a build is about to be opened. */
export function startBuild3DEngine(): Worker {
  worker ??= new Worker(new URL("./build3d.worker.ts", import.meta.url), { type: "module" });
  return worker;
}

function discardWorker(): void {
  worker?.terminate();
  worker = null;
}

async function runInWorker(
  task: Build3DWorkerTask,
  signal: AbortSignal | undefined,
): Promise<Build3DWorkerResults[Build3DWorkerTask["kind"]]> {
  signal?.throwIfAborted();
  const activeWorker = startBuild3DEngine();
  const settled = new AbortController();
  try {
    const value = await new Promise<Build3DWorkerResults[Build3DWorkerTask["kind"]]>(
      (resolve, reject) => {
        const stopAfter = (delayMs: number) => {
          const timer = setTimeout(
            () =>
              reject(new Error(m(msg("This build took too long. Try fewer or simpler shapes.")))),
            delayMs,
          );
          settled.signal.addEventListener("abort", () => clearTimeout(timer));
        };
        stopAfter(BUILD3D_TIMEOUT_MS);
        signal?.addEventListener("abort", () => stopAfter(SUPERSEDED_GRACE_MS), {
          signal: settled.signal,
        });
        activeWorker.addEventListener(
          "message",
          ({ data }: MessageEvent<Build3DWorkerResponse>) =>
            "error" in data ? reject(new Error(data.error)) : resolve(data.value),
          { signal: settled.signal },
        );
        activeWorker.addEventListener(
          "error",
          () => reject(new Error(m(msg("The 3D Build engine could not start.")))),
          { signal: settled.signal },
        );
        activeWorker.postMessage(task, []);
      },
    );
    // A failed build can leave the geometry engines corrupt or holding gigabytes.
    if ("ok" in value && !value.ok) discardWorker();
    return value;
  } catch (error) {
    discardWorker();
    throw error;
  } finally {
    settled.abort();
  }
}

/**
 * Runs agent-written builds one at a time, off the page's thread and in a worker that is replaced
 * when a build hangs or fails. Aborting skips a waiting task and cuts a running one short.
 */
export function runBuild3DTask<Task extends Build3DWorkerTask>(
  task: Task,
  signal?: AbortSignal,
): Promise<Build3DWorkerResults[Task["kind"]]> {
  // An idle worker starts right away: a promise would wait for whatever the page does next.
  const result = lastTask
    ? lastTask.then(() => runInWorker(task, signal))
    : runInWorker(task, signal);
  const finished = result
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (lastTask === finished) lastTask = null;
    });
  lastTask = finished;
  return result as Promise<Build3DWorkerResults[Task["kind"]]>;
}
