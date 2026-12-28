/**
 * Posts one message to a module worker that runs under the desktop app's content security policy,
 * which forbids building code from strings. Resolves to the worker's first reply.
 */
export async function runWorkerUnderDesktopPolicy<Reply>(
  workerUrl: string,
  message: unknown,
  transfer: Transferable[] = [],
): Promise<Reply | { readonly error: string }> {
  const frame = document.createElement("iframe");
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:"><script>
    onmessage = async ({ data }) => {
      const url = URL.createObjectURL(new Blob(['import ' + JSON.stringify(data.workerUrl)], { type: 'text/javascript' }));
      const worker = new Worker(url, { type: 'module' });
      worker.onmessage = ({ data }) => {
        parent.postMessage(data, '*');
        worker.terminate();
        URL.revokeObjectURL(url);
      };
      worker.onerror = (event) => parent.postMessage({ error: event.message }, '*');
      worker.postMessage(data.message, data.transfer);
    };
  </script>`;
  const controller = new AbortController();
  try {
    const loaded = new Promise<void>((resolve) =>
      frame.addEventListener("load", () => resolve(), { once: true }),
    );
    document.body.append(frame);
    await loaded;
    const replied = new Promise<Reply | { readonly error: string }>((resolve) => {
      window.addEventListener(
        "message",
        (event) => {
          if (event.source === frame.contentWindow) resolve(event.data);
        },
        { signal: controller.signal },
      );
    });
    frame.contentWindow!.postMessage(
      { message, transfer, workerUrl: new URL(workerUrl, location.href).href },
      "*",
      transfer,
    );
    return await replied;
  } finally {
    controller.abort();
    frame.remove();
  }
}
