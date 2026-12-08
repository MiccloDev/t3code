import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

const event = () => {
  const listeners = [];
  return {
    addListener: (listener) => listeners.push(listener),
    emit: (...args) => {
      for (const listener of listeners) listener(...args);
    },
  };
};

NodeTest.test(
  "pausing drains native requests, revokes refs, and navigation drops the share",
  async (t) => {
    const fromPopup = event();
    const fromDesktop = event();
    const updated = event();
    const disconnected = event();
    const requests = [];
    const reply = new Map();
    let nextScript;
    let detached = false;
    const port = {
      onMessage: fromDesktop,
      onDisconnect: disconnected,
      disconnect: () => {
        detached = true;
      },
      postMessage: (message) => reply.get(message.requestId)?.(message),
    };
    const popupUrl = "chrome-extension://fixture/popup.html";
    const chrome = {
      runtime: {
        onMessage: fromPopup,
        getURL: () => popupUrl,
        connectNative: () => port,
        sendMessage: async () => {},
      },
      scripting: {
        executeScript: async (details) => {
          requests.push(details);
          return nextScript ?? [{ documentId: "doc-1", result: { url: "https://fixture.test/" } }];
        },
      },
      action: { setBadgeText: async () => {} },
      alarms: { create: async () => {}, clear: async () => {}, onAlarm: event() },
      tabs: { onUpdated: updated, onRemoved: event() },
    };
    Object.defineProperty(globalThis, "chrome", { value: chrome, configurable: true });
    t.after(() => {
      delete globalThis.chrome;
    });
    await import("./extension/worker.mjs");
    const send = (type, input = {}) =>
      new Promise((resolve) => fromPopup.emit({ type, ...input }, { url: popupUrl }, resolve));
    const request = (requestId, operation) => {
      const pair = Promise.withResolvers();
      reply.set(requestId, pair.resolve);
      fromDesktop.emit({
        type: "request",
        request: {
          requestId,
          operation,
          tabId: "shared-chrome-tab",
          input: { pixelsRequired: false },
        },
      });
      return pair.promise;
    };

    await send("share", { tabId: 7, threadLink: "t3-thread://v2/env/thread" });
    fromDesktop.emit({ type: "ready", tabId: "shared-chrome-tab" });
    const script = Promise.withResolvers();
    nextScript = script.promise;
    const first = request("first", "click");
    const pause = send("pause");
    script.resolve([{ documentId: "doc-1", result: {} }]);
    NodeAssert.equal((await first).error.detail, "humanControl");
    NodeAssert.equal((await pause).state, "paused");
    NodeAssert.equal((await request("paused", "snapshot")).error.detail, "humanControl");
    NodeAssert.equal(requests.length, 2);
    const originalGeneration = requests[1].args[2];

    await send("resume");
    nextScript = undefined;
    NodeAssert.equal((await request("after-resume", "snapshot")).ok, true);
    NodeAssert.notEqual(requests[2].args[2], originalGeneration);
    NodeAssert.deepEqual(requests[2].target, { tabId: 7, documentIds: ["doc-1"] });
    updated.emit(7, { status: "loading" });
    NodeAssert.equal(detached, true);
    NodeAssert.equal((await send("status")).state, "idle");
  },
);
