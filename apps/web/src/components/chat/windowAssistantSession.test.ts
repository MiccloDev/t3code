import { expect, it } from "vite-plus/test";
import { readTaskReply, readWindowSteps } from "./windowAssistantSession";
import { changedFrame } from "./windowFrames";

const frame = { token: "abcdef123456", goal: 'Type "hello"' };
const readWindowStep = (reply: string, input: typeof frame) =>
  readWindowSteps(reply, input)?.[0] ?? null;
it("reads the complete calculation in order and rejects invalid sequences as a whole", () => {
  const parse = (body: string, goal = "Do 2+2.") =>
    readWindowSteps(`I propose 2 + 2 =.\n\n[t3-${frame.token}]: #${body}`, { ...frame, goal });
  const plan = "click-261-833_click-603-833_click-261-833_click-603-943";
  expect(parse(plan)?.map(({ x, y }) => [x, y])).toEqual([
    [261, 833],
    [603, 833],
    [261, 833],
    [603, 943],
  ]);
  expect(parse(plan, "Show me how to add")).toBeNull();
  expect(parse(plan, "What is this?")).toBeNull();
  for (const invalid of [
    "click-2-3_bad",
    "click-2-3_point-3-4",
    "click-2-3_click-1001-5",
    Array(17).fill("click-1-1").join("_"),
  ])
    expect(parse(invalid)).toBeNull();
});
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

it("separates task navigation from review, completed tasks, stale and malformed replies", () => {
  const result = (s: string) => readTaskReply("[t3-abcdef123456]: #" + s, frame)?.kind;
  expect(result("next-click-200-300")).toBe("advance");
  expect(result("click-200-300")).toBe("review");
  expect(result("next-click-200-300_click-500-500")).toBe("invalid");
  expect(result("done")).toBe("done");
  expect(readTaskReply("[t3-000000000000]: #next-click-200-300", frame)).toBeUndefined();
});
