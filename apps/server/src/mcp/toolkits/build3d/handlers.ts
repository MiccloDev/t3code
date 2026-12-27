import {
  parseAndValidateBuild3DSpec,
  renderBuild3DPreviewHtml,
  validateBuild3DSpec,
} from "@t3tools/shared/build3d";
import {
  analyzeAssemblyClearances,
  computeAssemblyMassProperties,
} from "@t3tools/shared/build3dAnalysis";
import {
  compileDeclarativeSpecWithManifold,
  renderCompiledBuild3DPreviewHtml,
  validateCompiledBuild3D,
  type CompiledBuild3DResult,
} from "@t3tools/shared/build3dManifold";
import { executeCadScriptWithBrepSupport } from "@t3tools/shared/build3dOcct";
import * as Effect from "effect/Effect";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { Build3DPreviewToolkit } from "./tools.ts";

function looksLikeCadScript(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^```t3-cad\b/i.test(trimmed)) return true;
  const unfenced = trimmed.replace(/^```[\w-]*\s*\n/, "").trim();
  return !unfenced.startsWith("{") && /\bcad\./.test(unfenced);
}

const handlers = {
  build3d_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const appearance = input.appearance ?? "light";

      const rawCad =
        input.cadScript ??
        (input.specJson && looksLikeCadScript(input.specJson) ? input.specJson : undefined);
      const rawJson = rawCad ? undefined : input.specJson;

      if (!rawCad && !rawJson) {
        return {
          ok: false,
          parseError: "Provide either `cadScript` (t3-cad) or `specJson` (t3-3d).",
          summary: null,
          diagnostics: [
            {
              severity: "error" as const,
              code: "parse-error",
              partIds: [],
              message: "Provide either `cadScript` (t3-cad) or `specJson` (t3-3d).",
            },
          ],
        };
      }

      let compiled: CompiledBuild3DResult | null = null;
      const fallbackReport = rawJson ? parseAndValidateBuild3DSpec(rawJson) : null;

      if (rawCad) {
        compiled = yield* Effect.tryPromise({
          try: () => executeCadScriptWithBrepSupport(rawCad),
          catch: (err) => (err instanceof Error ? err.message : "Failed to execute t3-cad script."),
        }).pipe(
          Effect.orElseSucceed((errorMsg) => ({
            ok: false,
            error: errorMsg,
            spec: null,
            parts: [],
          })),
        );
        if (!compiled.ok || !compiled.spec) {
          const errorMsg = compiled.error ?? "Failed to execute t3-cad script.";
          return {
            ok: false,
            parseError: errorMsg,
            summary: null,
            diagnostics: [
              {
                severity: "error" as const,
                code: "parse-error",
                partIds: [],
                message: errorMsg,
              },
            ],
            previewNote: "Fix t3-cad script errors before rendering the multi-angle preview.",
          };
        }
      } else if (fallbackReport && !fallbackReport.spec) {
        return {
          ok: false,
          parseError: fallbackReport.parseError,
          summary: null,
          diagnostics: [...fallbackReport.diagnostics],
          previewNote: "Fix JSON syntax errors before rendering the multi-angle preview.",
        };
      } else if (fallbackReport?.spec) {
        const parsedSpec = fallbackReport.spec;
        compiled = yield* Effect.tryPromise({
          try: () => compileDeclarativeSpecWithManifold(parsedSpec),
          catch: (err) => (err instanceof Error ? err.message : "Manifold compile error"),
        }).pipe(Effect.orElseSucceed(() => null));
      }

      let html: string;
      let ok: boolean;
      let summary: {
        partCount: number;
        printableCount: number;
        hardwareCount: number;
        widthMm: number;
        heightMm: number;
        depthMm: number;
        minY: number;
        fitsStandardBed: boolean;
        estimatedPlaGrams?: number;
        totalMassGrams?: number;
        stable?: boolean;
        stabilityMarginMm?: number;
        minClearanceMm?: number | null;
        fusedCount?: number;
        usedBrep?: boolean;
        totalTriangles?: number;
      } | null;
      let diagnostics: Array<{
        severity: "error" | "warning" | "info";
        code: string;
        partIds: string[];
        message: string;
      }>;

      if (compiled && compiled.ok && compiled.spec) {
        const activeCompiled = compiled;
        const activeSpec = compiled.spec;
        const validation = yield* Effect.tryPromise({
          try: () => validateCompiledBuild3D(activeCompiled),
          catch: (err) => (err instanceof Error ? err.message : "Manifold validation error"),
        }).pipe(Effect.orElseSucceed(() => null));

        if (validation && validation.report.summary) {
          const meshesById = new Map(activeCompiled.parts.map((p) => [p.part.id, p.mesh]));
          const mass = computeAssemblyMassProperties(activeSpec, meshesById);
          const clearances = analyzeAssemblyClearances(activeSpec, meshesById, validation.overlaps);
          ok = validation.report.ok;
          summary = {
            ...validation.report.summary,
            estimatedPlaGrams: validation.estimatedPlaGrams,
            totalMassGrams: mass.totalMassGrams,
            stable: mass.stable,
            stabilityMarginMm: mass.stabilityMarginMm,
            minClearanceMm: clearances.minGapMm,
            fusedCount: clearances.fusedCount,
            ...(activeCompiled.usedBrep ? { usedBrep: true } : {}),
            totalTriangles: validation.totalTriangles,
          };
          diagnostics = validation.report.diagnostics.map((d) => ({
            severity: d.severity,
            code: d.code,
            partIds: [...d.partIds],
            message: d.message,
          }));
          if (!mass.stable) {
            diagnostics.push({
              severity: "warning",
              code: "tip-over-risk",
              partIds: [],
              message: `Center of gravity (${mass.centerOfMass.join(", ")} mm) has low ground stability margin (${mass.stabilityMarginMm} mm); widen the base or lower heavy components.`,
            });
          }
          for (const pair of clearances.pairs
            .filter((p) => p.classification === "fused")
            .slice(0, 4)) {
            diagnostics.push({
              severity: "info",
              code: "tight-clearance",
              partIds: [...pair.partIds],
              message: `"${pair.partNames[0]}" and "${pair.partNames[1]}" have only ${pair.minGapMm}mm gap (<0.14mm may fuse on FDM if meant to move).`,
            });
          }
          const extraMeta = `Mass ${mass.totalMassGrams}g (${mass.stable ? "Stable" : "Tip risk"})${clearances.minGapMm !== null ? ` · Min gap ${clearances.minGapMm}mm` : ""}`;
          html = renderCompiledBuild3DPreviewHtml(
            activeCompiled,
            validation,
            appearance,
            extraMeta,
          );
        } else {
          const rep = fallbackReport ?? validateBuild3DSpec(activeSpec);
          ok = rep.ok;
          summary = rep.summary;
          diagnostics = rep.diagnostics.map((d) => ({
            severity: d.severity,
            code: d.code,
            partIds: [...d.partIds],
            message: d.message,
          }));
          html = renderBuild3DPreviewHtml(activeSpec, rep, appearance);
        }
      } else {
        const rep = fallbackReport!;
        ok = rep.ok;
        summary = rep.summary;
        diagnostics = rep.diagnostics.map((d) => ({
          severity: d.severity,
          code: d.code,
          partIds: [...d.partIds],
          message: d.message,
        }));
        html = renderBuild3DPreviewHtml(rep.spec!, rep, appearance);
      }

      const rendered = yield* htmlRender
        .preview({
          html,
          threadId: scope.thread?.threadId,
          width: 880,
          appearance,
        })
        .pipe(
          Effect.map((preview) => ({
            screenshot: {
              mimeType: "image/png" as const,
              data: preview.png,
              width: preview.width,
              height: preview.capturedHeight,
            },
            previewNote: undefined as string | undefined,
          })),
          Effect.orElseSucceed(() => ({
            screenshot: undefined,
            previewNote:
              "Validation completed, but headless screenshot rendering was unavailable in this environment.",
          })),
        );

      return {
        ok,
        parseError: null,
        summary,
        diagnostics,
        ...(rendered.previewNote ? { previewNote: rendered.previewNote } : {}),
        ...(rendered.screenshot ? { screenshot: rendered.screenshot } : {}),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof Build3DPreviewToolkit.tools>;

export const layer = McpToolAccess.toLayer(Build3DPreviewToolkit, handlers);
