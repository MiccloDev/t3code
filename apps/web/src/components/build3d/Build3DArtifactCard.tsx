import { useGT } from "gt-react";
import { BoxIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { computeSpecMetrics } from "./build3dGeometry";
import { parseBuild3DSpec } from "./build3dSchema";

export function Build3DArtifactCard(props: {
  readonly code: string;
  readonly isStreaming: boolean;
  readonly onOpenWorkspace?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [showSource, setShowSource] = useState(false);
  const spec = parseBuild3DSpec(props.code);
  const metrics = spec ? computeSpecMetrics(spec) : null;

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
        <button
          type="button"
          onClick={props.onOpenWorkspace}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-primary">
            <BoxIcon className="size-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-foreground">
              {spec ? spec.title : props.isStreaming ? gt`Building 3D model...` : gt`3D Build`}
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {spec && metrics
                ? gt`3D Builds · ${{ parts: spec.parts.length }} parts · ${{ width: Math.round(metrics.widthMm) }}×${{ depth: Math.round(metrics.depthMm) }}×${{ height: Math.round(metrics.heightMm) }} mm`
                : props.isStreaming
                  ? gt`3D Builds · Generating geometry...`
                  : gt`3D Builds`}
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {props.onOpenWorkspace ? (
            <button
              type="button"
              onClick={props.onOpenWorkspace}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
            >
              <ExternalLinkIcon className="size-3.5" />
              {gt`Open`}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            aria-label={showSource ? gt`Hide 3D spec JSON` : gt`Show 3D spec JSON`}
            className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background px-2 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {showSource ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
            {gt`Spec`}
          </button>
        </div>
      </div>

      {showSource ? (
        <div className="max-h-72 overflow-auto border-t border-border bg-background p-2 text-xs">
          {props.children}
        </div>
      ) : null}
    </div>
  );
}
