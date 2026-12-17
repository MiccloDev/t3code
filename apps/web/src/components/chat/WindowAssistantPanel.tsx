import type { AssistantMode, EnvironmentId, WindowStep } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, ScanEyeIcon } from "lucide-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { TextFieldSpeechControls, useTextFieldSpeech } from "~/speech/useTextFieldSpeech";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  createWindowAssistant,
  type AssistantInvoke,
  type AssistantPhase,
  type Connection,
  type ReviewFrame,
} from "./windowAssistantSession";

type Props = {
  environmentId: EnvironmentId;
  video: RefObject<HTMLVideoElement | null>;
  label: string;
  invoke: AssistantInvoke;
};

export function WindowAssistantPanel(props: Props) {
  const [connection, setConnection] = useState<Connection | "pending" | "offline" | null>(null);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A picker can close while local model discovery is running.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function connect() {
    setConnection("pending");
    const response = await props.invoke({ kind: "connect", label: props.label }).catch(() => null);
    if (response?.kind === "ready" && (!mounted.current || !response.models.length)) {
      void props.invoke({ kind: "disconnect", session: response.session }).catch(() => undefined);
    }
    if (mounted.current)
      setConnection(response?.kind === "ready" && response.models.length ? response : "offline");
  }
  if (connection === "offline")
    return (
      <p role="status" className="mt-2 text-xs text-muted-foreground">
        <T>Start Ollama with a local vision model, then reopen the preview.</T>
      </p>
    );
  if (!connection || connection === "pending")
    return (
      <div className="mt-2 flex items-center gap-2 border-t pt-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={connect}
          disabled={connection === "pending"}
        >
          <ScanEyeIcon />
          <T>Desktop assistant</T>
        </Button>
        <span className="text-xs text-muted-foreground">
          <T>Only frames you attach are shared.</T>
        </span>
      </div>
    );
  return <AssistantControls {...props} connection={connection} />;
}

