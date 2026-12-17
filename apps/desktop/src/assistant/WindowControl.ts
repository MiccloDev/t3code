// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Bound the lifetime of the native input child outside the renderer.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import { BrowserWindow, screen } from "electron";
import type { InputReply, InputRequest, TargetStep } from "./WindowInputWorker.ts";

const markerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<circle cx="48" cy="48" r="16" stroke="white" stroke-width="6"/>
<circle cx="48" cy="48" r="16" stroke="#0966ff" stroke-width="3"/>
<path d="M85 11L64 32M64 19V32H77" stroke="white" stroke-width="8"/>
<path d="M85 11L64 32M64 19V32H77" stroke="#0966ff" stroke-width="4"/></g></svg>`;

export function bindControl(id: string, interrupt: () => void) {
  const child = NodeChildProcess.fork(
    NodePath.join(__dirname, "assistant", "WindowInputWorker.cjs"),
    [],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      execArgv: [],
      silent: true,
    },
  );
  let overlay: BrowserWindow | undefined;
  let marking = false;
  let stopped = false;
  let finish: ((ok: boolean) => void) | undefined;
  const send = (request: InputRequest) => {
    if (!stopped && child.connected)
      child.send(request, (error) => {
        if (error) close();
      });
  };
  function clear() {
    marking = false;
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    overlay = undefined;
    send({ kind: "clear" });
  }
  function close() {
    if (stopped) return;
    stopped = true;
    clear();
    finish?.(false);
    child.kill();
  }
  const invoke = (request: InputRequest) =>
    new Promise<boolean>((resolve) => {
      if (stopped || finish) return resolve(false);
      const deadline = setTimeout(close, 4500);
      finish = (value) => {
        clearTimeout(deadline);
        finish = undefined;
        resolve(value);
      };
      send(request);
    });
  child.once("error", close);
  child.once("exit", close);
  child.on("message", (message: InputReply) => {
    if (stopped) return;
    if (message.kind === "interrupt") {
      clear();
      interrupt();
    } else if (message.kind === "marker" && marking) {
      const { x, y } = screen.screenToDipPoint({ x: message.x, y: message.y });
      if (!overlay) {
        overlay = new BrowserWindow({
          show: false,
          frame: false,
          transparent: true,
          focusable: false,
          alwaysOnTop: true,
          skipTaskbar: true,
          hasShadow: false,
          resizable: false,
          width: 96,
          height: 96,
          webPreferences: {
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            javascript: false,
          },
        });
        overlay.setIgnoreMouseEvents(true);
        overlay.setContentProtection(true);
        void overlay
          .loadURL("data:image/svg+xml;charset=utf-8," + encodeURIComponent(markerSvg))
          .catch(clear);
      }
      overlay.setPosition(x - 48, y - 48);
      overlay.showInactive();
    } else if (message.kind === "hidden") overlay?.hide();
    else if (message.kind === "ready" || message.kind === "complete" || message.kind === "failed")
      finish?.(message.kind !== "failed");
  });
  return {
    ready: invoke({ kind: "bind", id }),
    clear,
    close,
    mark(target: TargetStep) {
      marking = true;
      send({ kind: "mark", target });
    },
    run(target: TargetStep) {
      clear();
      return invoke({ kind: "run", target });
    },
  };
}
