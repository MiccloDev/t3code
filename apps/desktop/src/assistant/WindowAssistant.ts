// @effect-diagnostics globalTimers:off globalDate:off cryptoRandomUUID:off -- Native callbacks issue single-use IDs and expire them even while the renderer is suspended.
import type { BrowserWindow, DesktopCapturerSource } from "electron";
import type { WindowAssistantRequest, WindowAssistantResponse } from "@t3tools/contracts";
import { WINDOW_ASSISTANT_STOP_CHANNEL } from "../ipc/channels.ts";
import { readWindow, visionModels } from "./Vision.ts";
import { bindControl } from "./WindowControl.ts";
import type { TargetStep } from "./WindowInputWorker.ts";

type Session = {
  key: string;
  label: string;
  handle: string | undefined;
  control?: ReturnType<typeof bindControl>;
  models: readonly string[];
  active?: AbortController;
  proposal?: { key: string; target: TargetStep; expires: number };
  expiry?: ReturnType<typeof setTimeout>;
  history: string[];
  busy: boolean;
  cleanup?: () => void;
};
const sessions = new WeakMap<BrowserWindow, Session>();

function pause(s: Session) {
  s.active?.abort();
  delete s.active;
  clearTimeout(s.expiry);
  delete s.proposal;
  s.control?.clear();
}
function close(owner: BrowserWindow) {
  const s = sessions.get(owner);
  if (!s) return;
  sessions.delete(owner);
  s.cleanup?.();
  pause(s);
  s.control?.close();
}

export function selectWindow(
  owner: BrowserWindow,
  source: DesktopCapturerSource,
  platform: NodeJS.Platform,
) {
  close(owner);
  const handle = platform === "win32" ? /^window:(\d+):/.exec(source.id)?.[1] : undefined;
  const s: Session = {
    handle,
    key: crypto.randomUUID(),
    label: source.name,
    models: [],
    history: [],
    busy: false,
  };
  sessions.set(owner, s);
  const contents = owner.webContents;
  const end = () => {
    if (sessions.get(owner) === s) close(owner);
  };
  owner.once("closed", end);
  contents.once("did-start-loading", end);
  s.cleanup = () => {
    owner.removeListener("closed", end);
    contents.removeListener("did-start-loading", end);
  };
}

export async function handleAssistant(
  owner: BrowserWindow,
  request: WindowAssistantRequest,
): Promise<WindowAssistantResponse> {
  const s = sessions.get(owner);
  if (!s) return { kind: "unavailable" };
  if (request.kind === "connect") {
    if (s.label !== request.label || s.active || s.control) return { kind: "unavailable" };
    const task = new AbortController();
    s.active = task;
    if (s.handle) {
      s.control = bindControl(s.handle, () => {
        if (sessions.get(owner) !== s) return;
        pause(s);
        owner.webContents.send(WINDOW_ASSISTANT_STOP_CHANNEL, s.key);
      });
    }
    s.models = await visionModels(AbortSignal.any([task.signal, AbortSignal.timeout(6000)])).catch(
      () => [],
    );
    const control = (await s.control?.ready) ?? false;
    if (sessions.get(owner) !== s) return { kind: "stopped" };
    if (task.signal.aborted) {
      close(owner);
      return { kind: "stopped" };
    }
    delete s.active;
    if (!control) {
      s.control?.close();
      delete s.control;
    }
    return { kind: "ready", session: s.key, models: s.models, control };
  }
  if (s.key !== request.session) return { kind: "stale" };
  if (request.kind === "disconnect") {
    close(owner);
    return { kind: "ok" };
  }
  if (request.kind === "pause") {
    pause(s);
    s.history = [];
    return { kind: "ok" };
  }
  if (s.busy) return { kind: "unavailable" };
  if (request.kind === "approve") {
    const pending = s.proposal;
    if (!s.control || !pending || pending.key !== request.proposal || pending.expires <= Date.now())
      return { kind: "stale" };
    delete s.proposal;
    clearTimeout(s.expiry);
    s.busy = true;
    const target = request.point
      ? { ...pending.target, step: { ...pending.target.step, ...request.point } }
      : pending.target;
    const ok = await s.control.run(target).catch(() => false);
    s.busy = false;
    if (!ok) return { kind: "stale" };
    s.history.push("Approved and performed: " + pending.target.step.action);
    return { kind: "ok" };
  }
  if (
    request.kind !== "analyze" ||
    !s.models.includes(request.model) ||
    !request.goal.trim() ||
    request.width <= 0 ||
    request.height <= 0 ||
    (!s.control && (request.mode === "control" || request.mode === "collaborate"))
  )
    return { kind: "unavailable" };
  pause(s);
  const task = new AbortController();
  s.active = task;
  const signal = AbortSignal.any([task.signal, AbortSignal.timeout(60000)]);
  const step = await readWindow(request, s.history, signal).catch(() => null);
  if (task.signal.aborted || sessions.get(owner) !== s) return { kind: "stopped" };
  delete s.active;
  if (!step) return { kind: "invalid" };
  const target = { step, width: request.width, height: request.height };
  s.history = [...s.history.slice(-3), step.note];
  if (["point", "click", "doubleClick", "scrollUp", "scrollDown"].includes(step.action))
    s.control?.mark(target);
  if (!["wait", "done", "point"].includes(step.action) && s.control) {
    s.proposal = { key: crypto.randomUUID(), target, expires: Date.now() + 30000 };
  }
  s.expiry = setTimeout(() => {
    delete s.proposal;
    s.control?.clear();
  }, 30000);
  return { kind: "step", step, proposal: s.proposal?.key ?? null };
}