function AssistantControls({
  connection,
  video,
  environmentId,
  invoke,
}: Props & { connection: Connection }) {
  const gt = useGT();
  const [mode, setMode] = useState<AssistantMode>("watch");
  const [model, setModel] = useState(connection.models[0]!);
  const [goal, setGoal] = useState("");
  const [phase, setPhase] = useState<AssistantPhase>("idle");
  const [history, setHistory] = useState<ReviewFrame[]>([]);
  const [offset, setOffset] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const controller = useRef<ReturnType<typeof createWindowAssistant> | null>(null);
  const session = connection.session;
  const pending = phase === "confirm";
  const active = pending || phase === "reading" || phase === "watching" || phase === "running";
  const pause = useStableCallback(() => controller.current?.pause());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind the native session and emergency stop to this preview.
  useLayoutEffect(() => {
    if (!video.current) return;
    const driver = createWindowAssistant({
      invoke,
      session,
      video: video.current,
      phase: setPhase,
      review: (frame) => {
        setHistory((past) => [frame, ...past.slice(0, 5)]);
        setOffset(0);
      },
    });
    controller.current = driver;
    const unsubscribe = window.desktopBridge?.onWindowAssistantStop?.((key) => {
      if (key === session) driver.pause();
    });
    return () => {
      unsubscribe?.();
      driver.dispose();
      controller.current = null;
    };
  }, [invoke, session, video]);
  function start(text: string) {
    if (!text.trim() || text.length > 2000) return;
    setOffset(0);
    controller.current?.start({ model, mode, goal: text.trim() });
  }
  const speech = useTextFieldSpeech({
    environmentId,
    ownerKey: "window-assistant-" + session,
    text: goal,
    textareaRef: textarea,
    onTextChange: (text) => {
      setGoal(text);
      if (mode === "collaborate" && text.trim()) {
        const command = text.startsWith(goal) ? text.slice(goal.length) : text;
        if (/^(stop|pause|cancel)[.!?]?$/i.test(command.trim())) pause();
        else start(text);
      }
    },
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Barge-in stops native proposals and local speech playback.
  useLayoutEffect(() => {
    if (speech.state.phase === "recording") pause();
  }, [speech.state.phase, pause]);

  const modes: Record<AssistantMode, string> = {
    watch: gt`Watch`,
    guide: gt`Guide`,
    control: gt`Control`,
    collaborate: gt`Collaborate`,
  };
  const hints: Record<AssistantMode, string> = {
    watch: gt`What should I watch for?`,
    guide: gt`What would you like to learn?`,
    control: gt`Describe the task. Put text to type in quotes.`,
    collaborate: gt`Speak to interrupt or give the next instruction.`,
  };
  const state: Record<AssistantPhase, string> = {
    idle: gt`Ready`,
    reading: gt`Reading window…`,
    watching: gt`Watching for changes`,
    confirm: gt`Review the next step`,
    running: gt`Running step…`,
    paused: gt`Paused`,
    stale: gt`Window changed or approval expired. Start again.`,
    error: gt`No valid response. Check the model and try again.`,
  };
  const labels: Record<WindowStep["action"], string> = {
    done: gt`Done`,
    wait: gt`Wait`,
    point: gt`Guide`,
    click: gt`Click`,
    doubleClick: gt`Double-click`,
    scrollUp: gt`Scroll up`,
    scrollDown: gt`Scroll down`,
    type: gt`Type text`,
    tab: "Tab",
    enter: "Enter",
    escape: "Esc",
  };
  const current = history[offset];
  const step = current?.step;
  const marker =
    step && ["point", "click", "doubleClick", "scrollUp", "scrollDown"].includes(step.action)
      ? step
      : null;
  const canAim = pending && !!marker;
  return (
    <section
      aria-label={gt`Desktop assistant`}
      className="mt-2 flex max-h-[42vh] flex-col gap-2 overflow-y-auto border-t pt-2"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          speech.cancel();
          pause();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <ToggleGroup
          size="xs"
          value={[mode]}
          onValueChange={(values) => {
            const next = values[0] as AssistantMode | undefined;
            if (next) {
              if (next === "collaborate") window.speechSynthesis?.getVoices();
              pause();
              setMode(next);
              setHistory([]);
              setOffset(0);
            }
          }}
        >
          {(["watch", "guide", "control", "collaborate"] as const).map((item) => (
            <ToggleGroupItem
              key={item}
              value={item}
              disabled={!connection.control && (item === "control" || item === "collaborate")}
            >
              {modes[item]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="max-w-full">
          <Select
            value={model}
            onValueChange={(value) => {
              if (value) {
                pause();
                setModel(value);
              }
            }}
          >
            <SelectTrigger variant="ghost" size="xs" aria-label={gt`Vision model`}>
              <span className="max-w-48 truncate">{model}</span>
            </SelectTrigger>
            <SelectPopup>
              {connection.models.map((id) => (
                <SelectItem key={id} value={id}>
                  {id}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      <div className="text-xs text-muted-foreground">
        <T>Start sends changed frames to local Ollama. Approve each action.</T>
        {connection.control && <span className="ms-1">Esc × 2</span>}
        {mode === "collaborate" && !speech.available && <p>{gt`Voice input unavailable`}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <div className="min-w-36 flex-1">
          <Textarea
            ref={textarea}
            rows={1}
            size="sm"
            maxLength={2000}
            value={goal}
            readOnly={speech.freezesEditor}
            aria-label={gt`Assistant task`}
            placeholder={hints[mode]}
            onChange={(event) => {
              if (active) pause();
              setGoal(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                speech.submitAfterDictation(start);
              }
            }}
          />
        </div>
        <TextFieldSpeechControls speech={speech} />
        {active ? (
          <Button type="button" variant="secondary" size="sm" onClick={pause}>
            <PauseIcon />
            <T>Pause</T>
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={!goal.trim() && !speech.blocksSubmission}
            onClick={() => speech.submitAfterDictation(start)}
          >
            <PlayIcon />
            <T>Start</T>
          </Button>
        )}
      </div>
      <div className="flex items-center justify-between gap-1 text-xs">
        <span role="status" className="font-medium">
          {state[phase]}
        </span>
        {history.length > 1 && !pending && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Previous frame`}
              disabled={offset >= history.length - 1}
              onClick={() => {
                if (active) pause();
                setOffset(offset + 1);
              }}
            >
              <ChevronLeftIcon />
            </Button>
            {history.length - offset} / {history.length}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Next frame`}
              disabled={!offset}
              onClick={() => setOffset(offset - 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        )}
      </div>
      {current && step && (
        <div className="flex flex-wrap items-start gap-2 text-xs">
          <button
            type="button"
            disabled={!canAim}
            className="relative max-w-full overflow-hidden rounded-md enabled:cursor-crosshair"
            aria-label={gt`Adjust target`}
            onClick={(event) => {
              if (!canAim || !event.detail) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const point = {
                x: Math.round(((event.clientX - rect.left) * 1000) / rect.width),
                y: Math.round(((event.clientY - rect.top) * 1000) / rect.height),
              };
              setHistory((past) => [{ ...current, step: { ...step, ...point } }, ...past.slice(1)]);
            }}
          >
            <img
              className="max-h-40 max-w-full"
              alt=""
              src={`data:image/jpeg;base64,${current.image}`}
            />
            {marker && (
              <span
                className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary/20 ring-2 ring-primary"
                style={{ left: marker.x / 10 + "%", top: marker.y / 10 + "%" }}
              />
            )}
          </button>
          <div className="min-w-40 flex-1 space-y-2 break-words">
            <p>{step.note}</p>
            {pending && (
              <>
                {canAim && (
                  <p className="text-muted-foreground">
                    <T>Click the image to correct the target.</T>
                  </p>
                )}
                <p className="font-medium">
                  {labels[step.action]}{" "}
                  {step.text && <code className="whitespace-pre-wrap">{step.text}</code>}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="xs"
                    onClick={() =>
                      void controller.current?.approve(
                        marker ? { x: marker.x, y: marker.y } : undefined,
                      )
                    }
                  >
                    <T>Approve step</T>
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={pause}>
                    <T>Reject</T>
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
