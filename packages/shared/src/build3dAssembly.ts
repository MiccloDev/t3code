import type { Build3DSpec } from "./build3d.ts";
import {
  analyzeAssemblyClearances,
  computeAssemblyMassProperties,
  type AssemblyClearanceReport,
  type AssemblyMassProperties,
} from "./build3dAnalysis.ts";
import {
  compileDeclarativeSpecWithManifold,
  initManifoldKernel,
  validateCompiledBuild3D,
  type CompiledBuild3DResult,
  type CompiledBuild3DValidation,
  type CompiledManifoldMesh,
} from "./build3dManifold.ts";
import { executeCadScriptWithBrepSupport, type Build3DEngineFiles } from "./build3dOcct.ts";

export type Build3DSource =
  | {
      readonly kind: "cad";
      readonly cadScript: string;
      readonly paramOverrides?: Readonly<Record<string, number>> | undefined;
    }
  | { readonly kind: "json"; readonly spec: Build3DSpec };

export interface CompiledBuild3DModel extends CompiledBuild3DResult {
  readonly meshesByPartId: ReadonlyMap<string, CompiledManifoldMesh>;
  readonly massProperties: AssemblyMassProperties | null;
}

/** How well the parts of a model fit together; null when there is no model to check. */
export interface Build3DChecks {
  readonly validation: CompiledBuild3DValidation | null;
  readonly clearanceReport: AssemblyClearanceReport | null;
}

export type CompiledBuild3DAssembly = CompiledBuild3DModel & Build3DChecks;

/** Loads what most builds need. OpenCASCADE is 23 MB, so it waits for a build that asks for it. */
export async function loadBuild3DEngines(
  engines: Pick<Build3DEngineFiles, "manifold" | "sandbox">,
): Promise<void> {
  await Promise.all([initManifoldKernel({ wasmUrl: engines.manifold }), engines.sandbox()]);
}

/** Compiles a build. Runs agent-written scripts, so call it in a killable worker. */
export async function compileBuild3DModel(
  source: Build3DSource,
  engines?: Build3DEngineFiles,
): Promise<CompiledBuild3DModel> {
  const compiled =
    source.kind === "cad"
      ? await executeCadScriptWithBrepSupport(source.cadScript, {
          engines,
          paramOverrides: source.paramOverrides,
        })
      : await compileDeclarativeSpecWithManifold(source.spec, { wasmUrl: engines?.manifold });
  const meshesByPartId = new Map(compiled.parts.map(({ part, mesh }) => [part.id, mesh]));
  return {
    ...compiled,
    meshesByPartId,
    massProperties:
      compiled.ok && compiled.spec
        ? computeAssemblyMassProperties(compiled.spec, meshesByPartId)
        : null,
  };
}

/** Takes much longer than compiling a change to one part, so the workspace shows the model first. */
export async function checkBuild3DModel(
  model: CompiledBuild3DModel,
  engines?: Build3DEngineFiles,
): Promise<Build3DChecks> {
  const { spec, meshesByPartId } = model;
  if (!model.ok || !spec) return { validation: null, clearanceReport: null };
  const validation = await validateCompiledBuild3D(model, { wasmUrl: engines?.manifold });
  return {
    validation,
    clearanceReport: analyzeAssemblyClearances(spec, meshesByPartId, validation.overlaps),
  };
}

export async function compileBuild3DAssembly(
  source: Build3DSource,
  engines?: Build3DEngineFiles,
): Promise<CompiledBuild3DAssembly> {
  const model = await compileBuild3DModel(source, engines);
  return { ...model, ...(await checkBuild3DModel(model, engines)) };
}
