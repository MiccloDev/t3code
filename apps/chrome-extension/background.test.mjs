import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { startBackgroundChrome } from "./extension/background.mjs";

const event = () => {
  const callbacks = new Set();
  return {
    addListener: (callback) => callbacks.add(callback),
    removeListener: (callback) => callbacks.delete(callback),
    emit: (...args) => callbacks.forEach((callback) => callback(...args)),
  };
};

NodeTest.test(
  "opens any site but requires Chrome permission to access pages in that thread's tabs",
  async (t) => {
    const native = event();
    const settingsChanged = event();
    const tabChanged = event();
    const tabRemoved = event();
    const connected = Promise.withResolvers();
    const tabs = new Map();
    const replies = new Map();
    const created = [];
    const scripts = [];
    let disconnected = false;
    let chromeGrant = true;
    let settings = { enabled: true, allowAll: false, origins: ["https://allowed.test"] };
    const chrome = {
      runtime: {
        onStartup: event(),
        connectNative: () => ({
          onMessage: native,
          onDisconnect: event(),
          disconnect: () => {
            disconnected = true;
          },
          postMessage: (message) => {
            if (message.type === "background") connected.resolve();
            else replies.get(message.requestId)(message);
          },
        }),
      },
      alarms: { onAlarm: event(), clear: async () => {} },
      storage: {
        local: { get: async () => ({ backgroundChrome: settings }) },
        onChanged: settingsChanged,
      },
      permissions: { contains: async () => chromeGrant },
      tabs: {
        onUpdated: tabChanged,
        onRemoved: tabRemoved,
        get: async (id) => tabs.get(id),
        create: async (input) => {
          created.push(input);
          const tab = { id: created.length, ...input, status: "complete" };
          tabs.set(tab.id, tab);
          return tab;
        },
        group: async ({ tabIds, groupId = 1 }) => {
          for (const id of tabIds) tabs.get(id).groupId = groupId;
          return groupId;
        },
        update: async (id, input) => Object.assign(tabs.get(id), input),
      },
      tabGroups: { update: async () => {} },
      scripting: {
        executeScript: async (input) => {
          scripts.push(input);
          return [{ documentId: "test-document", result: {} }];
        },
      },
    };
    Object.defineProperty(globalThis, "chrome", { value: chrome, configurable: true });
    t.after(() => {
      delete globalThis.chrome;
    });
    startBackgroundChrome("fixture");
    await connected.promise;
    native.emit({ type: "ready" });
    let requestNumber = 0;
    function call(threadId, operation, input, tabId) {
      const requestId = String(requestNumber++);
      const pair = Promise.withResolvers();
      replies.set(requestId, pair.resolve);
      native.emit({ type: "request", request: { requestId, operation, threadId, input, tabId } });
      return pair.promise;
    }

    const opened = await call("thread", "open", { url: "https://denied.test" });
    NodeAssert.equal(opened.ok, true);
    const result = opened.result;
    NodeAssert.equal(tabs.get(1).url, "https://denied.test/");
    NodeAssert.equal((await call("thread", "status", {}, result.tabId)).result.url, null);
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "ChromeSiteApprovalRequired",
    );
    NodeAssert.equal(
      (await call("thread", "navigate", { url: "https://denied.test/other" }, result.tabId)).ok,
      true,
    );
    NodeAssert.deepEqual(created, [{ active: false, url: "about:blank" }]);
    NodeAssert.equal(tabs.get(1).groupId, 1);
    NodeAssert.equal(result.visible, false);
    NodeAssert.equal(
      (await call("other", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "PreviewAutomationTabNotFoundError",
    );
    NodeAssert.equal(scripts.length, 0);

    tabs.get(1).url = "https://denied.test/redirect";
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "ChromeSiteApprovalRequired",
    );
    NodeAssert.equal(scripts.length, 0);
    tabs.get(1).url = "https://allowed.test/profile";
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).ok,
      true,
    );
    NodeAssert.equal(
      (await call("thread", "click", { locator: "aria-ref=fixture" }, result.tabId)).ok,
      true,
    );
    NodeAssert.deepEqual(scripts[1].target, { tabId: 1, documentIds: ["test-document"] });
    tabs.get(1).url = "https://denied.test/redirect";
    settings = { ...settings, allowAll: true };
    chromeGrant = false;
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "ChromeSiteApprovalRequired",
    );
    chromeGrant = true;
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).ok,
      true,
    );
    settings = { ...settings, allowAll: false };
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "ChromeSiteApprovalRequired",
    );

    await call("thread", "open", { url: "https://allowed.test/other", reuseExistingTab: false });
    NodeAssert.equal(tabs.get(2).groupId, tabs.get(1).groupId);
    tabs.get(1).groupId = 2;
    tabChanged.emit(1, { groupId: 2 });
    NodeAssert.equal(
      (await call("thread", "snapshot", { pixelsRequired: false }, result.tabId)).error._tag,
      "PreviewAutomationTabNotFoundError",
    );
    settings = { ...settings, enabled: false };
    settingsChanged.emit({ backgroundChrome: { newValue: settings } }, "local");
    NodeAssert.equal(disconnected, true);
  },
);
