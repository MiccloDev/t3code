import { BUILD3D_TIMEOUT_MS } from "@t3tools/shared/build3d";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Build3DWorkerTask } from "./build3d.worker";

class FakeWorker extends EventTarget {
  readonly tasks: unknown[] = [];
  terminated = false;

  postMessage(task: unknown): void {
    this.tasks.push(task);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(data: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const build = (cadScript: string): Build3DWorkerTask => ({
  kind: "compile",
  source: { kind: "cad", cadScript },
});

async function setup() {
  const workers: FakeWorker[] = [];
  vi.stubGlobal(
    "Worker",
    class extends FakeWorker {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
  vi.resetModules();
  const { runBuild3DTask } = await import("./build3dWorkerClient");
  return { runBuild3DTask, workers };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs builds one at a time and replaces a worker whose build hung or failed", async () => {
  const { runBuild3DTask, workers } = await setup();
  const hung = runBuild3DTask(build("hangs"));
  expect(workers.map(({ tasks }) => tasks)).toEqual([[build("hangs")]]);
  const failed = runBuild3DTask(build("fails"));
  const first = runBuild3DTask(build("works"));
  const second = runBuild3DTask(build("works too"));

  const hungError = expect(hung).rejects.toThrow("This build took too long");
  await vi.advanceTimersByTimeAsync(BUILD3D_TIMEOUT_MS);
  await hungError;
  expect(workers.map(({ terminated }) => terminated)).toEqual([true, false]);

  workers[1]!.reply({ value: { ok: false } });
  await expect(failed).resolves.toEqual({ ok: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(workers.map(({ terminated }) => terminated)).toEqual([true, true, false]);

  workers[2]!.reply({ value: { ok: true } });
  await expect(first).resolves.toEqual({ ok: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(workers).toHaveLength(3);
  expect(workers[2]!.tasks).toEqual([build("works"), build("works too")]);

  workers[2]!.reply({ value: { ok: true } });
  await expect(second).resolves.toEqual({ ok: true });
});

it("cuts a superseded build short and never starts one that is still waiting", async () => {
  const { runBuild3DTask, workers } = await setup();
  const superseded = new AbortController();
  const running = runBuild3DTask(build("running"), superseded.signal);
  const waiting = runBuild3DTask(build("waiting"), superseded.signal);
  const latest = runBuild3DTask(build("latest"));
  const stopped = Promise.all([
    expect(running).rejects.toThrow(),
    expect(waiting).rejects.toThrow(),
  ]);

  await vi.advanceTimersByTimeAsync(0);
  superseded.abort();
  await vi.advanceTimersByTimeAsync(1_000);
  await stopped;
  expect(workers.map(({ tasks }) => tasks)).toEqual([[build("running")], [build("latest")]]);

  workers[1]!.reply({ value: { ok: true } });
  await expect(latest).resolves.toEqual({ ok: true });
});
