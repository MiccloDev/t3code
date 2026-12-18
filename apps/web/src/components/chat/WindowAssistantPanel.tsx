import type { WindowStep } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";

export function WindowStepReview({
  step,
  preview,
  approve,
  dismiss,
}: {
  step: WindowStep;
  preview: string;
  approve: (point?: { x: number; y: number }) => void;
  dismiss: () => void;
}) {
  const gt = useGT();
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const marker = point ?? step;
  const guide = step.action === "point";
  const target = guide || ["click", "doubleClick", "scrollUp", "scrollDown"].includes(step.action);
  const labels: Record<WindowStep["action"], string> = {
    point: gt`Guide`,
    click: gt`Click`,
    doubleClick: gt`Double-click`,
    scrollUp: gt`Scroll up`,
    scrollDown: gt`Scroll down`,
    type: gt`Type text`,
    enter: "Enter",
    tab: "Tab",
    escape: "Esc",
    wait: "",
    done: "",
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3 border-t pt-2 text-xs">
      <button
        type="button"
        disabled={!target || guide}
        className="relative max-w-full overflow-hidden rounded-md enabled:cursor-crosshair"
        aria-label={gt`Adjust target`}
        onClick={(event) => {
          if (!event.detail) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setPoint({
            x: Math.round(((event.clientX - rect.left) * 1000) / rect.width),
            y: Math.round(((event.clientY - rect.top) * 1000) / rect.height),
          });
        }}
      >
        <img className="max-h-40 max-w-full" alt="" src={preview} />
        {target && (
          <span
            className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary/20 ring-2 ring-primary"
            style={{ left: marker.x / 10 + "%", top: marker.y / 10 + "%" }}
          />
        )}
      </button>
      <div className="min-w-36 flex-1 space-y-2 break-words">
        <p className="font-medium">
          {labels[step.action]}{" "}
          {step.text && <code className="whitespace-pre-wrap">{step.text}</code>}
        </p>
        {target && !guide && (
          <p className="text-muted-foreground">
            <T>Click the image to correct the target.</T>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {!guide && (
            <Button type="button" size="xs" onClick={() => approve(point)}>
              <T>Approve step</T>
            </Button>
          )}
          <Button type="button" size="xs" variant="outline" onClick={dismiss}>
            {guide ? gt`Dismiss` : gt`Reject`}
          </Button>
        </div>
      </div>
    </div>
  );
}
