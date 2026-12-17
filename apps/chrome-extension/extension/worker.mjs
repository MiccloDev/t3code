import { operatePage } from "./page.mjs";
import { startBackgroundChrome } from "./background.mjs";

const host = "com.t3code.chrome_tab";
if (chrome.storage) startBackgroundChrome(host);
const expiry = "shared-chrome-tab-expiry";
let current;
let connecting = false;
let message = "";

function view() {
  return {
    state: current
      ? !current.tabId
        ? "connecting"
        : current.paused
          ? "paused"
          : "shared"
      : "idle",
    tabId: current?.chromeTabId,
    toolTabId: current?.tabId,
    message,
  };
}

const notify = () => chrome.runtime.sendMessage({ type: "state", value: view() }).catch(() => {});

function end(lease, reason = "") {
  if (current !== lease) return;
  current = undefined;
  message = reason;
  lease.port.disconnect();
  void chrome.alarms.clear(expiry);
  void chrome.action.setBadgeText({ text: "", tabId: lease.chromeTabId }).catch(() => {});
  void notify();
}

const failure = (requestId, tag, message, detail) => ({
  requestId,
  ok: false,
  error: { _tag: tag, message, detail },
});

async function perform(lease, request) {
  const { operation, requestId, input } = request;
  const paused = () =>
    failure(
      requestId,
      "PreviewAutomationControlInterruptedError",
      "User has control.",
      "humanControl",
    );
  const unavailable = () =>
    failure(
      requestId,
      "PreviewAutomationUnavailableError",
      "Shared Chrome tab no longer available.",
    );
  if (current !== lease || request.tabId !== lease.tabId) return unavailable();
  if (operation === "status") {
    const owner = lease.paused ? "human" : "agent";
    return {
      requestId,
      ok: true,
      result: {
        ...lease.page,
        available: true,
        visible: true,
        tabId: lease.tabId,
        control: { owner, ownedByCaller: !lease.paused, generation: lease.generation },
        tabs: [
          {
            tabId: lease.tabId,
            url: lease.page.url,
            owner,
            ownedByCaller: !lease.paused,
            visible: true,
          },
        ],
      },
    };
  }
  if (lease.paused) return paused();
  if (!["snapshot", "click", "type"].includes(operation)) return unavailable();
  if (operation === "snapshot" && input?.pixelsRequired !== false) {
    return failure(
      requestId,
      "PreviewAutomationUnsupportedClientError",
      "Shared Chrome tabs only support text snapshots.",
    );
  }
  const generation = lease.generation;
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: lease.chromeTabId, documentIds: [lease.documentId] },
    func: operatePage,
    args: [operation, input, `${lease.id}:${generation}`],
  });
  if (current !== lease) return unavailable();
  if (lease.paused || generation !== lease.generation) return paused();
  const result = frame?.result;
  if (!result || result.error === "unavailable") return unavailable();
  if (result.error === "locator") {
    return failure(
      requestId,
      "PreviewAutomationInvalidSelectorError",
      "Use a fresh snapshot's aria-ref.",
      { staleRef: true },
    );
  }
  if (result.error === "editable") {
    return failure(
      requestId,
      "PreviewAutomationTargetNotEditableError",
      "Only ordinary text fields can be typed into.",
    );
  }
  if (result.error) {
    return failure(
      requestId,
      "PreviewAutomationUnsupportedClientError",
      "Shared Chrome tabs support a single left click or text input by aria-ref.",
    );
  }
  return { requestId, ok: true, result };
}

async function share(chromeTabId, threadLink) {
  if (current || connecting) throw new Error("Disconnect the currently shared tab first.");
  if (
    !Number.isInteger(chromeTabId) ||
    typeof threadLink !== "string" ||
    threadLink.length > 2048 ||
    !threadLink.trim()
  )
    throw new Error("Paste a T3 thread link.");
  connecting = true;
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: chromeTabId },
      func: operatePage,
      args: ["status", {}, ""],
    });
    if (!frame?.documentId || !frame.result || frame.result.error)
      throw new Error("Open a regular website first.");
    const port = chrome.runtime.connectNative(host);
    const lease = {
      id: crypto.randomUUID(),
      generation: 0,
      port,
      chromeTabId,
      documentId: frame.documentId,
      page: frame.result,
      tabId: undefined,
      paused: false,
      inFlight: undefined,
    };
    current = lease;
    message = "";
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError
        ? "Could not start the T3 native helper. Check the Windows setup."
        : "T3 Desktop disconnected.";
      end(lease, reason);
    });
    port.onMessage.addListener((event) => {
      if (current !== lease) return;
      if (event.type === "error") return end(lease, event.message);
      if (event.type === "ready" && !lease.tabId) {
        lease.tabId = event.tabId;
        void chrome.action.setBadgeText({ text: "T3", tabId: chromeTabId }).catch(() => {});
        void chrome.alarms.create(expiry, { delayInMinutes: 15 });
        void notify();
        return;
      }
      if (event.type !== "request" || !lease.tabId || lease.inFlight) return;
      const request = event.request;
      lease.inFlight = perform(lease, request)
        .catch(() =>
          failure(
            request.requestId,
            "PreviewAutomationUnavailableError",
            "The shared page changed or could not be read.",
          ),
        )
        .then((reply) => {
          lease.inFlight = undefined;
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- This is a Chrome Native Messaging port.
          if (current === lease) lease.port.postMessage(reply);
        })
        .catch(() => end(lease, "T3 Desktop disconnected."));
    });
    port.postMessage({ type: "share", threadLink: threadLink.trim() });
  } finally {
    connecting = false;
  }
}

chrome.runtime.onMessage.addListener((input, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL("popup.html")) return false;
  if (!["status", "share", "pause", "resume", "disconnect"].includes(input.type)) return false;
  void (async () => {
    try {
      if (input.type === "share") await share(input.tabId, input.threadLink);
      if (input.type === "pause" && current?.tabId) {
        const lease = current;
        lease.paused = true;
        lease.generation += 1;
        await lease.inFlight;
        if (current === lease)
          await chrome.action.setBadgeText({ text: "II", tabId: lease.chromeTabId });
      }
      if (input.type === "resume" && current?.paused) {
        const lease = current;
        await lease.inFlight;
        if (current === lease) {
          lease.paused = false;
          await chrome.action.setBadgeText({ text: "T3", tabId: lease.chromeTabId });
        }
      }
      if (input.type === "disconnect" && current) end(current);
      respond(view());
    } catch (error) {
      respond({ ...view(), message: error.message });
    }
  })();
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (current?.chromeTabId === tabId) end(current, "The shared tab was closed.");
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (current?.chromeTabId === tabId && (change.status === "loading" || change.url !== undefined)) {
    end(current, "The shared page navigated. Share it again to continue.");
  }
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === expiry && current) end(current, "Tab sharing expired.");
});
