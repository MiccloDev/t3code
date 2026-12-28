import { afterEach, expect, it, vi } from "vite-plus/test";
import { createFrameLoop } from "./build3dFrameLoop";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Stands in for the browser's frames; the returned function runs the ones that are due. */
function manualFrames() {
  let queued: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => queued.push(callback));
  return (now: number) => {
    const due = queued;
    queued = [];
    for (const callback of due) callback(now);
  };
}

it("draws once per frame while the drawing itself keeps asking for the next one", () => {
  const nextFrame = manualFrames();
  let draws = 0;
  // The camera controls report every glide of the camera, also the ones made while drawing.
  const loop = createFrameLoop(() => {
    draws += 1;
    loop.request();
    return true;
  });
  loop.request();
  loop.request();
  const perFrame = [1000, 1004, 1008, 1012].map((now) => {
    draws = 0;
    nextFrame(now);
    return draws;
  });
  expect(perFrame).toEqual([1, 1, 1, 1]);
});

it("counts the time between frames, but not a pause", () => {
  const nextFrame = manualFrames();
  const steps: number[] = [];
  const loop = createFrameLoop((seconds) => steps.push(seconds) % 2 === 1);
  loop.request();
  nextFrame(1000);
  nextFrame(1020);
  loop.request();
  nextFrame(9000);
  nextFrame(9500);
  expect(steps).toEqual([0.001, 0.02, 0.001, 0.08]);
});
