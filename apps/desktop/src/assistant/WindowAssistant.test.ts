import * as NodeEvents from "node:events";
import type { BrowserWindow, DesktopCapturerSource } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { handleAssistant, selectWindow } from "./WindowAssistant.ts";

const control = vi.hoisted(() => ({
  ready: Promise.resolve(true),
  clear: vi.fn(),
  close: vi.fn(),
  mark: vi.fn(),
  run: vi.fn(async (): Promise<"ok" | "blocked" | "failed"> => "ok"),
}));
vi.mock("./WindowControl.ts", () => ({ bindControl: () => control }));

const click = { action: "click", x: 600, y: 250, text: "", note: "Click Save" } as const;
const source = { id: "window:42:1", name: "Document" } as DesktopCapturerSource;
const connect = { kind: "connect", label: source.name } as const;
const task = {
  kind: "propose",
  steps: [click],
  goal: "Save",
  width: 640,
  height: 360,
} as const;
let owner: BrowserWindow;
beforeEach(() => {
  owner = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: new NodeEvents.EventEmitter(),
  }) as unknown as BrowserWindow;
});
afterEach(() => {
  owner.emit("closed");
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function start(platform: NodeJS.Platform = "win32") {
  selectWindow(owner, source, platform);
  const info = await handleAssistant(owner, connect);
  if (info.kind !== "ready") throw new Error("No session");
  return info.session;
}

describe("window assistant", () => {
  it("requires the selected label and keeps control Windows-only", async () => {
    expect((await handleAssistant(owner, connect)).kind).toBe("unavailable");
    selectWindow(owner, source, "win32");
    expect((await handleAssistant(owner, { ...connect, label: "Other" })).kind).toBe("unavailable");
    const session = await start("linux");
    expect((await handleAssistant(owner, { ...task, session })).kind).toBe("unavailable");
  });
  it("requires a matching single-use approval and applies a manual correction", async () => {
    const session = await start();
    const response = await handleAssistant(owner, { ...task, session });
    if (response.kind !== "step" || !response.proposal) throw new Error("No proposal");
    expect(control.mark).toHaveBeenCalledOnce();
    expect(control.run).not.toHaveBeenCalled();
    const action = {
      kind: "approve",
      session,
      proposal: response.proposal,
      points: [{ x: 500, y: 500 }],
    } as const;
    expect((await handleAssistant(owner, { ...action, session: "wrong" })).kind).toBe("stale");
    expect((await handleAssistant(owner, action)).kind).toBe("ok");
    expect((await handleAssistant(owner, action)).kind).toBe("stale");
    expect(control.run).toHaveBeenCalledExactlyOnceWith({
      width: 640,
      height: 360,
      steps: [{ ...click, ...action.points[0] }],
    });
  });
  it.each(["blocked", "failed"] as const)(
    "reports %s separately and consumes the approval",
    async (kind) => {
      const session = await start();
      const response = await handleAssistant(owner, { ...task, session });
      if (response.kind !== "step" || !response.proposal) throw new Error("No proposal");
      const request = { kind: "approve", session, proposal: response.proposal } as const;
      control.run.mockResolvedValueOnce(kind);
      expect(await handleAssistant(owner, request)).toEqual({ kind });
      expect(await handleAssistant(owner, request)).toEqual({ kind: "stale" });
      expect(control.run).toHaveBeenCalledOnce();
    },
  );
  it("invalidates approvals after timeout, pause and navigation", async () => {
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    const session = await start();
    for (const reason of ["timeout", "pause", "navigation"]) {
      const response = await handleAssistant(owner, { ...task, session });
      if (response.kind !== "step" || !response.proposal) throw new Error("No proposal");
      if (reason === "timeout") vi.advanceTimersByTime(30000);
      if (reason === "pause") await handleAssistant(owner, { kind: "pause", session });
      if (reason === "navigation")
        owner.webContents.emit("did-start-navigation", {
          isMainFrame: true,
          isSameDocument: false,
        });
      const result = await handleAssistant(owner, {
        kind: "approve",
        session,
        proposal: response.proposal,
      });
      expect(result.kind).toBe(reason === "navigation" ? "unavailable" : "stale");
    }
    expect(control.run).not.toHaveBeenCalled();
    expect(control.close).toHaveBeenCalledOnce();
  });
  it("keeps the session across SPA updates and invalidates it on window changes", async () => {
    const session = await start();
    owner.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect((await handleAssistant(owner, { ...task, session })).kind).toBe("step");
    selectWindow(owner, source, "win32");
    expect((await handleAssistant(owner, { ...task, session })).kind).toBe("stale");
  });
  it("binds the full sequence to one approval and refuses mixed or unrequested actions", async () => {
    const session = await start();
    const steps = [click, { ...click, x: 300 }, click, { ...click, x: 900 }];
    const plan = { ...task, session, steps, goal: "Do 2+2." };
    for (const invalid of [
      { ...plan, goal: "Show me how" },
      { ...plan, steps: [click, { ...click, action: "point" as const }] },
      { ...plan, steps: [click, { ...click, action: "type" as const, text: "hello" }] },
      { ...plan, steps: Array.from({ length: 17 }, () => click) },
    ])
      expect((await handleAssistant(owner, invalid)).kind).toBe("invalid");
    const response = await handleAssistant(owner, plan);
    if (response.kind !== "step" || !response.proposal) throw new Error("No sequence");
    expect(response.steps).toEqual(steps);
    expect(control.run).not.toHaveBeenCalled();
    const approve = { kind: "approve", session, proposal: response.proposal } as const;
    expect((await handleAssistant(owner, { ...approve, points: [{ x: 5, y: 5 }] })).kind).toBe(
      "invalid",
    );
    expect((await handleAssistant(owner, approve)).kind).toBe("ok");
    expect((await handleAssistant(owner, approve)).kind).toBe("stale");
    expect(control.run).toHaveBeenCalledExactlyOnceWith({ steps, width: 640, height: 360 });
  });
  it("limits automatic steps to the approved window and invalidates replay or pause", async () => {
    const request = { kind: "advance", step: click, width: 640, height: 360, sequence: 0 } as const;
    let session = await start();
    expect((await handleAssistant(owner, { ...request, session })).kind).toBe("invalid");
    const approve = async () => {
      selectWindow(owner, source, "win32", {
        kind: "prepareTask",
        goal: "Find the report",
        model: "test",
      });
      const info = await handleAssistant(owner, connect);
      if (info.kind !== "ready" || !info.task) throw Error("No approval");
      return info.session;
    };
    session = await approve();
    expect((await handleAssistant(owner, { ...request, session })).kind).toBe("ok");
    expect((await handleAssistant(owner, { ...request, session })).kind).toBe("invalid");
    session = await approve();
    await handleAssistant(owner, { kind: "pause", session });
    expect((await handleAssistant(owner, { ...request, session })).kind).toBe("invalid");
    session = await approve();
    expect(
      (
        await handleAssistant(owner, {
          ...request,
          session,
          step: { ...click, action: "type", text: "unrequested" },
        })
      ).kind,
    ).toBe("invalid");
    expect(control.run).toHaveBeenCalledOnce();
  });
  it("ends task approval after 16 actions or three minutes", async () => {
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    Object.assign(owner, { isDestroyed: () => false });
    const send = vi.fn();
    Object.assign(owner.webContents, { send });
    const approve = async () => {
      selectWindow(owner, source, "win32", {
        kind: "prepareTask",
        goal: "Open the next page",
        model: "test",
      });
      const info = await handleAssistant(owner, connect);
      if (info.kind !== "ready" || !info.task) throw Error("No approval");
      return (sequence: number) =>
        handleAssistant(owner, {
          session: info.session,
          kind: "advance",
          step: click,
          width: 640,
          height: 360,
          sequence,
        });
    };
    const advance = await approve();
    for (let i = 0; i < 16; i++) expect((await advance(i)).kind).toBe("ok");
    expect((await advance(16)).kind).toBe("invalid");
    const expired = await approve();
    vi.advanceTimersByTime(180000);
    expect(send).toHaveBeenCalledOnce();
    expect((await expired(0)).kind).toBe("unavailable");
    expect(control.run).toHaveBeenCalledTimes(16);
  });
  it("only permits typing exact quoted text", async () => {
    const session = await start();
    const request = {
      ...task,
      session,
      steps: [{ ...click, action: "type", text: "hello" }],
    } as const;
    expect((await handleAssistant(owner, request)).kind).toBe("invalid");
    expect((await handleAssistant(owner, { ...request, goal: 'Type "hello"' })).kind).toBe("step");
  });
});
