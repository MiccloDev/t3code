export const STRATA_MONITOR_PATH = "/api/strata-monitor";

export interface StrataMonitorSnapshot {
  readonly available: boolean;
  readonly models: readonly StrataMonitorModel[];
}

export interface StrataMonitorModel {
  readonly name: string;
  readonly state: string;
  readonly contextTokens: number | null;
  readonly contextLimit: number | null;
  readonly decodeTps: number | null;
  readonly prefillTps: number | null;
  readonly lastDecodeTps: number | null;
  readonly cpu: number | null;
  readonly ramUsed: number | null;
  readonly ramTotal: number | null;
  readonly vision: boolean;
  readonly drafting: string | null;
  readonly gpus: readonly {
    readonly index: number;
    readonly name: string;
    readonly utilization: number | null;
    readonly memoryUsed: number | null;
    readonly memoryTotal: number | null;
  }[];
}
