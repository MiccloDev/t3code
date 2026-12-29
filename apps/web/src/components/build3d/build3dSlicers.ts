import { useAtomValue } from "@effect/atom-react";
import { SLICERS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { ExportedFile } from "./build3dExporters";

export type Slicer = (typeof SLICERS)[number];

// Looked up once per page, by the desktop app: a browser cannot see or start other programs.
const installedSlicersAtom = Atom.make((get): ReadonlyArray<Slicer> => {
  window.desktopBridge?.slicers?.find().then(
    (ids) => get.setSelf(SLICERS.filter(({ id }) => ids.includes(id))),
    () => undefined,
  );
  return [];
}).pipe(Atom.keepAlive, Atom.withLabel("installed-slicers"));

export function useInstalledSlicers(): ReadonlyArray<Slicer> {
  return useAtomValue(installedSlicersAtom);
}

/** Resolves to false when the slicer does not start. */
export async function openInSlicer(slicer: Slicer, file: ExportedFile): Promise<boolean> {
  const model = new Uint8Array(await file.blob.arrayBuffer());
  const name = file.filename.replace(/\.3mf$/, "");
  const started = window.desktopBridge?.slicers?.open({ slicer: slicer.id, name, model });
  return started?.catch(() => false) ?? false;
}
