import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { runChromeDebug } from "./extension/debugger.mjs";

NodeTest.test(
  "debugging stays on the expected tab and discards capture after navigation",
  async (t) => {
    const origin = "https://test.invalid";
    let loaderId = "first";
    let navigateOnCapture = false;
    const commands = [];
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1sAAAAASUVORK5CYII=";
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        debugger: {
          attach: async ({ tabId }) => NodeAssert.equal(tabId, 17),
          detach: async ({ tabId }) => commands.push(["detach", tabId]),
          sendCommand: async ({ tabId }, command, params) => {
            NodeAssert.equal(tabId, 17);
            commands.push([command, params]);
            if (command === "Page.getFrameTree") {
              return { frameTree: { frame: { id: "main", loaderId, securityOrigin: origin } } };
            }
            if (command === "Page.getLayoutMetrics")
              return {
                cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 2560, clientHeight: 1440 },
              };
            if (command === "Page.captureScreenshot") {
              NodeAssert.equal(params.clip.scale, 0.5);
              if (navigateOnCapture) loaderId = "second";
              return { data: png };
            }
            if (command === "Page.createIsolatedWorld") return { executionContextId: 51 };
            if (command === "Runtime.evaluate")
              return { result: { objectId: "input-node", value: 12 } };
            return {};
          },
        },
      },
    });
    t.after(() => {
      delete globalThis.chrome;
    });
    const run = (operation, input = {}) =>
      runChromeDebug({ tabId: 17, operation, origin, input, authorize: async () => {} });
    NodeAssert.deepEqual(await run("snapshot"), {
      mimeType: "image/png",
      data: png,
      width: 1,
      height: 1,
    });
    NodeAssert.equal(await run("evaluate", { expression: "6 * 2" }), 12);
    NodeAssert.match(
      commands.find(([method]) => method === "Runtime.evaluate")[1].expression,
      /location.origin/,
    );
    await run("upload", { paths: ["C:\\test.txt"], selector: "input" });
    NodeAssert.deepEqual(commands.find(([method]) => method === "DOM.setFileInputFiles")[1], {
      objectId: "input-node",
      files: ["C:\\test.txt"],
    });
    await NodeAssert.rejects(
      run("upload", { paths: ["\\\\network\\share\\test.txt"], selector: "input" }),
    );
    navigateOnCapture = true;
    await NodeAssert.rejects(run("snapshot"));
    NodeAssert.deepEqual(commands.at(-1), ["detach", 17]);
  },
);
