import { MAX_WINDOW_STEPS, WINDOW_TASK_LIMIT_MS } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import type { ScopedThreadRef, WindowPoint, WindowStep } from "@t3tools/contracts";
import { useTimelineVisibleTurnItems } from "~/state/entities";
import {
  captureWindow,
  matchesWindow,
  readWindowSteps,
  readTaskReply,
  type SharedFrame,
} from "./windowAssistantSession";
import { WindowStepReview } from "./WindowAssistantPanel";
import { CameraIcon, MonitorPlayIcon, XIcon } from "lucide-react";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const MICCLO_DIVE_NAME = "MiccloDive";

type TaskSend = (frame: SharedFrame, sequence: number, signal: AbortSignal) => Promise<boolean>;
export interface DesktopWatchHandle {
  beginTask: (goal: string, send: TaskSend) => Promise<SharedFrame | undefined>;
  cancelTask: () => void;
  start: () => void;
  capture: (
    goal: string,
  ) => { attachment: SharedFrame["attachment"]; token: string | undefined } | null | undefined;
}

export function DesktopWatchButton({ onStart }: { onStart: () => void }) {
  return (
    <SharedTooltipTrigger
      label={MICCLO_DIVE_NAME}
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={MICCLO_DIVE_NAME}
          onClick={onStart}
        />
      }
    >
      <MonitorPlayIcon />
    </SharedTooltipTrigger>
  );
}

async function captureFrame(video: HTMLVideoElement) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return blob && new File([blob], `window-${Date.now()}.png`, { type: blob.type });
}

