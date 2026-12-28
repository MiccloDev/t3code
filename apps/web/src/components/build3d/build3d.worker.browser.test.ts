import { expect, it } from "vite-plus/test";
import type { Build3DWorkerResponse, Build3DWorkerTask } from "./build3d.worker";
import workerUrl from "./build3d.worker.ts?worker&url";
import { runWorkerUnderDesktopPolicy } from "../../../test/desktopPolicyWorker";

it("runs CAD scripts and OpenCASCADE under the desktop content security policy", async () => {
  const task: Build3DWorkerTask = {
    kind: "compile",
    source: {
      kind: "cad",
      cadScript: `
        const block = cad.brep.box([40, 20, 30]).cut(cad.brep.cylinder(5, 40, { axis: "z" })).fillet(2);
        return { parts: [{ id: "block", solid: block }, { id: "pin", solid: cad.cylinder(4, 40) }] };
      `,
    },
  };
  const response = await runWorkerUnderDesktopPolicy<Build3DWorkerResponse>(workerUrl, task);
  expect(response).toMatchObject({ value: { ok: true, usedBrep: true, error: null } });
});
