import type { ReactNode, Ref } from "react";

/** The floating controls at the bottom of a 3D Build view. */
export function Build3DControlBar({
  ref,
  children,
}: {
  readonly ref?: Ref<HTMLDivElement> | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute bottom-3 left-1/2 z-10 flex max-h-[45%] w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col gap-1 overflow-y-auto rounded-xl border border-border bg-card/95 p-1.5 shadow-xl"
    >
      {children}
    </div>
  );
}

/** Settings and readouts above the bar's main buttons. */
export function Build3DControlRow({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-1.5 pt-1 text-2xs">
      {children}
    </div>
  );
}
