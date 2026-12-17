import type {
  AssistantMode,
  DesktopBridge,
  WindowAssistantResponse,
  WindowStep,
} from "@t3tools/contracts";
import { changedFrame, sampleWindow, visionFrame } from "./windowFrames";

export type AssistantInvoke = NonNullable<DesktopBridge["windowAssistant"]>;
export type Connection = Extract<WindowAssistantResponse, { kind: "ready" }>;
export type ReviewFrame = { image: string; step: WindowStep };
export type AssistantPhase =
  | "idle"
  | "reading"
  | "watching"
  | "confirm"
  | "running"
  | "stale"
  | "error"
  | "paused";

export function createWindowAssistant(input: {
  invoke: AssistantInvoke;
  session: string;
  video: HTMLVideoElement;
  phase: (status: AssistantPhase) => void;
  review: (frame: ReviewFrame) => void;
}) {
  const { invoke, session, video, phase } = input;
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let proposal:
    | { key: string; sample: Uint8ClampedArray; width: number; height: number }
    | undefined;
  let previous: Uint8ClampedArray | undefined;
  let options: { mode: AssistantMode; goal: string; model: string };
  let speech: SpeechSynthesisUtterance | undefined;
  let closed = false;

  function pause(status: AssistantPhase = "paused") {
    version++;
    clearTimeout(timer);
    previous = undefined;
    proposal = undefined;
    if (speech) window.speechSynthesis.cancel();
    speech = undefined;
    if (!closed) {
      phase(status);
      void invoke({ kind: "pause", session }).catch(() => undefined);
    }
  }

  function speak(note: string) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const voices = synth.getVoices().filter((v) => v.localService);
    const voice =
      voices.find((v) => v.lang.startsWith(navigator.language.split("-")[0]!)) ?? voices[0];
    if (!voice) return;
    if (speech) synth.cancel();
    speech = new SpeechSynthesisUtterance(note);
    speech.voice = voice;
    synth.speak(speech);
  }

  function schedule() {
    phase("watching");
    timer = setTimeout(() => void observe(), 1500);
  }

  async function observe() {
    if (closed) return;
    const sample = sampleWindow(video);
    if (!sample) return pause("stale");
    if (previous && !changedFrame(previous, sample)) return schedule();
    const captured = visionFrame(video, options.mode !== "watch");
    if (!captured) return pause("error");
    const { preview, ...frame } = captured;
    previous = sample;
    phase("reading");
    const turn = version;
    const response = await invoke({ kind: "analyze", session, ...options, ...frame }).catch(
      () => null,
    );
    if (turn !== version || closed) return;
    if (response?.kind !== "step") return pause(response?.kind === "stopped" ? "paused" : "error");
    const { step } = response;
    input.review({ step, image: preview });
    if (options.mode === "collaborate") speak(step.note);
    if (response.proposal) {
      proposal = { key: response.proposal, sample, width: frame.width, height: frame.height };
      phase("confirm");
      timer = setTimeout(() => pause("stale"), 30000);
    } else if (step.action === "done" && options.mode !== "watch") phase("idle");
    else schedule();
  }

  return {
    start(next: typeof options) {
      if (closed) return;
      pause("idle");
      options = next;
      void observe();
    },
    pause,
    async approve(point?: { x: number; y: number }) {
      const pending = proposal;
      if (!pending || closed) return;
      const sample = sampleWindow(video);
      if (
        !sample ||
        video.videoWidth !== pending.width ||
        video.videoHeight !== pending.height ||
        changedFrame(pending.sample, sample)
      )
        return pause("stale");
      proposal = undefined;
      clearTimeout(timer);
      const turn = version;
      phase("running");
      const result = await invoke({
        kind: "approve",
        session,
        proposal: pending.key,
        ...(point ? { point } : {}),
      }).catch(() => null);
      if (turn !== version || closed) return;
      if (result?.kind !== "ok") return pause("stale");
      // Focus changes after a click or Tab can be smaller than the idle change threshold.
      previous = undefined;
      schedule();
    },
    dispose() {
      closed = true;
      pause();
      void invoke({ kind: "disconnect", session }).catch(() => undefined);
    },
  };
}
