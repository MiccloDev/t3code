import type { WindowAssistantRequest, WindowAssistantResponse } from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createWindowAssistant } from "./windowAssistantSession";
import { sampleWindow } from "./windowFrames";

vi.mock("./windowFrames", async (importOriginal) => {
  const frames = await importOriginal<typeof import("./windowFrames")>();
  return {
    ...frames,
    sampleWindow: vi.fn(),
    visionFrame: () => ({ width: 640, height: 360, image: "inference", preview: "review" }),
  };
});
const answer = {
  kind: "step",
  step: { action: "wait", x: 0, y: 0, text: "", note: "Looking for changes" },
  proposal: null,
} as const;
const options = { mode: "watch", goal: "Has it finished?", model: "local" } as const;

function fixture() {
  const review = vi.fn();
  const phase = vi.fn();
  const analyze = vi.fn(async (): Promise<WindowAssistantResponse> => answer);
  const invoke = vi.fn(async (request: WindowAssistantRequest): Promise<WindowAssistantResponse> =>
    request.kind === "analyze" ? analyze() : { kind: "ok" },
  );
  const driver = createWindowAssistant({
    video: { videoWidth: 640, videoHeight: 360 } as HTMLVideoElement,
    session: "fixture",
    invoke,
    phase,
    review,
  });
  return { driver, review, phase, analyze, invoke };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(sampleWindow).mockReturnValue(new Uint8ClampedArray(40));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("skips static frames, avoids overlapping reads and discards late replies on stop", async () => {
  const { driver, review, analyze, invoke } = fixture();
  driver.start(options);
  await vi.advanceTimersByTimeAsync(4500);
  expect(analyze).toHaveBeenCalledOnce();
  expect(review).toHaveBeenCalledExactlyOnceWith({ image: "review", step: answer.step });
  const delayed = Promise.withResolvers<WindowAssistantResponse>();
  analyze.mockReturnValueOnce(delayed.promise);
  vi.mocked(sampleWindow).mockReturnValue(new Uint8ClampedArray(40).fill(200));
  await vi.advanceTimersByTimeAsync(6000);
  expect(analyze).toHaveBeenCalledTimes(2);
  driver.dispose();
  delayed.resolve(answer);
  await vi.advanceTimersByTimeAsync(3000);
  expect(review).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenLastCalledWith({ kind: "disconnect", session: "fixture" });
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for approval and rechecks even a visually identical window after a keyboard step", async () => {
  const { driver, phase, analyze } = fixture();
  analyze.mockResolvedValueOnce({
    ...answer,
    step: { ...answer.step, action: "tab" },
    proposal: "tab",
  });
  driver.start({ ...options, mode: "control" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(phase).toHaveBeenLastCalledWith("confirm");
  expect(analyze).toHaveBeenCalledOnce();
  await driver.approve();
  await vi.advanceTimersByTimeAsync(1500);
  expect(analyze).toHaveBeenCalledTimes(2);
  driver.dispose();
});

it("uses only local speech and cuts off playback on pause", async () => {
  const { driver } = fixture();
  const speak = vi.fn(),
    cancel = vi.fn();
  const voice = { localService: true, lang: "en-US" };
  vi.stubGlobal("window", {
    speechSynthesis: {
      speak,
      cancel,
      getVoices: () => [{ localService: false, lang: "en-US" }, voice],
    },
  });
  vi.stubGlobal("navigator", { language: "en-US" });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(readonly text: string) {}
    },
  );
  driver.start({ ...options, mode: "collaborate" });
  await vi.advanceTimersByTimeAsync(0);
  expect(speak).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ voice, text: answer.step.note }),
  );
  driver.pause();
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  driver.dispose();
});
