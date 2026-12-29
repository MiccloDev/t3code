import type { AssemblyMassProperties } from "@t3tools/shared/build3dAnalysis";
import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import type { ExportStatus } from "./Build3DExportStatus";
import { downloadBlob, exportSinglePartToSTL } from "./build3dExporters";
import type { SpecMetrics } from "./build3dMetrics";
import type { Build3DSpec } from "./build3dSchema";
import { FABRICATION_LABELS } from "./build3dTrays";

/** The parts, build steps, hardware and notes, beside the model or over it in a narrow view. */
export function Build3DPartsList(props: {
  readonly spec: Build3DSpec;
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh> | null;
  readonly massProperties: AssemblyMassProperties | null;
  readonly metrics: SpecMetrics;
  readonly size: string;
  readonly partCount: string;
  readonly selectedPartId: string | null;
  readonly onSelectPart: (partId: string | null) => void;
  readonly onPreviewStep: (index: number) => void;
  readonly onShowInEditor: (partIds: ReadonlyArray<string>) => void;
  readonly onStatus: (status: ExportStatus) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { metrics, massProperties, spec, compiledMeshes } = props;
  const steps = spec.build?.steps ?? [];
  const hardware = spec.build?.hardware ?? [];

  const savePart = (partId: string, meshes: ReadonlyMap<string, CompiledManifoldMesh>) => {
    const part = spec.parts.find(({ id }) => id === partId);
    if (!part) return;
    const { blob, filename } = exportSinglePartToSTL(spec, part, meshes);
    downloadBlob(blob, filename);
    props.onStatus({ tone: "done", text: gt`Saved ${{ filename }}` });
  };

  return (
    <aside
      aria-label={gt`Parts list`}
      className="absolute inset-y-0 right-0 z-20 flex w-80 max-w-full flex-col gap-4 overflow-y-auto border-l border-border bg-card p-3 text-xs shadow-xl @3xl:static @3xl:shadow-none"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{gt`Parts list`}</h2>
        <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Close`} onClick={props.onClose}>
          <XIcon />
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
        {[
          [gt`Assembly Size`, props.size],
          [gt`Parts`, props.partCount],
          [gt`Est. Filament`, gt`~${{ grams: metrics.estimatedFilamentGrams }} g PLA`],
          massProperties
            ? [
                gt`Est. Total Mass`,
                gt`${{ grams: massProperties.totalMassGrams }} g · ${massProperties.stable ? gt`Stable` : gt`Tip risk`}`,
              ]
            : [
                gt`Est. Print Time`,
                `${Math.floor(metrics.estimatedPrintMinutes / 60)}h ${metrics.estimatedPrintMinutes % 60}m`,
              ],
        ].map(([term, value]) => (
          <div key={term}>
            <dt className="text-2xs text-muted-foreground">{term}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      <ul className="divide-y divide-border">
        {metrics.parts.map((item) => (
          <li key={item.id} className="flex items-center gap-2 py-1.5">
            <span
              className="size-2.5 shrink-0 rounded-full border border-border"
              style={{ backgroundColor: item.color }}
            />
            <button
              type="button"
              aria-pressed={props.selectedPartId === item.id}
              onClick={() => props.onSelectPart(props.selectedPartId === item.id ? null : item.id)}
              className="min-w-0 flex-1 text-left hover:underline aria-pressed:text-primary"
            >
              <span className="block truncate">{item.name}</span>
              <span className="block truncate text-2xs text-muted-foreground tabular-nums">
                {gt`${{ kind: m(FABRICATION_LABELS[item.fabrication]) }} · ${{ size: item.size.map(Math.round).join("×") }} mm · ${{ volume: item.volumeCm3.toFixed(1) }} cm³`}
              </span>
            </button>
            {compiledMeshes?.has(item.id) ? (
              <Button size="xs" variant="ghost" onClick={() => savePart(item.id, compiledMeshes)}>
                {gt`STL`}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>

      {steps.length > 0 ? (
        <section>
          <h3 className="font-semibold">{gt`Build Steps`}</h3>
          <ol className="mt-1 space-y-3">
            {steps.map((step, index) => (
              <li key={step.title}>
                <div className="font-medium">{`${index + 1}. ${step.title}`}</div>
                {step.detail ? <p className="mt-0.5 text-muted-foreground">{step.detail}</p> : null}
                {step.partIds && step.partIds.length > 0 ? (
                  <div className="-ml-1.5 flex gap-1">
                    <Button size="xs" variant="ghost" onClick={() => props.onPreviewStep(index)}>
                      {gt`Preview Step`}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => props.onShowInEditor(step.partIds ?? [])}
                    >
                      {gt`Highlight in Editor`}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {hardware.length > 0 ? (
        <section>
          <h3 className="font-semibold">{gt`Hardware & BOM`}</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
            {hardware.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {spec.build?.notes ? (
        <section>
          <h3 className="font-semibold">{gt`Print Notes`}</h3>
          <p className="mt-1 whitespace-pre-line text-muted-foreground">{spec.build.notes}</p>
        </section>
      ) : null}
    </aside>
  );
}
