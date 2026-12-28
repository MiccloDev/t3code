// @effect-diagnostics nodeBuiltinImport:off -- This helper process runs without an Effect runtime.
import * as NodeStreamConsumers from "node:stream/consumers";

import {
  parseAndValidateBuild3DSpec,
  renderBuild3DPreviewHtml,
  validateBuild3DSpec,
  type Build3DSpec,
} from "@t3tools/shared/build3d";
import {
  compileBuild3DAssembly,
  type CompiledBuild3DAssembly,
} from "@t3tools/shared/build3dAssembly";
import { renderCompiledBuild3DPreviewHtml } from "@t3tools/shared/build3dPicture";

import type { Build3DPreviewRequest, Build3DWorkerReply } from "./Build3DPreview.ts";

type Diagnostic = Build3DWorkerReply["diagnostics"][number];

/** Reports a build from its declared boxes and cylinders, for when its solids cannot be built. */
function previewDeclaredSpec(
  spec: Build3DSpec,
  appearance: Build3DPreviewRequest["appearance"],
): Build3DWorkerReply {
  const report = validateBuild3DSpec(spec);
  return {
    ok: report.ok,
    parseError: null,
    summary: report.summary,
    diagnostics: report.diagnostics,
    html: renderBuild3DPreviewHtml(spec, report, appearance),
  };
}

function previewCompiledBuild(
  build: CompiledBuild3DAssembly,
  appearance: Build3DPreviewRequest["appearance"],
): Build3DWorkerReply | null {
  const { validation, massProperties: mass, clearanceReport: clearances } = build;
  if (!validation?.report.summary || !mass || !clearances) return null;
  const diagnostics: Diagnostic[] = [
    ...validation.report.diagnostics,
    ...(build.ignored ?? []).map(
      (message) => ({ severity: "warning", code: "ignored", partIds: [], message }) as const,
    ),
  ];
  if (!mass.stable) {
    diagnostics.push({
      severity: "warning",
      code: "tip-over-risk",
      partIds: [],
      message: `Center of gravity (${mass.centerOfMass.join(", ")} mm) has low ground stability margin (${mass.stabilityMarginMm} mm); widen the base or lower heavy components.`,
    });
  }
  for (const pair of clearances.pairs.filter((p) => p.classification === "fused").slice(0, 4)) {
    diagnostics.push({
      severity: "info",
      code: "tight-clearance",
      partIds: pair.partIds,
      message: `"${pair.partNames[0]}" and "${pair.partNames[1]}" have only ${pair.minGapMm}mm gap (<0.14mm may fuse on FDM if meant to move).`,
    });
  }
  const minGap = clearances.minGapMm === null ? "" : ` · Min gap ${clearances.minGapMm}mm`;
  return {
    ok: validation.report.ok,
    parseError: null,
    summary: {
      ...validation.report.summary,
      estimatedPlaGrams: validation.estimatedPlaGrams,
      totalMassGrams: mass.totalMassGrams,
      stable: mass.stable,
      stabilityMarginMm: mass.stabilityMarginMm,
      minClearanceMm: clearances.minGapMm,
      fusedCount: clearances.fusedCount,
      ...(build.usedBrep ? { usedBrep: true } : {}),
      totalTriangles: validation.totalTriangles,
    },
    diagnostics,
    html: renderCompiledBuild3DPreviewHtml(
      build,
      validation,
      appearance,
      `Mass ${mass.totalMassGrams}g (${mass.stable ? "Stable" : "Tip risk"})${minGap}`,
    ),
  };
}

async function previewBuild({
  language,
  text,
  appearance,
}: Build3DPreviewRequest): Promise<Build3DWorkerReply> {
  if (language === "t3-3d") {
    const { spec, parseError, diagnostics, ignored } = parseAndValidateBuild3DSpec(text);
    if (!spec) return { ok: false, parseError, summary: null, diagnostics };
    const build = { ...(await compileBuild3DAssembly({ kind: "json", spec })), ignored };
    return previewCompiledBuild(build, appearance) ?? previewDeclaredSpec(spec, appearance);
  }
  const build = await compileBuild3DAssembly({ kind: "cad", cadScript: text });
  if (!build.ok || !build.spec) {
    const message = build.error ?? "Failed to execute t3-cad script.";
    return {
      ok: false,
      parseError: message,
      summary: null,
      diagnostics: [{ severity: "error", code: "parse-error", partIds: [], message }],
    };
  }
  return previewCompiledBuild(build, appearance) ?? previewDeclaredSpec(build.spec, appearance);
}

/** Reads a request from stdin and writes the reply to stdout, both JSON. */
export async function runBuild3DPreviewWorker(): Promise<void> {
  const request = (await NodeStreamConsumers.json(process.stdin)) as Build3DPreviewRequest;
  process.stdout.write(JSON.stringify(await previewBuild(request)));
}