export function DesktopWatch({
  ref,
  threadRef,
  model,
  provider,
  onAttach,
}: {
  threadRef: ScopedThreadRef;
  model: string;
  provider: string;
  ref: Ref<DesktopWatchHandle>;
  onAttach: (files: File[]) => void;
}) {
  const gt = useGT();
  const identity = JSON.stringify([provider, model]);
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | null>(null);
  const [label, setLabel] = useState("");
  const [phase, setPhase] = useState<"idle" | "starting" | "live" | "attaching" | "error">("idle");

  const invoke = window.desktopBridge?.windowAssistant;
  const latest = useTimelineVisibleTurnItems(
    phase === "live" && invoke ? threadRef : null,
  ).findLast((row) => row.item.type === "assistant_message")?.item;
  const reply = latest?.type === "assistant_message" && !latest.streaming ? latest.text : undefined;
  const [review, setReview] = useState<{
    frame: SharedFrame;
    steps: readonly WindowStep[];
    proposal: string | null;
  }>();
  const [status, setStatus] = useState<
    "stale" | "running" | "ok" | "manual" | "blocked" | "failed" | "instruction"
  >();
  const native = useRef<{ session: string; control: boolean } | null>(null);
  const task = useRef<{ goal: string; send: TaskSend; sequence: number; model: string } | null>(
    null,
  );
  const [runningTask, setRunningTask] = useState(false);
  const pending = useRef<SharedFrame | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = useStableCallback(() => {
    task.current = null;
    session.current?.abort();
    session.current = null;
    clearTimeout(expiry.current);
    pending.current = null;
    const connection = native.current;
    native.current = null;
    if (connection)
      void invoke?.({ kind: "disconnect", session: connection.session }).catch(() => undefined);
  });
  const dismiss = useStableCallback((stale = false) => {
    pending.current = null;
    clearTimeout(expiry.current);
    setReview(undefined);
    setStatus(stale ? "stale" : undefined);
    if (native.current)
      void invoke?.({ kind: "pause", session: native.current.session }).catch(() => undefined);
  });
  const stop = useStableCallback(() => {
    release();
    setRunningTask(false);
    setReview(undefined);
    setStatus(undefined);
    setPhase("idle");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the local media tracks on navigation or draft replacement.
  useLayoutEffect(() => {
    window.addEventListener("pagehide", stop);
    const unsubscribe = window.desktopBridge?.onWindowAssistantStop?.((key) => {
      if (native.current?.session === key) stop();
    });
    return () => {
      window.removeEventListener("pagehide", stop);
      unsubscribe?.();
      release();
    };
  }, [stop, release]);

  const propose = useStableCallback(
    (frame: SharedFrame, steps: readonly WindowStep[], retry = false) => {
      const connection = native.current;
      if (!connection?.control || !invoke) return;
      if (!frame.goal.trim()) return setStatus("instruction");
      if (!video.current || !matchesWindow(video.current, frame)) return dismiss(true);
      const controller = session.current;
      void invoke({
        kind: "propose",
        session: connection.session,
        goal: frame.goal.slice(0, 20000),
        steps,
        width: frame.width,
        height: frame.height,
      })
        .catch(() => null)
        .then((result) => {
          if (
            !controller ||
            controller.signal.aborted ||
            pending.current ||
            native.current !== connection
          )
            return;
          if (result?.kind !== "step") return dismiss(true);
          setStatus(retry ? "blocked" : undefined);
          setReview({ frame, steps: result.steps, proposal: result.proposal });
          expiry.current = setTimeout(() => dismiss(!!result.proposal), 30000);
        });
    },
  );

  const fail = useStableCallback(() => {
    const interrupted = !!task.current;
    stop();
    if (interrupted) setStatus("failed");
    setPhase("error");
  });

  const advanceTask = useStableCallback(async (frame: SharedFrame, step: WindowStep) => {
    const run = task.current;
    const signal = session.current?.signal;
    const connection = native.current;
    if (!run || !connection || !signal || !invoke) return;
    try {
      if (
        run.model !== identity ||
        run.sequence >= MAX_WINDOW_STEPS ||
        !video.current ||
        !matchesWindow(video.current, frame)
      )
        return fail();
      const result = await invoke({
        kind: "advance",
        session: connection.session,
        sequence: run.sequence,
        step,
        width: frame.width,
        height: frame.height,
      });
      if (signal.aborted || task.current !== run) return;
      if (result.kind !== "ok") return fail();
      run.sequence++;
      // Let the next paint reach the 4 fps capture before sending the result.
      await new Promise<void>((resolve) => setTimeout(resolve, 650));
      if (signal.aborted || task.current !== run) return;
      const next = video.current && captureWindow(video.current, run.goal);
      if (!next) return fail();
      pending.current = next;
      if (!(await run.send(next, run.sequence, signal)) && !signal.aborted) fail();
    } catch {
      if (!signal.aborted) fail();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Model consent is scoped to the active capture.
  useLayoutEffect(() => {
    if (task.current && task.current.model !== identity) stop();
  }, [identity, stop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only a completed chat reply for this particular capture can request a native marker or approval.
  useLayoutEffect(() => {
    const frame = pending.current;
    if (!frame || !reply) return;
    if (task.current) {
      const result = readTaskReply(reply, frame);
      if (!result) return;
      pending.current = null;
      if (result.kind === "done") return stop();
      if (result.kind === "invalid") return fail();
      if (result.kind === "advance") {
        void advanceTask(frame, result.step);
        return;
      }
      task.current = null;
      clearTimeout(expiry.current);
      setRunningTask(false);
      propose(frame, result.steps);
      return;
    }
    const steps = readWindowSteps(reply, frame);
    if (!steps) return;
    pending.current = null;
    propose(frame, steps);
  }, [reply, propose, advanceTask, stop, fail]);

  function refreshReview(previous: SharedFrame, steps: readonly WindowStep[]) {
    if (!video.current) return dismiss(true);
    let frame: SharedFrame | null;
    try {
      frame = captureWindow(video.current, previous.goal);
    } catch {
      return dismiss(true);
    }
    if (!frame || frame.width !== previous.width || frame.height !== previous.height)
      return dismiss(true);
    propose(frame, steps, true);
  }

  async function approve(points?: readonly WindowPoint[]) {
    const connection = native.current;
    if (!review?.proposal || !connection || !invoke) return;
    clearTimeout(expiry.current);
    setReview(undefined);
    setStatus("running");
    const steps = points
      ? review.steps.map((step, i) => ({ ...step, ...points[i] }))
      : review.steps;
    if (!video.current || !matchesWindow(video.current, review.frame)) {
      if (!steps.every((s) => s.action === "click" || s.action === "doubleClick"))
        return dismiss(true);
      return refreshReview(review.frame, steps);
    }
    const result = await invoke({
      kind: "approve",
      session: connection.session,
      proposal: review.proposal,
      ...(points ? { points } : {}),
    }).catch(() => null);
    if (native.current !== connection) return;
    if (result?.kind === "blocked") return refreshReview(review.frame, steps);
    setStatus(result?.kind === "ok" ? "ok" : result?.kind === "stale" ? "stale" : "failed");
  }

  async function start(goal?: string) {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    setPhase("starting");
    try {
      if (goal) {
        const prepared = await invoke?.({ kind: "prepareTask", goal, model });
        if (signal.aborted) return;
        if (prepared?.kind !== "ok") return fail();
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: { frameRate: { ideal: 4, max: 5 } },
      });
      const release = () => {
        for (const track of stream.getTracks()) track.stop();
      };
      if (signal.aborted) {
        release();
        return;
      }
      signal.addEventListener("abort", release, { once: true });
      const track = stream.getVideoTracks()[0];
      const element = video.current;
      if (!element || !track || track.readyState === "ended") {
        fail();
        return;
      }
      track.addEventListener("ended", stop, { signal });
      setLabel(track.label);
      element.srcObject = stream;
      await element.play();
      if (signal.aborted) return;
      if (invoke) {
        const result = await invoke({ kind: "connect", label: track.label }).catch(() => null);
        if (result?.kind === "ready") {
          if (signal.aborted) {
            void invoke({ kind: "disconnect", session: result.session }).catch(() => undefined);
            return;
          }
          native.current = result;
          if (goal && !result.task) return fail();
        }
        if (goal && !native.current?.control) return fail();
        if (!native.current?.control) setStatus("manual");
      }
      if (!signal.aborted) setPhase("live");
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof DOMException && cause.name === "NotAllowedError") stop();
      else fail();
    }
  }

  useImperativeHandle(ref, () => ({
    start: () => void start(),
    cancelTask: () => {
      if (task.current) stop();
    },
    async beginTask(goal, send) {
      if (session.current) stop();
      await start(goal);
      if (!session.current || !native.current?.control || !video.current) return;
      try {
        const frame = captureWindow(video.current, goal);
        if (!frame) {
          fail();
          return;
        }
        task.current = { goal, send, sequence: 0, model: identity };
        pending.current = frame;
        setRunningTask(true);
        expiry.current = setTimeout(stop, WINDOW_TASK_LIMIT_MS);
        return frame;
      } catch {
        fail();
        return;
      }
    },
    capture(goal) {
      if (task.current) {
        stop();
        return undefined;
      }
      if (!invoke || phase === "idle" || phase === "error" || !session.current) return undefined;
      if (phase !== "live" || !video.current || status === "running") return null;
      let frame: SharedFrame | null;
      try {
        frame = captureWindow(video.current, goal);
      } catch {
        return null;
      }
      if (!frame) return null;
      if (native.current?.control) {
        dismiss();
        pending.current = frame;
      }
      return {
        attachment: frame.attachment,
        token: native.current?.control ? frame.token : undefined,
      };
    },
  }));

  async function attach() {
    const active = session.current;
    if (!active || !video.current || phase !== "live") return;
    setPhase("attaching");
    const frame = await captureFrame(video.current).catch(() => null);
    if (active.signal.aborted) return;
    if (!frame) {
      fail();
      return;
    }
    setPhase("live");
    onAttach([frame]);
  }

  if (phase === "idle") return null;
  return (
    <div className="mb-2 rounded-xl border bg-muted/30 p-2">
      <div className="flex items-center gap-2">
        {phase !== "error" && (
          <video
            ref={video}
            muted
            playsInline
            aria-hidden="true"
            className="aspect-video w-24 shrink-0 rounded-md bg-black object-contain"
          />
        )}
        <div className="min-w-0 flex-1 text-xs" role="status">
          {phase === "error" ? (
            status === "failed" ? (
              <T>Task stopped. Check the window before trying again.</T>
            ) : (
              <T>
                Could not preview this window. Check screen recording permissions and try again.
              </T>
            )
          ) : phase === "starting" ? (
            <T>Starting preview…</T>
          ) : (
            <>
              <div className="flex items-baseline gap-1.5 font-medium">
                <span className="shrink-0">{MICCLO_DIVE_NAME}</span>
                <span className="truncate text-muted-foreground">
                  {invoke ? label : <T>Live preview</T>}
                </span>
              </div>
              <div className="text-muted-foreground">
                {runningTask ? (
                  <T>Task running. Screenshots are shared until it stops. Press Esc to stop.</T>
                ) : window.desktopBridge?.windowAssistant ? (
                  <span className="block truncate">{gt`Each message shares a frame with ${{ model }}.`}</span>
                ) : (
                  <T>Only frames you attach are shared.</T>
                )}
              </div>
            </>
          )}
        </div>
        {!invoke && (phase === "live" || phase === "attaching") && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={phase === "attaching"}
            onClick={attach}
          >
            <CameraIcon />
            <T>Attach frame</T>
          </Button>
        )}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={stop}
          aria-label={phase === "error" ? gt`Dismiss` : gt`Stop preview`}
        >
          <XIcon />
        </Button>
      </div>
      {status && phase !== "error" && (
        <div className="mt-1 text-xs text-muted-foreground" role="status">
          {status === "stale"
            ? gt`Window changed or approval expired. Start again.`
            : status === "blocked"
              ? gt`No input sent. Keep the target visible and review the new preview.`
              : status === "failed"
                ? gt`Could not confirm the action. Check the window before trying again.`
                : status === "instruction"
                  ? gt`Describe the action in your message to get an approval prompt.`
                  : status === "running"
                    ? gt`Running step…`
                    : status === "manual"
                      ? gt`Window control unavailable. You can still ask about the image.`
                      : gt`Done`}
        </div>
      )}
      {review && (
        <WindowStepReview
          key={review.frame.token}
          steps={review.steps}
          preview={review.frame.attachment.previewUrl}
          approve={(points) => void approve(points)}
          dismiss={() => dismiss()}
        />
      )}
    </div>
  );
}
