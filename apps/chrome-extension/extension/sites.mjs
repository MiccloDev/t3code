export const settingsKey = "backgroundChrome";

export function siteUrl(value) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export const sitePermission = (url) => `${url.protocol}//${url.hostname}/*`;

export async function chromeSettings() {
  const { [settingsKey]: settings } = await chrome.storage.local.get(settingsKey);
  return { enabled: settings?.enabled === true, origins: settings?.origins ?? [] };
}
