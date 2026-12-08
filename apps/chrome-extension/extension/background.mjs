import { operatePage } from "./page.mjs";
import { chromeSettings, sitePermission, siteUrl } from "./sites.mjs";

const retryAlarm = "t3-background-chrome-reconnect";
const approvedRequired = "ChromeSiteApprovalRequired";
const notFound = "PreviewAutomationTabNotFoundError";
const unsupported = "PreviewAutomationUnsupportedClientError";
const noAccess = "PreviewAutomationUnavailableError";

class BrowserFailure extends Error {
  constructor(tag) {
    super(tag);
    this.tag = tag;
  }
}

export function startBackgroundChrome(host) {
  let session;
  const owned = new Map();
  const groups = new Map();
  const forget = (entry) => {
    owned.delete(entry.id);
    if (
      groups.get(entry.threadId)?.id === entry.groupId &&
      !Array.from(owned.values()).some(
        (tab) => tab.threadId === entry.threadId && tab.groupId === entry.groupId,
      )
    ) {
      groups.delete(entry.threadId);
    }
  };
  const expired = () => new BrowserFailure(noAccess);
  const checkSession = (connected) => {
    if (session !== connected) throw expired();
  };
  const revoke = () => {
    const previous = session;
    session = undefined;
    owned.clear();
    groups.clear();
    previous?.port.disconnect();
  };

  async function approved(connected, value) {
    const url = siteUrl(value);
    const { enabled, origins } = await chromeSettings();
    if (!enabled) throw expired();
    if (
      !url ||
      !origins.includes(url.origin) ||
      !(await chrome.permissions.contains({ origins: [sitePermission(url)] }))
    ) {
      throw new BrowserFailure(approvedRequired);
    }
    checkSession(connected);
    return url;
  }

  async function existing(connected, entry) {
    if (!entry) throw new BrowserFailure(notFound);
    const tab = await chrome.tabs.get(entry.chromeId).catch(() => null);
    checkSession(connected);
    if (!tab || tab.groupId !== entry.groupId || owned.get(entry.id) !== entry) {
      forget(entry);
      throw new BrowserFailure(notFound);
    }
    return tab;
  }

  function status(entry, url, tab, page) {
    return {
      available: true,
      visible: tab.active === true,
      tabId: entry.id,
      url: page?.url ?? url.origin + url.pathname,
      title: page?.title ?? null,
      loading: tab.status === "loading" || page?.loading === true,
      control: { owner: "agent", ownedByCaller: true, generation: entry.generation },
    };
  }

  async function navigate(connected, entry, url) {
    await existing(connected, entry);
    entry.documentId = undefined;
    entry.generation += 1;
    entry.lastNavigation = url.href;
    const tab = await chrome.tabs.update(entry.chromeId, { url: url.href });
    checkSession(connected);
    return { ...status(entry, url, tab), loading: true };
  }

  function waitForPage(tabId) {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(updated);
        chrome.tabs.onRemoved.removeListener(removed);
        resolve();
      };
      const updated = (id, change) => {
        if (id === tabId && change.status === "complete") finish();
      };
      const removed = (id) => {
        if (id === tabId) finish();
      };
      const timer = setTimeout(finish, 2500);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
      void chrome.tabs.get(tabId).then((tab) => {
        if (tab.status === "complete") finish();
      }, finish);
    });
  }

  async function open(connected, threadId, url) {
    if (owned.size >= 16) throw new BrowserFailure(unsupported);
    const tab = await chrome.tabs.create({ active: false, url: "about:blank" });
    try {
      checkSession(connected);
      const previous = groups.get(threadId);
      const groupId = previous
        ? await chrome.tabs.group({ tabIds: [tab.id], groupId: previous.id }).catch(() => null)
        : null;
      const id = groupId ?? (await chrome.tabs.group({ tabIds: [tab.id] }));
      if (groupId === null) {
        await chrome.tabGroups.update(id, { title: "T3 Code", color: "blue" });
        checkSession(connected);
        groups.set(threadId, { id });
      }
      checkSession(connected);
      const entry = {
        chromeId: tab.id,
        threadId,
        groupId: id,
        id: `task-chrome-${crypto.randomUUID()}`,
        generation: 0,
      };
      owned.set(entry.id, entry);
      return await navigate(connected, entry, url);
    } catch (error) {
      for (const entry of owned.values()) if (entry.chromeId === tab.id) forget(entry);
      await chrome.tabs.remove(tab.id).catch(() => {});
      throw error;
    }
  }

  async function handle(connected, request) {
    const { operation, input, threadId, tabId } = request;
    const entry = owned.get(tabId);
    if (entry && entry.threadId !== threadId) throw new BrowserFailure(notFound);
    if (operation === "open") {
      const url = await approved(connected, input?.url);
      if (request.tabIdExplicit && !entry) throw new BrowserFailure(notFound);
      if (entry && input.reuseExistingTab !== false) return navigate(connected, entry, url);
      return open(connected, threadId, url);
    }
    let tab = await existing(connected, entry);
    if (operation === "close") {
      await chrome.tabs.remove(entry.chromeId);
      forget(entry);
      return {};
    }
    if (operation === "navigate") {
      const url = await approved(
        connected,
        input?.target?.kind === "url" ? input.target.url : input?.url,
      );
      return navigate(connected, entry, url);
    }
    if (
      !["status", "snapshot", "click", "type"].includes(operation) ||
      (operation === "snapshot" && input?.pixelsRequired !== false)
    )
      throw new BrowserFailure(unsupported);
    if (tab.status === "loading") {
      if (operation === "status") {
        const url = await approved(connected, tab.pendingUrl ?? entry.lastNavigation);
        return status(entry, url, tab);
      }
      await waitForPage(entry.chromeId);
      tab = await existing(connected, entry);
      if (tab.status === "loading") throw expired();
    }
    const url = await approved(connected, tab.url);
    const mutating = operation === "click" || operation === "type";
    if (mutating && !entry.documentId)
      throw new BrowserFailure("PreviewAutomationInvalidSelectorError");
    checkSession(connected);
    const [frame] = await chrome.scripting.executeScript({
      target: {
        tabId: entry.chromeId,
        ...(mutating ? { documentIds: [entry.documentId] } : {}),
      },
      func: operatePage,
      args: [operation, input, `${entry.id}:${entry.generation}`, url.origin],
    });
    checkSession(connected);
    if (owned.get(entry.id) !== entry) throw new BrowserFailure(notFound);
    const result = frame?.result;
    if (!result || result.error === "unavailable") throw expired();
    if (result.error === "approval") throw new BrowserFailure(approvedRequired);
    if (result.error === "locator")
      throw new BrowserFailure("PreviewAutomationInvalidSelectorError");
    if (result.error === "editable")
      throw new BrowserFailure("PreviewAutomationTargetNotEditableError");
    if (result.error) throw new BrowserFailure(unsupported);
    if (operation === "snapshot") entry.documentId = frame.documentId;
    if (operation === "status") return status(entry, url, tab, result);
    return result;
  }

  async function sync() {
    const settings = await chromeSettings();
    if (!settings.enabled) {
      revoke();
      await chrome.alarms.clear(retryAlarm);
      return;
    }
    if (session) return;
    const port = chrome.runtime.connectNative(host);
    const connected = { port, ready: false };
    session = connected;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (session !== connected) return;
      revoke();
      void chrome.alarms.create(retryAlarm, { delayInMinutes: 1 });
    });
    port.onMessage.addListener((message) => {
      if (session !== connected) return;
      if (message.type === "ready") {
        connected.ready = true;
        return;
      }
      if (!connected.ready || message.type !== "request") return;
      const request = message.request;
      void handle(connected, request)
        .then(
          (result) => ({ requestId: request.requestId, ok: true, result }),
          (error) => ({
            requestId: request.requestId,
            ok: false,
            error: {
              _tag: error instanceof BrowserFailure ? error.tag : noAccess,
              message: "Background Chrome request refused.",
            },
          }),
        )
        .then((reply) => {
          if (session === connected) port.postMessage(reply);
        })
        .catch(() => {
          if (session === connected) revoke();
        });
    });
    port.postMessage({ type: "background" });
  }

  const reconnect = () => {
    void sync().catch(() => {});
  };
  chrome.runtime.onStartup.addListener(reconnect);
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === retryAlarm) reconnect();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.backgroundChrome) return;
    if (changes.backgroundChrome.newValue?.enabled !== true) revoke();
    reconnect();
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    for (const entry of owned.values()) if (entry.chromeId === tabId) forget(entry);
  });
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    for (const entry of owned.values()) {
      if (entry.chromeId !== tabId) continue;
      if (change.groupId !== undefined && change.groupId !== entry.groupId) forget(entry);
      else if (change.status === "loading") {
        entry.documentId = undefined;
        entry.generation += 1;
      }
    }
  });
  reconnect();
}
