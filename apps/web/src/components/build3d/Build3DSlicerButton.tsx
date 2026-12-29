import type { CompiledManifoldMesh } from "@t3tools/shared/build3dManifold";
import { SlicerId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ChevronDownIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Group, GroupSeparator } from "~/components/ui/group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { exportPlateTo3MF } from "./build3dExporters";
import type { ExportStatus } from "./Build3DExportStatus";
import type { PlateLayout } from "./build3dPrinters";
import { openInSlicer, useInstalledSlicers, type Slicer } from "./build3dSlicers";

const LastUsedSlicer = Schema.NullOr(SlicerId);

/** Opens a print plate in a slicer on this computer. Shows nothing where there is none. */
export function Build3DSlicerButton(props: {
  readonly plate: PlateLayout["plates"][number];
  readonly compiledMeshes: ReadonlyMap<string, CompiledManifoldMesh>;
  readonly bedMm: readonly [number, number, number];
  readonly onStatus: (status: ExportStatus) => void;
}) {
  const gt = useGT();
  const { plate, compiledMeshes, bedMm, onStatus } = props;
  const slicers = useInstalledSlicers();
  const [lastUsed, setLastUsed] = useLocalStorage("t3.build3d.slicer", null, LastUsedSlicer);
  const [isOpening, setIsOpening] = useState(false);
  const slicer = slicers.find(({ id }) => id === lastUsed) ?? slicers[0];
  if (!slicer) return null;

  const open = (chosen: Slicer) => {
    setLastUsed(chosen.id);
    setIsOpening(true);
    onStatus({ tone: "busy", text: gt`Exporting ${{ format: "3MF" }}...` });
    void exportPlateTo3MF(plate, compiledMeshes, bedMm)
      .then(async (file) => ((await openInSlicer(chosen, file)) ? file.filename : null))
      .catch(() => null)
      .then((filename) => {
        setIsOpening(false);
        onStatus(
          filename
            ? { tone: "done", text: gt`Sent ${{ filename }} to ${{ slicer: chosen.name }}` }
            : {
                tone: "problem",
                text: gt`${{ slicer: chosen.name }} did not start. Download the 3MF file and open it there.`,
              },
        );
      });
  };

  const button = (
    <Button size="compact" variant="outline" disabled={isOpening} onClick={() => open(slicer)}>
      <SquareArrowOutUpRightIcon />
      {gt`Open in ${{ editor: slicer.name }}`}
    </Button>
  );
  if (slicers.length === 1) return button;

  return (
    <Group>
      {button}
      <GroupSeparator />
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="compact"
              variant="outline"
              disabled={isOpening}
              aria-label={gt`Choose slicer`}
            />
          }
        >
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          {slicers.map((item) => (
            <MenuItem key={item.id} onClick={() => open(item)}>
              {item.name}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </Group>
  );
}
