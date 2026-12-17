export class DebugOperationError extends Error {
  constructor(tag) {
    super(tag);
    this.tag = tag;
  }
}

const inaccessible = () => new DebugOperationError("PreviewAutomationUnavailableError");

function decodePng(data) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  if (
    bytes.length < 24 ||
    bytes[0] !== 137 ||
    bytes[1] !== 80 ||
    bytes[2] !== 78 ||
    bytes[3] !== 71
  )
    throw inaccessible();
  const header = new DataView(bytes.buffer);
  return { bytes, width: header.getUint32(16), height: header.getUint32(20) };
}

async function boundedPng(data) {
  const limit = 320_000;
  const { bytes, width, height } = decodePng(data);
  if (!width || !height) throw inaccessible();
  if (data.length <= limit) return { mimeType: "image/png", data, width, height };
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    let scale = Math.min(0.75, 1600 / Math.max(width, height));
    for (let attempt = 0; attempt < 8; attempt += 1, scale *= 0.72) {
      const w = Math.max(1, Math.floor(width * scale));
      const h = Math.max(1, Math.floor(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      if ((blob.size * 4) / 3 > limit - 4) continue;
      const resized = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < resized.length; i += 8192) {
        binary += String.fromCharCode(...resized.subarray(i, i + 8192));
      }
      return { mimeType: "image/png", data: btoa(binary), width: w, height: h };
    }
    throw new DebugOperationError("PreviewAutomationResultTooLargeError");
  } finally {
    bitmap.close();
  }
}

function fileInputExpression(input) {
  if (Array.isArray(input.indexes)) {
    return `(${JSON.stringify(input.indexes)}).reduce((node, index) => node?.children[index], document.documentElement)`;
  }
  if (typeof input.selector === "string" && input.selector.length <= 2048) {
    return `document.querySelector(${JSON.stringify(input.selector)})`;
  }
  throw new DebugOperationError("PreviewAutomationInvalidSelectorError");
}

export async function runChromeDebug({ tabId, operation, origin, input, authorize }) {
  const target = { tabId };
  await authorize();
  await chrome.debugger.attach(target, "1.3");
  try {
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    async function frame() {
      const result = await send("Page.getFrameTree");
      const top = result?.frameTree?.frame;
      if (!top?.loaderId || top.securityOrigin !== origin) throw inaccessible();
      return top;
    }
    const initial = await frame();
    async function guard() {
      await authorize();
      const current = await frame();
      if (current.id !== initial.id || current.loaderId !== initial.loaderId) throw inaccessible();
    }
    if (operation === "snapshot") {
      await guard();
      const { cssVisualViewport: viewport } = await send("Page.getLayoutMetrics");
      if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0)
        throw inaccessible();
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: true,
        clip: {
          x: viewport.pageX,
          y: viewport.pageY,
          width: viewport.clientWidth,
          height: viewport.clientHeight,
          scale: Math.min(1, 1280 / viewport.clientWidth, 900 / viewport.clientHeight),
        },
      });
      await guard();
      const screenshot = await boundedPng(data);
      await authorize();
      return screenshot;
    }

    if (operation !== "evaluate" && operation !== "upload") throw inaccessible();
    const { executionContextId } = await send("Page.createIsolatedWorld", {
      frameId: initial.id,
      worldName: "T3 Code",
    });
    const originGuard = `if (location.origin !== ${JSON.stringify(origin)}) throw new Error("Page changed");`;
    if (operation === "evaluate") {
      if (typeof input.expression !== "string" || input.expression.length > 64_000)
        throw inaccessible();
      await guard();
      const evaluated = await send("Runtime.evaluate", {
        contextId: executionContextId,
        expression: `(() => { ${originGuard} return (0, eval)(${JSON.stringify(input.expression)}); })()`,
        returnByValue: true,
        awaitPromise: input.awaitPromise !== false,
      });
      if (evaluated.exceptionDetails)
        throw new DebugOperationError("PreviewAutomationExecutionError");
      await guard();
      const result = evaluated.result?.value ?? null;
      if (new TextEncoder().encode(JSON.stringify(result)).length > 64_000) {
        throw new DebugOperationError("PreviewAutomationResultTooLargeError");
      }
      return result;
    }

    const files = input.paths;
    if (
      !Array.isArray(files) ||
      files.length > 20 ||
      files.some(
        (path) =>
          typeof path !== "string" ||
          path.length > 2048 ||
          !/^[A-Za-z]:[\\/]/.test(path) ||
          /[\u0000-\u001f]/.test(path),
      )
    )
      throw inaccessible();
    await guard();
    const selected = await send("Runtime.evaluate", {
      contextId: executionContextId,
      expression: `(() => { ${originGuard}
        const node = (${fileInputExpression(input)});
        return node instanceof HTMLInputElement && node.type === "file" && !node.disabled && node.isConnected ? node : null;
      })()`,
    });
    if (selected.exceptionDetails || !selected.result?.objectId) {
      throw new DebugOperationError("PreviewAutomationTargetNotEditableError");
    }
    await guard();
    await send("DOM.setFileInputFiles", { objectId: selected.result.objectId, files });
    await guard();
    return {};
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}
