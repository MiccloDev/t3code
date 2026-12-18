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
