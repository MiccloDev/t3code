import { expect, it } from "vite-plus/test";
import workerUrl from "./imageDecode.worker.ts?worker&url";
import photoUrl from "../../../test/fixtures/images/photo.heic?url";
import { runWorkerUnderDesktopPolicy } from "../../../test/desktopPolicyWorker";

it("decodes HEIC under the desktop content security policy", async () => {
  const bytes = await (await fetch(photoUrl)).arrayBuffer();
  const result = await runWorkerUnderDesktopPolicy<{ blob: Blob }>(
    workerUrl,
    { bytes, heif: true },
    [bytes],
  );
  if ("error" in result) throw new Error(result.error);
  expect(result.blob.type).toBe("image/png");
  const bitmap = await createImageBitmap(result.blob);
  expect([bitmap.width, bitmap.height]).toEqual([128, 128]);
  bitmap.close();
});
