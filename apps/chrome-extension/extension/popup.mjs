import {
  allSitePermissions,
  chromeSettings,
  settingsKey,
  sitePermission,
  siteUrl,
} from "./sites.mjs";

const elements = Object.fromEntries(
  ["status", "share", "thread", "controls", "pause", "resume", "disconnect", "message"].map(
    (id) => [id, document.getElementById(id)],
  ),
);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

function render({ state, message, tabId, toolTabId }) {
  const otherTab = tabId !== undefined && tabId !== tab?.id;
  elements.status.textContent = {
    idle: "Paste a thread link from T3 Desktop.",
    connecting: "Connecting to T3 Desktop…",
    shared: otherTab ? "Another tab is shared." : "This tab is shared with your agent.",
    paused: otherTab ? "Another tab is paused." : "You have control. Agent access is paused.",
  }[state];
  elements.status.title = toolTabId ?? "";
  elements.share.hidden = state !== "idle";
  elements.controls.hidden = state === "idle";
  elements.pause.hidden = state !== "shared";
  elements.resume.hidden = state !== "paused";
  elements.message.textContent = message;
  elements.message.hidden = !message;
}

async function command(input) {
  const controls = document.querySelectorAll("button");
  for (const button of controls) button.disabled = true;
  try {
    render(await chrome.runtime.sendMessage(input));
  } catch {
    render({
      state: "idle",
      message: "Tab sharing did not respond. Reopen this popup and try again.",
    });
  } finally {
    for (const button of controls) button.disabled = false;
  }
}

chrome.runtime.onMessage.addListener((event, sender) => {
  if (sender.id === chrome.runtime.id && event.type === "state") render(event.value);
});
elements.share.addEventListener("submit", (event) => {
  event.preventDefault();
  void command({ type: "share", tabId: tab?.id, threadLink: elements.thread.value });
});
for (const type of ["pause", "resume", "disconnect"]) {
  elements[type].addEventListener("click", () => void command({ type }));
}
await command({ type: "status" });

const backgroundEnabled = document.getElementById("background-enabled");
const approveSite = document.getElementById("approve-site");
const site = document.getElementById("site");
const approvedSites = document.getElementById("approved-sites");
const backgroundActions = document.getElementById("background-actions");
const paused = document.getElementById("background-paused");
const advanced = document.getElementById("background-advanced");
const siteAccess = document.getElementById("site-access");
const allowAllSites = document.getElementById("allow-all");
const backgroundMessage = document.getElementById("background-message");

async function backgroundView() {
  const {
    enabled,
    allowAll,
    origins,
    paused: isPaused,
    advanced: isAdvanced,
  } = await chromeSettings();
  const broadAccess =
    allowAll && (await chrome.permissions.contains({ origins: allSitePermissions }));
  backgroundEnabled.checked = enabled;
  backgroundActions.hidden = !enabled;
  paused.checked = isPaused;
  advanced.checked = isAdvanced;
  allowAllSites.checked = broadAccess;
  siteAccess.hidden = !enabled;
  approveSite.hidden = !enabled || broadAccess;
  approvedSites.hidden = !enabled || broadAccess;
  approvedSites.replaceChildren();
  for (const origin of origins) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    const remove = document.createElement("button");
    name.textContent = origin;
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove approval for ${origin}`);
    remove.addEventListener(
      "click",
      () =>
        void change(async () => {
          const old = await chromeSettings();
          const remaining = old.origins.filter((value) => value !== origin);
          await chrome.storage.local.set({ [settingsKey]: { ...old, origins: remaining } });
          const pattern = sitePermission(new URL(origin));
          if (!remaining.some((value) => sitePermission(new URL(value)) === pattern)) {
            await chrome.permissions.remove({ origins: [pattern] });
          }
        }),
    );
    row.append(name, remove);
    approvedSites.append(row);
  }
}

async function change(action) {
  backgroundMessage.textContent = "";
  try {
    await action();
    await backgroundView();
  } catch (error) {
    backgroundMessage.textContent = error.message;
    await backgroundView();
  }
}

backgroundEnabled.addEventListener("change", () => {
  const enabled = backgroundEnabled.checked;
  void change(async () => {
    const old = await chromeSettings();
    await chrome.storage.local.set({ [settingsKey]: { ...old, enabled } });
  });
});
for (const [input, key] of [
  [paused, "paused"],
  [advanced, "advanced"],
]) {
  input.addEventListener("change", () => {
    const enabled = input.checked;
    void change(async () => {
      const old = await chromeSettings();
      await chrome.storage.local.set({ [settingsKey]: { ...old, [key]: enabled } });
    });
  });
}
allowAllSites.addEventListener("change", () => {
  const requested = allowAllSites.checked;
  void change(async () => {
    if (requested && !(await chrome.permissions.request({ origins: allSitePermissions }))) {
      throw new Error("Chrome did not grant access to all sites.");
    }
    const old = await chromeSettings();
    await chrome.storage.local.set({ [settingsKey]: { ...old, allowAll: requested } });
    if (!requested) await chrome.permissions.remove({ origins: allSitePermissions });
  });
});
approveSite.addEventListener("submit", (event) => {
  event.preventDefault();
  const url = siteUrl(site.value);
  if (!url) {
    backgroundMessage.textContent = "Enter an HTTP or HTTPS site URL.";
    return;
  }
  void change(async () => {
    if (!(await chrome.permissions.request({ origins: [sitePermission(url)] }))) {
      throw new Error("Chrome did not grant access to this site.");
    }
    const old = await chromeSettings();
    await chrome.storage.local.set({
      [settingsKey]: { ...old, origins: [...new Set([...old.origins, url.origin])] },
    });
    site.value = "";
  });
});
await backgroundView();
