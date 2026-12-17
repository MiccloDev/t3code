import { T, useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { WindowAssistantPanel } from "./WindowAssistantPanel";
import { CameraIcon, MonitorPlayIcon, XIcon } from "lucide-react";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export interface DesktopWatchHandle {
  start: () => void;
}

export function DesktopWatchButton({ onStart }: { onStart: () => void }) {
  const gt = useGT();
  const label = gt`Watch a window`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} onClick={onStart} />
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
  environmentId,
  onAttach,
}: {
  environmentId: EnvironmentId;
  ref: Ref<DesktopWatchHandle>;
  onAttach: (files: File[]) => void;
}) {
  const gt = useGT();
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | null>(null);
  const [label, setLabel] = useState("");
  const [phase, setPhase] = useState<"idle" | "starting" | "live" | "attaching" | "error">("idle");

  const stop = useStableCallback(() => {
    session.current?.abort();
    session.current = null;
    setPhase("idle");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the local media tracks on navigation or draft replacement.
  useLayoutEffect(() => {
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      session.current?.abort();
    };
  }, [stop]);

  function fail() {
    stop();
    setPhase("error");
  }

  async function start() {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    setPhase("starting");
    try {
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
      if (!signal.aborted) setPhase("live");
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof DOMException && cause.name === "NotAllowedError") stop();
      else fail();
    }
  }

  useImperativeHandle(ref, () => ({ start }));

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
            <T>Could not preview this window. Check screen recording permissions and try again.</T>
          ) : phase === "starting" ? (
            <T>Starting preview…</T>
          ) : (
            <>
              <div className="font-medium">
                <T>Live preview</T>
              </div>
              <div className="text-muted-foreground">
                {window.desktopBridge?.windowAssistant ? (
                  <span className="block truncate">{label}</span>
                ) : (
                  <T>Only frames you attach are shared.</T>
                )}
              </div>
            </>
          )}
        </div>
        {(phase === "live" || phase === "attaching") && (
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
      {window.desktopBridge?.windowAssistant && (phase === "live" || phase === "attaching") ? (
        <WindowAssistantPanel
          environmentId={environmentId}
          video={video}
          label={label}
          invoke={window.desktopBridge.windowAssistant}
        />
      ) : null}
    </div>
  );
}
