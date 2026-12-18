import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  windowIntent,
  type WindowStep,
} from "@t3tools/contracts";
import type { ComposerImageAttachment } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { changedFrame, sampleWindow } from "./windowFrames";

export function captureWindow(video: HTMLVideoElement, goal: string) {
  const sample = sampleWindow(video);
  if (!sample) return null;
  const { videoWidth: width, videoHeight: height } = video;
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const previewUrl = canvas.toDataURL("image/jpeg", 0.9);
  const encoded = previewUrl.split(",")[1];
  if (!encoded) return null;
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  if (bytes.length > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) return null;
  const id = randomUUID();
  const token = id.replaceAll("-", "").slice(0, 12);
  const file = new File([bytes], `window-${token}.jpg`, { type: "image/jpeg" });
  const attachment: ComposerImageAttachment = {
    type: "image",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl,
    file,
  };
  return { attachment, token, sample, width, height, goal };
}

export type SharedFrame = NonNullable<ReturnType<typeof captureWindow>>;
export function matchesWindow(video: HTMLVideoElement, frame: SharedFrame) {
  const sample = sampleWindow(video);
  return (
    !!sample &&
    video.videoWidth === frame.width &&
    video.videoHeight === frame.height &&
    !changedFrame(frame.sample, sample)
  );
}

export function readWindowStep(
  reply: string,
  frame: Pick<SharedFrame, "token" | "goal">,
): WindowStep | null {
  const line = reply.trimEnd().split("\n").at(-1);
  if (!line?.startsWith(`[t3-${frame.token}]:`)) return null;
  const match = /^\[t3-[0-9a-f]{12}\]:\s*#([a-zA-Z]+)-(\d{1,4})-(\d{1,4})$/.exec(line);
  if (!match) return null;
  const [, requested, x, y] = match;
  const intent = windowIntent(frame.goal);
  if (intent === "observe") return null;
  const action =
    intent === "guide" && (requested === "click" || requested === "doubleClick")
      ? "point"
      : requested;
  if (intent === "guide" && action !== "point") return null;
  if (Number(x) > 1000 || Number(y) > 1000) return null;
  switch (action) {
    case "point":
    case "click":
    case "doubleClick":
    case "scrollUp":
    case "scrollDown":
    case "enter":
    case "tab":
    case "escape":
    case "type": {
      const text = action === "type" ? /["“]([^"”]+)["”]/u.exec(frame.goal)?.[1] : "";
      if (text === undefined || text.length > 160 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
      return { action, text, x: Number(x), y: Number(y), note: "" };
    }
    default:
      return null;
  }
}
