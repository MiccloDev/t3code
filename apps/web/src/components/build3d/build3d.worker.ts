import sandboxWasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import type { Build3DSpec } from "@t3tools/shared/build3d";
import {
  checkBuild3DModel,
  compileBuild3DModel,
  loadBuild3DEngines,
  type Build3DChecks,
  type Build3DSource,
  type CompiledBuild3DModel,
} from "@t3tools/shared/build3dAssembly";
import { exportBuild3DToDxf } from "@t3tools/shared/build3dDxf";
import { exportBuild3DToStep } from "@t3tools/shared/build3dStep";
import manifoldWasmUrl from "manifold-3d/manifold.wasm?url";
import occtWasmUrl from "replicad-opencascadejs/wasm?url";

export type Build3DWorkerTask =
  | { readonly kind: "compile"; readonly source: Build3DSource }
  | { readonly kind: "check"; readonly model: CompiledBuild3DModel }
  | {
      readonly kind: "export";
      readonly format: "step" | "dxf";
      readonly source: Build3DSource;
      readonly spec: Build3DSpec;
      readonly savedAt: string;
    };

export interface Build3DWorkerResults {
  readonly compile: CompiledBuild3DModel;
  readonly check: Build3DChecks;
  readonly export: { readonly text: string; readonly leftOut: ReadonlyArray<string> };
}

export type Build3DWorkerResponse =
  | { readonly value: Build3DWorkerResults[Build3DWorkerTask["kind"]] }
  | { readonly error: string };

const absolute = (url: string) => new URL(url, import.meta.url).href;
let sandbox: Promise<WebAssembly.Module> | null = null;
const engines = {
  manifold: absolute(manifoldWasmUrl),
  occt: absolute(occtWasmUrl),
  sandbox: () => {
    sandbox ??= WebAssembly.compileStreaming(fetch(absolute(sandboxWasmUrl))).catch(
      (error: unknown) => {
        sandbox = null;
        throw error;
      },
    );
    return sandbox;
  },
};
// A build that needs an engine which failed to load tries again, and reports it.
loadBuild3DEngines(engines).catch(() => undefined);

async function run(
  task: Build3DWorkerTask,
): Promise<Build3DWorkerResults[Build3DWorkerTask["kind"]]> {
  switch (task.kind) {
    case "compile":
      return compileBuild3DModel(task.source, engines);
    case "check":
      return checkBuild3DModel(task.model, engines);
    case "export":
      return task.format === "dxf"
        ? exportBuild3DToDxf(task, engines)
        : exportBuild3DToStep(task, engines);
  }
}

self.addEventListener("message", (event: MessageEvent<Build3DWorkerTask>) => {
  void run(event.data)
    // Meshes are copied, not transferred: the next build takes unchanged ones from this one.
    .then((value) => self.postMessage({ value } satisfies Build3DWorkerResponse, { transfer: [] }))
    .catch((cause: unknown) => {
      const error = cause instanceof Error ? cause.message : String(cause);
      self.postMessage({ error } satisfies Build3DWorkerResponse, { transfer: [] });
    });
});
