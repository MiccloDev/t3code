// @effect-diagnostics globalTimers:off globalDate:off cryptoRandomUUID:off -- Native callbacks issue single-use IDs and expire them even while the renderer is suspended.
import type { BrowserWindow, DesktopCapturerSource } from "electron";
import {
  windowIntent,
  type WindowAssistantRequest,
  type WindowAssistantResponse,
} from "@t3tools/contracts";
import { WINDOW_ASSISTANT_STOP_CHANNEL } from "../ipc/channels.ts";
import { bindControl } from "./WindowControl.ts";
import type { TargetStep } from "./WindowInputWorker.ts";

type Session = {
  key: string;
  label: string;
  handle: string | undefined;
  control?: ReturnType<typeof bindControl>;
  proposal?: { key: string; target: TargetStep; expires: number };
  expiry?: ReturnType<typeof setTimeout>;
  busy: boolean;
  cleanup?: () => void;
};
const sessions = new WeakMap<BrowserWindow, Session>();

function pause(s: Session) {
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
    busy: false,
  };
  sessions.set(owner, s);
  const contents = owner.webContents;
  const end = () => {
    if (sessions.get(owner) === s) close(owner);
  };
  const navigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (event.isMainFrame && !event.isSameDocument) end();
  };
  owner.once("closed", end);
  contents.on("did-start-navigation", navigation);
  s.cleanup = () => {
    owner.removeListener("closed", end);
    contents.removeListener("did-start-navigation", navigation);
  };
}

export async function handleAssistant(
  owner: BrowserWindow,
  request: WindowAssistantRequest,
): Promise<WindowAssistantResponse> {
  const s = sessions.get(owner);
  if (!s) return { kind: "unavailable" };
  if (request.kind === "connect") {
    if (s.label !== request.label || s.control) return { kind: "unavailable" };
    if (s.handle) {
      s.control = bindControl(s.handle, () => {
        if (sessions.get(owner) !== s) return;
        pause(s);
        owner.webContents.send(WINDOW_ASSISTANT_STOP_CHANNEL, s.key);
      });
    }
    const control = (await s.control?.ready) ?? false;
    if (sessions.get(owner) !== s) return { kind: "stopped" };
    if (!control) {
      s.control?.close();
      delete s.control;
    }
    return { kind: "ready", session: s.key, control };
  }
  if (s.key !== request.session) return { kind: "stale" };
  if (request.kind === "disconnect") {
    close(owner);
    return { kind: "ok" };
  }
  if (request.kind === "pause") {
    pause(s);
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
    return { kind: "ok" };
  }
  if (request.kind !== "propose" || !s.control || request.width <= 0 || request.height <= 0)
    return { kind: "unavailable" };
  pause(s);
  const { step } = request;
  const intent = windowIntent(request.goal);
  if (
    !request.goal.trim() ||
    intent === "observe" ||
    (intent === "guide" && step.action !== "point")
  )
    return { kind: "invalid" };
  if (
    step.action === "type" &&
    (!step.text.trim() ||
      /[\p{Cc}\p{Cf}]/u.test(step.text) ||
      /["“]([^"”]+)["”]/u.exec(request.goal)?.[1] !== step.text)
  )
    return { kind: "invalid" };
  const target = { step, width: request.width, height: request.height };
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
