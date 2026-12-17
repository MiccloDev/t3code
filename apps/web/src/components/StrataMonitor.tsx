import { STRATA_MONITOR_PATH, type StrataMonitorSnapshot } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ActivityIcon, PanelRightCloseIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const noConnection: StrataMonitorSnapshot = { available: false, models: [] };
const gib = (value: number | null) => (value === null ? "-" : (value / 2 ** 30).toFixed(1));
const tps = (value: number | null) => (value === null ? "-" : `${value.toFixed(1)} t/s`);
const ratio = (used: number | null, total: number | null) =>
  used === null || total === null || total <= 0 ? 0 : Math.round((used / total) * 100);
const count = (value: number | null) => (value === null ? "-" : value.toLocaleString());

export function StrataMonitor() {
  const gt = useGT();
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3.strataMonitor.collapsed",
    false,
    Schema.Boolean,
  );
  const [snapshot, setSnapshot] = useState<StrataMonitorSnapshot | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the monitor in sync with the local Strata status endpoint while visible.
  useEffect(() => {
    if (collapsed) return;
    const controller = new AbortController();
    let next: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let busy = false;
      try {
        if (document.visibilityState !== "hidden") {
          const token = await readDesktopPrimaryBearerToken();
          if (controller.signal.aborted) return;
          const response = await fetch(resolvePrimaryEnvironmentHttpUrl(STRATA_MONITOR_PATH), {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            redirect: "error",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2_500)]),
          });
          if (!response.ok) throw new Error("Monitor unavailable");
          const data = (await response.json()) as StrataMonitorSnapshot;
          if (controller.signal.aborted) return;
          setSnapshot(data);
          busy = data.models.some(({ state }) => state === "generating" || state === "reading");
        }
      } catch {
        if (!controller.signal.aborted) setSnapshot(noConnection);
      }
      if (!controller.signal.aborted) next = setTimeout(() => void poll(), busy ? 1_000 : 3_000);
    };
    void poll();
    return () => {
      controller.abort();
      if (next !== undefined) clearTimeout(next);
    };
  }, [collapsed]);

  const title = gt`Strata monitor`;
  if (collapsed) {
    return (
      <aside className="border-border/60 flex shrink-0 flex-col items-center border-l px-1.5 pb-1.5 mt-(--workspace-topbar-height) pt-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Show Strata monitor`}
          title={title}
          className="[-webkit-app-region:no-drag]"
          onClick={() => setCollapsed(false)}
        >
          <ActivityIcon className="size-4" />
        </Button>
      </aside>
    );
  }

  return (
    <aside
      aria-label={title}
      className="bg-background border-border/60 flex w-60 shrink-0 flex-col border-l pt-(--workspace-topbar-height)"
    >
      <header className="border-border/60 flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3 [-webkit-app-region:no-drag]">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <ActivityIcon className="text-muted-foreground size-4 shrink-0" />
          {title}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Collapse Strata monitor`}
          onClick={() => setCollapsed(true)}
        >
          <PanelRightCloseIcon className="size-4" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {snapshot === null ? (
          <p className="text-muted-foreground text-xs">{gt`Connecting to Strata...`}</p>
        ) : !snapshot.available ? (
          <p className="text-muted-foreground text-xs">{gt`Strata is not reachable.`}</p>
        ) : snapshot.models.length === 0 ? (
          <p className="text-muted-foreground text-xs">{gt`No Strata model loaded.`}</p>
        ) : (
          snapshot.models.map((model) => {
            const active = model.state === "reading" || model.state === "generating";
            const speed = active ? model.decodeTps : model.lastDecodeTps;
            const state =
              model.state === "reading"
                ? gt`Reading prompt`
                : model.state === "generating"
                  ? gt`Generating`
                  : model.state === "loading"
                    ? gt`Loading`
                    : model.state === "idle" || model.state === "ready"
                      ? gt`Ready`
                      : model.state;
            const contextFill = ratio(model.contextTokens, model.contextLimit);
            return (
              <section key={model.name} className="space-y-3">
                <div>
                  <div className="text-xs font-medium break-words">{model.name}</div>
                  <div className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
                    <span
                      className={
                        active
                          ? "bg-primary size-1.5 rounded-full"
                          : "bg-muted-foreground size-1.5 rounded-full"
                      }
                    />
                    {state}
                    {model.drafting === "mtp" ? ` \u00b7 ${gt`MTP`}` : ""}
                    {model.vision ? ` \u00b7 ${gt`Vision`}` : ""}
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                  <div>
                    <dt className="text-muted-foreground">
                      {active ? gt`Decode` : gt`Last decode`}
                    </dt>
                    <dd className="mt-0.5 font-medium">{tps(speed)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{gt`Prefill`}</dt>
                    <dd className="mt-0.5 font-medium">{tps(model.prefillTps)}</dd>
                  </div>
                </dl>
                <div className="space-y-1">
                  <div className="flex justify-between gap-2 text-xs tabular-nums">
                    <span className="text-muted-foreground">{gt`Context`}</span>
                    <span>
                      {count(model.contextTokens)} / {count(model.contextLimit)}
                    </span>
                  </div>
                  <Meter value={contextFill} label={gt`Context`} />
                </div>
                {model.gpus.map((gpu) => (
                  <div key={gpu.index} className="space-y-1 text-xs tabular-nums">
                    <div className="flex justify-between gap-2">
                      <SharedTooltipTrigger label={gpu.name} render={<span className="truncate" />}>
                        {gpu.name.replace(/^NVIDIA GeForce /, "")}
                      </SharedTooltipTrigger>
                      <span className="text-muted-foreground">
                        {gpu.utilization === null ? "-" : `${Math.round(gpu.utilization)}%`}
                      </span>
                    </div>
                    <Meter
                      value={ratio(gpu.memoryUsed, gpu.memoryTotal)}
                      label={`${gpu.name} VRAM`}
                    />
                    <div className="text-muted-foreground text-2xs">
                      {gt`${{ used: gib(gpu.memoryUsed) }} / ${{ total: gib(gpu.memoryTotal) }} GiB VRAM`}
                    </div>
                  </div>
                ))}
                <dl className="border-border/60 space-y-1 border-t pt-2 text-xs tabular-nums">
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">CPU</dt>
                    <dd>{model.cpu === null ? "-" : `${Math.round(model.cpu)}%`}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted-foreground">RAM</dt>
                    <dd>
                      {gib(model.ramUsed)} / {gib(model.ramTotal)} GiB
                    </dd>
                  </div>
                </dl>
              </section>
            );
          })
        )}
      </div>
    </aside>
  );
}

function Meter({ value, label }: { readonly value: number; readonly label: string }) {
  const fill = Math.max(0, Math.min(value, 100));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={fill}
      className="bg-muted h-1 overflow-hidden rounded-full"
    >
      <div className="bg-primary/75 h-full rounded-full" style={{ width: `${fill}%` }} />
    </div>
  );
}
