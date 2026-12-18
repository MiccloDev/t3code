import type { WindowStep, WindowPoint } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";

function hasTarget(step: WindowStep) {
  return ["point", "click", "doubleClick", "scrollUp", "scrollDown"].includes(step.action);
}

export function WindowStepReview({
  steps,
  preview,
  approve,
  dismiss,
}: {
  steps: readonly WindowStep[];
  preview: string;
  approve: (points?: readonly WindowPoint[]) => void;
  dismiss: () => void;
}) {
  const gt = useGT();
  const [index, setIndex] = useState(0);
  const [points, setPoints] = useState<readonly WindowPoint[]>();
  const step = steps[index]!;
  const guide = step.action === "point";
  const multiple = steps.length > 1;
  const target = hasTarget(step);
  const locations = points ?? steps;
  const markers = new Map<string, { point: WindowPoint; numbers: number[] }>();
  for (const [i, item] of steps.entries()) {
    if (!hasTarget(item)) continue;
    const point = locations[i]!;
    const key = point.x + "," + point.y;
    const marker = markers.get(key);
    if (marker) marker.numbers.push(i + 1);
    else markers.set(key, { point, numbers: [i + 1] });
  }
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
          setPoints(
            locations.map((p, i) =>
              i !== index
                ? { x: p.x, y: p.y }
                : {
                    x: Math.round(((event.clientX - rect.left) * 1000) / rect.width),
                    y: Math.round(((event.clientY - rect.top) * 1000) / rect.height),
                  },
            ),
          );
        }}
      >
        <img
          className={multiple ? "max-h-52 max-w-full" : "max-h-40 max-w-full"}
          alt=""
          src={preview}
        />
        {Array.from(markers, ([key, { point, numbers }]) => (
          <span
            key={key}
            className={
              "pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white ring-2 " +
              (numbers.includes(index + 1) ? "ring-blue-600" : "ring-slate-700")
            }
            style={{ left: point.x / 10 + "%", top: point.y / 10 + "%" }}
          >
            {multiple && (
              <span
                className={
                  "absolute flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white shadow " +
                  (numbers.includes(index + 1) ? "bg-blue-600 " : "bg-slate-700 ") +
                  (point.x > 800 ? "right-full " : "left-full ") +
                  (point.y < 120 ? "top-2" : "bottom-2")
                }
              >
                {numbers.join(",")}
              </span>
            )}
          </span>
        ))}
      </button>
      <div className="min-w-36 flex-1 space-y-2 break-words">
        {multiple ? (
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
            {steps.map((item, i) => (
              <Button
                key={`${item.action}-${item.x}-${item.y}-${i + 1}`}
                type="button"
                size="xs"
                variant={index === i ? "secondary" : "outline"}
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                {i + 1}. {labels[item.action]}
              </Button>
            ))}
          </div>
        ) : (
          <p className="font-medium">
            {labels[step.action]}{" "}
            {step.text && <code className="whitespace-pre-wrap">{step.text}</code>}
          </p>
        )}
        {multiple && steps[0]?.text && <code className="whitespace-pre-wrap">{steps[0].text}</code>}
        {target && !guide && (
          <p className="text-muted-foreground">
            <T>Click the image to correct the target.</T>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {!guide && (
            <Button type="button" size="xs" onClick={() => approve(points)}>
              {multiple ? <T>Approve all steps</T> : <T>Approve step</T>}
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
