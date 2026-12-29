import { expect, it } from "vite-plus/test";
import { createPacer } from "./build3dPathTracer";

/** Draws for a while on a card that needs `tile` per tile. Gives the last frames, in seconds. */
function draw({ refresh, tile }: { readonly refresh: number; readonly tile: number }) {
  const tilesFor = createPacer(16);
  const frames: { readonly seconds: number; readonly tiles: number }[] = [];
  let seconds = 0.001;
  for (let frame = 0; frame < 600; frame += 1) {
    const tiles = tilesFor(seconds);
    seconds = Math.max(1, Math.ceil((tiles * tile) / refresh)) * refresh;
    frames.push({ seconds, tiles });
  }
  const last = frames.slice(300);
  const mean = (pick: (frame: (typeof last)[number]) => number) =>
    last.reduce((sum, frame) => sum + pick(frame), 0) / last.length;
  return { seconds: mean((frame) => frame.seconds), tiles: mean((frame) => frame.tiles) };
}

it.each([
  { card: "fast", refresh: 1 / 240, tile: 0.0018, framesPerSecond: 60, tiles: 3 },
  {
    card: "fast, on a common screen",
    refresh: 1 / 60,
    tile: 0.0005,
    framesPerSecond: 59,
    tiles: 15,
  },
  { card: "modest", refresh: 1 / 60, tile: 0.004, framesPerSecond: 45, tiles: 3 },
  { card: "slow", refresh: 1 / 60, tile: 0.09, framesPerSecond: 9, tiles: 1 },
])("keeps the page smooth on a $card card", ({ refresh, tile, framesPerSecond, tiles }) => {
  const result = draw({ refresh, tile });
  expect(1 / result.seconds).toBeGreaterThanOrEqual(framesPerSecond);
  expect(result.tiles).toBeGreaterThanOrEqual(tiles);
});
