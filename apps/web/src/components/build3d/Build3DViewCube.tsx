import { useGT } from "gt-react";
import type { Build3DCameraPreset } from "./Build3DViewport";

export function Build3DViewCube(props: {
  readonly onSelectPreset: (preset: Build3DCameraPreset) => void;
}) {
  const gt = useGT();
  const faceCls =
    "absolute inset-0 flex items-center justify-center border border-border bg-card text-3xs font-semibold tracking-wider text-foreground/90 select-none transition-colors hover:bg-primary hover:text-primary-foreground cursor-pointer";

  return (
    <div
      className="pointer-events-auto absolute right-3 bottom-16 z-10 flex flex-col items-center gap-1"
      style={{ perspective: "260px" }}
    >
      <div className="relative size-13">
        <div
          data-build3d-viewcube
          className="relative size-full"
          style={{ transformStyle: "preserve-3d" }}
        >
          <button
            type="button"
            onClick={() => props.onSelectPreset("front")}
            aria-label={gt`Front view`}
            className={faceCls}
            style={{ transform: "translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`FRONT`}
          </button>
          <button
            type="button"
            onClick={() => props.onSelectPreset("back")}
            aria-label={gt`Back view`}
            className={faceCls}
            style={{ transform: "rotateY(180deg) translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`BACK`}
          </button>
          <button
            type="button"
            onClick={() => props.onSelectPreset("side")}
            aria-label={gt`Right view`}
            className={faceCls}
            style={{ transform: "rotateY(90deg) translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`RIGHT`}
          </button>
          <button
            type="button"
            onClick={() => props.onSelectPreset("left")}
            aria-label={gt`Left view`}
            className={faceCls}
            style={{ transform: "rotateY(-90deg) translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`LEFT`}
          </button>
          <button
            type="button"
            onClick={() => props.onSelectPreset("top")}
            aria-label={gt`Top view`}
            className={faceCls}
            style={{ transform: "rotateX(90deg) translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`TOP`}
          </button>
          <button
            type="button"
            onClick={() => props.onSelectPreset("under")}
            aria-label={gt`Bottom view`}
            className={faceCls}
            style={{ transform: "rotateX(-90deg) translateZ(26px)", backfaceVisibility: "hidden" }}
          >
            {gt`BTM`}
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={() => props.onSelectPreset("iso")}
        className="rounded border border-border/80 bg-card/85 px-1.5 py-0.5 text-3xs font-semibold tracking-wider text-muted-foreground backdrop-blur hover:bg-accent hover:text-foreground"
      >
        {gt`ISO`}
      </button>
    </div>
  );
}
