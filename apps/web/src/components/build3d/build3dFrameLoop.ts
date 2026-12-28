export interface FrameLoop {
  /** Draws in the next animation frame. Asking again before then changes nothing. */
  readonly request: () => void;
  readonly stop: () => void;
}

/**
 * Draws when asked to, and then for as long as `draw` returns true. `draw` gets the seconds since
 * the frame before it, kept short enough that nothing jumps after a pause.
 */
export function createFrameLoop(draw: (seconds: number) => boolean): FrameLoop {
  let frame: number | null = null;
  let last: number | null = null;
  let stopped = false;
  const request = () => {
    if (stopped || frame !== null) return;
    frame = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    frame = null;
    const seconds = last === null ? 0 : (now - last) / 1000;
    last = now;
    if (draw(Math.min(0.08, Math.max(0.001, seconds)))) request();
    if (frame === null) last = null;
  };
  return {
    request,
    stop: () => {
      stopped = true;
      if (frame !== null) cancelAnimationFrame(frame);
    },
  };
}
