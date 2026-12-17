import * as NodeEvents from "node:events";
import type { BrowserWindow, DesktopCapturerSource } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parseStep } from "./Vision.ts";
import { handleAssistant, selectWindow } from "./WindowAssistant.ts";

const control = vi.hoisted(() => ({
  ready: Promise.resolve(true),
  clear: vi.fn(),
  close: vi.fn(),
  mark: vi.fn(),
  run: vi.fn(async () => true),
}));
vi.mock("./WindowControl.ts", () => ({ bindControl: () => control }));

const click = { action: "click", x: 600, y: 250, text: "", note: "Click Save" };
const source = { id: "window:42:1", name: "Document" } as DesktopCapturerSource;
const connect = { kind: "connect", label: source.name } as const;
const task = {
  kind: "analyze",
  mode: "control",
  goal: "Save",
  width: 640,
  height: 360,
  image: "AAAA",
  model: "local",
} as const;
const reply = (step: typeof click) => Response.json({ message: { content: JSON.stringify(step) } });
let owner: BrowserWindow;
const chat = vi.fn(async () => reply(click));

beforeEach(() => {
  owner = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: new NodeEvents.EventEmitter(),
  }) as unknown as BrowserWindow;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    expect(options?.redirect).toBe("error");
    switch (String(url)) {
      case "http://127.0.0.1:11434/api/tags":
        return Response.json({ models: [{ name: "local" }, { name: "remote" }, { name: "text" }] });
      case "http://127.0.0.1:11434/api/ps":
        return Response.json({ models: [] });
      case "http://127.0.0.1:11434/api/show":
        return Response.json({
          capabilities: String(options?.body).includes("text") ? [] : ["vision"],
          remote_host: String(options?.body).includes("remote") ? "remote" : undefined,
        });
      case "http://127.0.0.1:11434/api/chat":
        return chat();
      default:
        throw new Error("Unexpected endpoint");
    }
  });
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
  expect(info.models).toEqual(["local"]);
  return info.session;
}

describe("window assistant", () => {
  it("requires the selected label and a local model, and keeps control Windows-only", async () => {
    expect((await handleAssistant(owner, connect)).kind).toBe("unavailable");
    selectWindow(owner, source, "win32");
    expect((await handleAssistant(owner, { ...connect, label: "Other" })).kind).toBe("unavailable");
    const session = await start("linux");
    expect((await handleAssistant(owner, { ...task, session })).kind).toBe("unavailable");
    expect(
      (await handleAssistant(owner, { ...task, session, mode: "watch", model: "remote" })).kind,
    ).toBe("unavailable");
    expect(chat).not.toHaveBeenCalled();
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
      point: { x: 500, y: 500 },
    } as const;
    expect((await handleAssistant(owner, { ...action, session: "wrong" })).kind).toBe("stale");
    expect((await handleAssistant(owner, action)).kind).toBe("ok");
    expect((await handleAssistant(owner, action)).kind).toBe("stale");
    expect(control.run).toHaveBeenCalledExactlyOnceWith({
      width: 640,
      height: 360,
      step: { ...click, ...action.point },
    });
  });
  it("invalidates approvals after timeout, pause and navigation", async () => {
    using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    const session = await start();
    for (const reason of ["timeout", "pause", "navigation"]) {
      const response = await handleAssistant(owner, { ...task, session });
      if (response.kind !== "step" || !response.proposal) throw new Error("No proposal");
      if (reason === "timeout") vi.advanceTimersByTime(30000);
      if (reason === "pause") await handleAssistant(owner, { kind: "pause", session });
      if (reason === "navigation") owner.webContents.emit("did-start-loading");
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
  it("discards late inference after switching windows", async () => {
    const session = await start();
    const delayed = Promise.withResolvers<Response>();
    chat.mockReturnValueOnce(delayed.promise);
    const result = handleAssistant(owner, { ...task, session });
    selectWindow(owner, source, "win32");
    delayed.resolve(reply(click));
    expect((await result).kind).toBe("stopped");
    expect(control.mark).not.toHaveBeenCalled();
  });
  it("enforces modes, bounds and exact quoted text even for a noncompliant model", async () => {
    for (const mode of ["watch", "guide"] as const)
      expect(() => parseStep(mode, JSON.stringify(click))).toThrow();
    expect(() => parseStep("control", JSON.stringify({ ...click, x: 1001 }))).toThrow();
    expect(() =>
      parseStep("control", JSON.stringify({ ...click, action: "type", text: "a\nb" })),
    ).toThrow();
    const session = await start();
    const type = { ...click, action: "type", text: "hello" };
    chat.mockResolvedValueOnce(reply(type)).mockResolvedValueOnce(reply(type));
    expect((await handleAssistant(owner, { ...task, session })).kind).toBe("invalid");
    expect((await handleAssistant(owner, { ...task, session, goal: 'Type "hello"' })).kind).toBe(
      "step",
    );
  });
});
