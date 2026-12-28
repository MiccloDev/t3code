import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  BoxIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { computeSpecMetrics } from "./build3dMetrics";
import {
  extractCadScriptMetadata,
  parsePartialBuild3DSpec,
  validateBuild3DSpec,
} from "./build3dSchema";
import { startBuild3DEngine } from "./build3dWorkerClient";

/** The workspace takes longer to load than to click on, so loading starts as the pointer arrives. */
function prepareWorkspace(): void {
  startBuild3DEngine();
  import("./Build3DPanel").catch(() => undefined);
}

export function Build3DArtifactCard(props: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly isStreaming: boolean;
  readonly onOpenWorkspace?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [showSource, setShowSource] = useState(false);
  const isCad = props.language === "t3-cad";
  const cadMeta = isCad ? extractCadScriptMetadata(props.code) : null;
  const spec = isCad ? null : parsePartialBuild3DSpec(props.code);
  const metrics = spec ? computeSpecMetrics(spec) : null;
  const validation = spec && !props.isStreaming ? validateBuild3DSpec(spec) : null;
  const issueCount = validation ? validation.diagnostics.length : 0;

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
        <button
          type="button"
          onPointerEnter={prepareWorkspace}
          onFocus={prepareWorkspace}
          onClick={props.onOpenWorkspace}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-primary">
            <BoxIcon className="size-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                {cadMeta
                  ? cadMeta.title
                  : spec
                    ? spec.title
                    : props.isStreaming
                      ? gt`Building 3D model...`
                      : gt`3D Build`}
              </span>
              {isCad ? (
                <span className="inline-flex shrink-0 items-center rounded-full bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
                  {gt`Manifold CAD`}
                </span>
              ) : validation ? (
                issueCount === 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-1.5 py-0.5 text-3xs font-medium text-success">
                    <CheckCircle2Icon className="size-3" />
                    {gt`DFM OK`}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-1.5 py-0.5 text-3xs font-medium text-warning">
                    <AlertTriangleIcon className="size-3" />
                    {gt`${{ count: issueCount }} checks`}
                  </span>
                )
              ) : null}
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {cadMeta
                ? props.isStreaming
                  ? gt`3D Builds · Streaming parametric CAD...`
                  : cadMeta.approxPartCount > 0
                    ? gt`3D Builds · ${{ parts: cadMeta.approxPartCount }} CAD parts · Watertight Manifold`
                    : gt`3D Builds · Watertight Manifold CAD`
                : spec && metrics
                  ? props.isStreaming
                    ? gt`3D Builds · Streaming ${{ parts: spec.parts.length }} parts...`
                    : gt`3D Builds · ${{ parts: spec.parts.length }} parts · ${{ width: Math.round(metrics.widthMm) }}×${{ depth: Math.round(metrics.depthMm) }}×${{ height: Math.round(metrics.heightMm) }} mm`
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
              onPointerEnter={prepareWorkspace}
              onFocus={prepareWorkspace}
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
            aria-label={showSource ? gt`Hide 3D spec source` : gt`Show 3D spec source`}
            className="inline-flex items-center gap-0.5 rounded-md border border-border bg-background px-2 py-1 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {showSource ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
            {isCad ? gt`Code` : gt`Spec`}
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
