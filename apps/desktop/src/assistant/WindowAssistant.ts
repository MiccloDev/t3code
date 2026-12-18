// @effect-diagnostics globalTimers:off globalDate:off cryptoRandomUUID:off -- Native callbacks issue single-use IDs and expire them even while the renderer is suspended.
import type { BrowserWindow, DesktopCapturerSource } from "electron";
import {
  validWindowSteps,
  MAX_WINDOW_STEPS,
  WINDOW_TASK_LIMIT_MS,
  windowIntent,
  type WindowAssistantRequest,
  type WindowAssistantResponse,
} from "@t3tools/contracts";
import { WINDOW_ASSISTANT_STOP_CHANNEL } from "../ipc/channels.ts";
import { bindControl } from "./WindowControl.ts";
import type { TargetPlan } from "./WindowInputWorker.ts";

type Session = {
  key: string;
  label: string;
  handle: string | undefined;
  control?: ReturnType<typeof bindControl>;
  proposal?: { key: string; target: TargetPlan; expires: number };
  expiry?: ReturnType<typeof setTimeout>;
  busy: boolean;
  task?: { goal: string; sequence: number; deadline: number; timer: ReturnType<typeof setTimeout> };
  cleanup?: () => void;
};
const sessions = new WeakMap<BrowserWindow, Session>();

export type TaskRequest = Extract<WindowAssistantRequest, { kind: "prepareTask" }>;
const pendingTasks = new WeakMap<BrowserWindow, { request: TaskRequest; expires: number }>();
export function takeTaskRequest(owner: BrowserWindow) {
  const pending = pendingTasks.get(owner);
  pendingTasks.delete(owner);
  return pending && pending.expires > Date.now() ? pending.request : undefined;
}

function pause(s: Session) {
  clearTimeout(s.task?.timer);
  delete s.task;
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
  task?: TaskRequest,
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
  if (task && handle) {
    const timer = setTimeout(() => {
      if (sessions.get(owner) !== s) return;
      end();
      if (!owner.isDestroyed()) contents.send(WINDOW_ASSISTANT_STOP_CHANNEL, s.key);
    }, WINDOW_TASK_LIMIT_MS);
    s.task = { goal: task.goal, sequence: 0, deadline: Date.now() + WINDOW_TASK_LIMIT_MS, timer };
  }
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
  if (request.kind === "prepareTask") {
    if (!request.goal.trim() || !request.model.trim()) return { kind: "unavailable" };
    pendingTasks.set(owner, { request, expires: Date.now() + 5000 });
    return { kind: "ok" };
  }
  if (!s) return { kind: "unavailable" };
  if (request.kind === "connect") {
    if (s.label !== request.label || s.control) return { kind: "unavailable" };
    if (s.handle) {
      s.control = bindControl(
        s.handle,
        () => {
          if (sessions.get(owner) !== s) return;
          pause(s);
          owner.webContents.send(WINDOW_ASSISTANT_STOP_CHANNEL, s.key);
        },
        !!s.task,
      );
    }
    const control = (await s.control?.ready) ?? false;
    if (sessions.get(owner) !== s) return { kind: "stopped" };
    if (!control) {
      s.control?.close();
      delete s.control;
    }
    return { kind: "ready", session: s.key, control, ...(s.task && control ? { task: true } : {}) };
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
  if (request.kind === "advance") {
    const task = s.task;
    const { sequence, step, width, height } = request;
    if (
      !task ||
      !s.control ||
      sequence !== task.sequence ||
      sequence >= MAX_WINDOW_STEPS ||
      Date.now() >= task.deadline ||
      width <= 0 ||
      height <= 0 ||
      step.action === "point" ||
      windowIntent(task.goal) !== "auto" ||
      !validWindowSteps(task.goal, [step])
    ) {
      pause(s);
      return { kind: "invalid" };
    }
    task.sequence++;
    s.busy = true;
    const kind = await s.control
      .run({ steps: [step], width, height })
      .catch(() => "failed" as const);
    s.busy = false;
    if (s.task !== task) return { kind: "stopped" };
    if (kind !== "ok") pause(s);
    return { kind };
  }
  if (request.kind === "approve") {
    const pending = s.proposal;
    if (!s.control || !pending || pending.key !== request.proposal || pending.expires <= Date.now())
      return { kind: "stale" };
    const { points } = request;
    if (points && points.length !== pending.target.steps.length) return { kind: "invalid" };
    delete s.proposal;
    clearTimeout(s.expiry);
    s.busy = true;
    const target = points
      ? {
          ...pending.target,
          steps: pending.target.steps.map((step, i) => ({
            ...step,
            x: points[i]!.x,
            y: points[i]!.y,
          })),
        }
      : pending.target;
    const outcome = await s.control.run(target).catch(() => "failed" as const);
    s.busy = false;
    return { kind: outcome };
  }
  if (request.kind !== "propose" || !s.control || request.width <= 0 || request.height <= 0)
    return { kind: "unavailable" };
  pause(s);
  const { steps, goal, width, height } = request;
  const first = steps[0];
  if (!first || !goal.trim() || !validWindowSteps(goal, steps)) return { kind: "invalid" };
  const target = { steps, width, height };
  if (["point", "click", "doubleClick", "scrollUp", "scrollDown"].includes(first.action))
    s.control.mark({ step: first, width, height });
  if (first.action !== "point") {
    s.proposal = { key: crypto.randomUUID(), target, expires: Date.now() + 30000 };
  }
  s.expiry = setTimeout(() => {
    delete s.proposal;
    s.control?.clear();
  }, 30000);
  return { kind: "step", steps, proposal: s.proposal?.key ?? null };
}
