import type { StrataMonitorSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

const strataStatusUrl = "http://127.0.0.1:59768/api/native";
const offline: StrataMonitorSnapshot = { available: false, models: [] };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.slice(0, 8).map(record) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, 160) : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function summarizeStrataStatus(value: unknown): StrataMonitorSnapshot {
  const body = record(value);
  if (!Array.isArray(body.instances)) return offline;
  return {
    available: true,
    models: records(body.instances).map((instance) => {
      const metrics = record(instance.metrics);
      const live = record(metrics.live);
      const engine = record(metrics.engine);
      const hardware = record(metrics.hardware);
      const last = records(metrics.requests)[0] ?? {};
      const state = text(live.state) ?? text(instance.phase) ?? text(instance.status) ?? "idle";
      const busy = state === "generating" || state === "reading";
      const activePrompt = number(live.prompt_total) ?? number(live.prompt_tokens);
      const contextTokens =
        busy && activePrompt !== null
          ? activePrompt + (number(live.generated) ?? 0)
          : number(last.prompt_tokens) === null
            ? null
            : (number(last.prompt_tokens) ?? 0) + (number(last.output_tokens) ?? 0);
      return {
        name: text(instance.label) ?? text(instance.model) ?? "Strata",
        state,
        contextTokens,
        contextLimit:
          number(engine.max_context) ?? number(engine.context) ?? number(instance.context),
        decodeTps: busy ? number(live.tok_s) : null,
        prefillTps: busy ? number(live.prefill_tok_s_mean) : null,
        lastDecodeTps: number(last.decode_tok_s),
        cpu: number(hardware.cpu),
        ramUsed: number(hardware.ram_used),
        ramTotal: number(hardware.ram_total),
        vision: instance.vision === true,
        drafting: text(engine.drafting),
        gpus: records(hardware.gpus).map((gpu, i) => ({
          index: number(gpu.index) ?? i,
          name: text(gpu.name) ?? "GPU",
          utilization: number(gpu.util),
          memoryUsed: number(gpu.mem_used),
          memoryTotal: number(gpu.mem_total),
        })),
      };
    }),
  };
}

export const readStrataMonitor = HttpClient.get(strataStatusUrl).pipe(
  Effect.flatMap((response) =>
    response.status >= 200 && response.status < 300
      ? Effect.map(response.json, summarizeStrataStatus)
      : Effect.succeed(offline),
  ),
  Effect.timeout("1500 millis"),
  Effect.orElseSucceed(() => offline),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.provide(FetchHttpClient.layer),
);
