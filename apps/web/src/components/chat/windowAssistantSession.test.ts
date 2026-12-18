import { expect, it } from "vite-plus/test";
import { readWindowStep } from "./windowAssistantSession";
import { changedFrame } from "./windowFrames";

const frame = { token: "abcdef123456", goal: 'Type "hello"' };
const read = (action: string) =>
  readWindowStep(`Review this step.\n\n[t3-${frame.token}]: #${action}`, frame);
it("only interprets a final marker for the last shared frame", () => {
  expect(read("click-950-15")).toMatchObject({ action: "click", x: 950, y: 15 });
  expect(read("point-0-1000")).toMatchObject({ action: "point", x: 0, y: 1000 });
  for (const marker of ["click-1001-0", "click-1-2 followed by text", "execute-0-0", "click--1-2"])
    expect(read(marker)).toBeNull();
  expect(readWindowStep("[t3-000000000000]: #click-100-200", frame)).toBeNull();
  expect(readWindowStep("Look for File in the menu.", frame)).toBeNull();
});
it("keeps observation read-only and converts clicks to pointers when the user asks for guidance", () => {
  const response = "[t3-abcdef123456]: #click-500-300";
  for (const goal of ["What is the blue button called?", "Don't click the button"]) {
    expect(readWindowStep(response, { ...frame, goal })).toBeNull();
  }
  expect(
    readWindowStep(response, { ...frame, goal: "Can you show me where to save?" }),
  ).toMatchObject({ action: "point", x: 500, y: 300 });
  expect(
    readWindowStep("[t3-abcdef123456]: #enter-0-0", { ...frame, goal: "Guide me" }),
  ).toBeNull();
});
it("only takes text from the user's own quoted instructions", () => {
  expect(read("type-0-0")?.text).toBe("hello");
  expect(
    readWindowStep("[t3-abcdef123456]: #type-0-0", { ...frame, goal: "say hello" }),
  ).toBeNull();
});
it("detects stale approval frames while tolerating capture noise", () => {
  const sample = new Uint8ClampedArray(40);
  expect(
    changedFrame(
      sample,
      sample.map(() => 1),
    ),
  ).toBe(false);
  expect(
    changedFrame(
      sample,
      sample.map(() => 128),
    ),
  ).toBe(true);
});
