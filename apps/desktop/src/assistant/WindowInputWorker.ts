// @effect-diagnostics globalTimers:off globalDate:off -- Native key polling runs entirely in the standalone input child.
import { DataType, load, open } from "ffi-rs";
import { inputSim } from "@crowecawcaw/xa11y";
import { loadWindowsForegroundApi } from "../electron/WindowsForeground.ts";
import type { WindowStep } from "@t3tools/contracts";

export type TargetStep = { step: WindowStep; width: number; height: number };
export type TargetPlan = { steps: readonly WindowStep[]; width: number; height: number };
export type InputRequest =
  | { kind: "bind"; id: string; task: boolean }
  | { kind: "mark"; target: TargetStep }
  | { kind: "run"; target: TargetPlan }
  | { kind: "clear" };
export type InputReply =
  | { kind: "ready"; pid: number }
  | { kind: "complete" | "failed" | "blocked" | "hidden" | "interrupt" }
  | { kind: "marker"; x: number; y: number };

function reply(message: InputReply) {
  process.send?.(message);
}
process.once("disconnect", () => process.exit(0));

async function start() {
  const api = await loadWindowsForegroundApi();
  const library = "assistant-user";
  open({ library, path: "user32.dll" });
  open({ library: "assistant-dwm", path: "dwmapi.dll" });
  load({
    library,
    funcName: "SetProcessDpiAwarenessContext",
    paramsType: [DataType.BigInt],
    paramsValue: [-4n],
    retType: DataType.I32,
  });
  let hwnd = 0n;
  let pid = 0;
  let lastEscape = 0;
  let held = false;
  let task = false;
  let revision = 0;
  setInterval(() => {
    const down = api.isKeyDown(27);
    if (down && !held) {
      const now = Date.now();
      revision++;
      if (task || now - lastEscape < 850) {
        reply({ kind: "interrupt" });
      }
      lastEscape = now;
    }
    held = down;
  }, 60);
  let marker: ReturnType<typeof setInterval> | undefined;
  const valid = () =>
    hwnd !== 0n && pid !== 0 && api.getWindowThreadAndProcessId(hwnd).processId === pid;
  function locate({ step, width, height }: TargetStep) {
    if (!valid()) return;
    const rect = Buffer.alloc(16);
    const ok = load({
      library: "assistant-dwm",
      funcName: "DwmGetWindowAttribute",
      paramsType: [DataType.BigInt, DataType.U32, DataType.U8Array, DataType.U32],
      paramsValue: [hwnd, 9, rect, 16],
      retType: DataType.I32,
    });
    const x = rect.readInt32LE(0),
      y = rect.readInt32LE(4);
    const visible = { x, y, width: rect.readInt32LE(8) - x, height: rect.readInt32LE(12) - y };
    const bounds = [ok === 0 ? visible : undefined, api.getWindowRect(hwnd)].find(
      (b) =>
        b &&
        b.width > 0 &&
        b.height > 0 &&
        Math.abs(b.width - width) <= 2 &&
        Math.abs(b.height - height) <= 2,
    );
    if (!bounds) return;
    return {
      x: bounds.x + Math.round(((bounds.width - 1) * step.x) / 1000),
      y: bounds.y + Math.round(((bounds.height - 1) * step.y) / 1000),
    };
  }

  function ownsPoint(x: number, y: number) {
    const point = Buffer.alloc(8);
    point.writeInt32LE(x, 0);
    point.writeInt32LE(y, 4);
    const hit = load({
      library,
      funcName: "WindowFromPoint",
      paramsType: [DataType.BigInt],
      paramsValue: [point.readBigInt64LE()],
      retType: DataType.BigInt,
    }) as bigint;
    return (
      hit !== 0n &&
      load({
        library,
        funcName: "GetAncestor",
        paramsType: [DataType.BigInt, DataType.U32],
        paramsValue: [hit, 2],
        retType: DataType.BigInt,
      }) === hwnd
    );
  }

  function locateForInput(target: TargetStep) {
    return api.getForegroundWindow() === hwnd ? locate(target) : undefined;
  }

  async function execute({
    steps,
    width,
    height,
  }: TargetPlan): Promise<"blocked" | "failed" | "complete"> {
    const current = revision;
    // Windows can finish activating the other process after SetForegroundWindow returns.
    for (let i = 0; i < 20 && api.getForegroundWindow() !== hwnd; i++) {
      if (current !== revision || !valid() || api.isKeyDown(27)) return "blocked";
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    for (const [index, step] of steps.entries()) {
      if (index > 0) await new Promise<void>((resolve) => setTimeout(resolve, 140));
      const result = await executeStep({ step, width, height }, current);
      // Only a zero-input failure may offer the entire plan again.
      if (result === "blocked") return index === 0 ? "blocked" : "failed";
    }
    return "complete";
  }

  async function executeStep(target: TargetStep, current: number) {
    const point = locateForInput(target);
    if (current !== revision || !point || [1, 2, 4, 16, 17, 18, 27, 91, 92].some(api.isKeyDown))
      return "blocked";
    const { x, y } = point;
    const { action, text } = target.step;
    const input = inputSim();
    if (action === "type") {
      for (const character of text) {
        if (current !== revision || !locateForInput(target) || api.isKeyDown(27))
          throw new Error("Typing interrupted");
        await input.typeText(character);
      }
      return;
    }
    if (action === "tab" || action === "enter" || action === "escape")
      return input.press(action === "tab" ? "Tab" : action === "enter" ? "Enter" : "Escape");
    if (!ownsPoint(x, y)) return "blocked";
    if (action === "click") return input.click([x, y]);
    if (action === "doubleClick") return input.doubleClick([x, y]);
    if (action === "scrollUp" || action === "scrollDown")
      return input.scroll([x, y], 0, action === "scrollDown" ? 3 : -3);
    throw new Error("Invalid action");
  }

  process.on("message", (request: InputRequest) => {
    revision++;
    clearInterval(marker);
    switch (request.kind) {
      case "bind": {
        if (hwnd !== 0n) return;
        task = request.task;
        hwnd = BigInt(request.id);
        pid = api.getWindowThreadAndProcessId(hwnd).processId;
        reply(valid() ? { kind: "ready", pid } : { kind: "failed" });
        break;
      }
      case "clear":
        break;
      case "mark": {
        let last = "";
        const update = () => {
          const point = locate(request.target);
          const p = point && ownsPoint(point.x, point.y) ? point : undefined;
          const key = p ? `${p.x},${p.y}` : "hidden";
          if (last === key) return;
          last = key;
          reply(p ? { kind: "marker", ...p } : { kind: "hidden" });
        };
        update();
        marker = setInterval(update, 200);
        break;
      }
      case "run":
        void execute(request.target).then(
          (kind) => reply({ kind }),
          () => reply({ kind: "failed" }),
        );
        break;
    }
  });
}
void start().catch(() => process.exit(1));
