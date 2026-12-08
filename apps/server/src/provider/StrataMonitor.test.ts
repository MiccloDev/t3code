import { describe, expect, it } from "vite-plus/test";
import { summarizeStrataStatus } from "./StrataMonitor.ts";

describe("summarizeStrataStatus", () => {
  it("distinguishes a stopped daemon from an empty model list", () => {
    expect(summarizeStrataStatus({ error: "disconnected" })).toEqual({
      available: false,
      models: [],
    });
    expect(summarizeStrataStatus({ instances: [] })).toEqual({ available: true, models: [] });
  });

  it("returns the current request and per-GPU resource stats without upstream internals", () => {
    const snapshot = summarizeStrataStatus({
      installDir: "private path",
      instances: [
        {
          label: "Qwen4 Vision",
          status: "ready",
          vision: true,
          secret: "not exported",
          metrics: {
            live: { state: "generating", prompt_tokens: 18000, generated: 50, tok_s: 80 },
            engine: { max_context: 65536, drafting: "mtp" },
            hardware: {
              gpus: [{ index: 1, name: "5070", util: 42, mem_used: 100, mem_total: 120 }],
            },
            requests: [{ prompt_tokens: 700, output_tokens: 50, decode_tok_s: 81 }],
          },
        },
      ],
    });
    expect(snapshot).toMatchObject({
      available: true,
      models: [
        {
          name: "Qwen4 Vision",
          state: "generating",
          contextTokens: 18050,
          contextLimit: 65536,
          decodeTps: 80,
          lastDecodeTps: 81,
          vision: true,
          drafting: "mtp",
          gpus: [{ index: 1, name: "5070", utilization: 42, memoryUsed: 100, memoryTotal: 120 }],
        },
      ],
    });
    expect(JSON.stringify(snapshot)).not.toContain("private path");
    expect(JSON.stringify(snapshot)).not.toContain("not exported");
  });

  it("does not show an old decode rate as live when the model is idle", () => {
    expect(
      summarizeStrataStatus({
        instances: [
          {
            metrics: {
              live: { state: "idle", tok_s: 80 },
              requests: [{ prompt_tokens: 700, output_tokens: 50, decode_tok_s: 81 }],
            },
          },
        ],
      }).models[0],
    ).toMatchObject({ state: "idle", contextTokens: 750, decodeTps: null, lastDecodeTps: 81 });
  });
});
