import { cn } from "~/lib/utils";

export interface ExportStatus {
  readonly tone: "busy" | "done" | "problem";
  readonly text: string;
}

const TONE_CLASSES: Readonly<Record<ExportStatus["tone"], string>> = {
  busy: "text-muted-foreground",
  done: "text-success",
  problem: "text-warning",
};

/** How a file that a person asked for is coming along. */
export function Build3DExportStatus({ tone, text }: ExportStatus) {
  return (
    <p role="status" className={cn("max-w-md text-center", TONE_CLASSES[tone])}>
      {text}
    </p>
  );
}
