export function sampleWindow(video: HTMLVideoElement) {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.paused) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 60;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

export function changedFrame(previous: Uint8ClampedArray, current: Uint8ClampedArray) {
  let changed = 0;
  for (let i = 0; i < current.length; i += 4) {
    if (
      Math.abs(previous[i]! - current[i]!) +
        Math.abs(previous[i + 1]! - current[i + 1]!) +
        Math.abs(previous[i + 2]! - current[i + 2]!) >
        60 &&
      ++changed >= 8
    )
      return true;
  }
  return false;
}

export function visionFrame(video: HTMLVideoElement, guide: boolean) {
  const { videoWidth: width, videoHeight: height } = video;
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const encode = () => canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
  const preview = encode();
  if (!preview) return null;
  if (!guide) return { image: preview, preview, width, height };

  // Faint coordinates help local models ground their target. Keep them out of the user's review image.
  context.fillStyle = "rgba(130,40,40,0.51)";
  context.font = "10px Arial";
  context.textBaseline = "top";
  for (let col = 1; col < 10; col++) {
    for (let row = 1; row < 10; row++) {
      const x = (canvas.width * col) / 10;
      const y = (canvas.height * row) / 10;
      context.fillRect(x - 1, y - 1, 3, 3);
      context.fillText(`${col},${row}`, x + 2, y + 2);
    }
  }
  const image = encode();
  return image ? { image, preview, width, height } : null;
}
