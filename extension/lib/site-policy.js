// Hosts are exact. Do not conflate sibling sites, keep identifiers out of
// sync storage, and never retain a page's path, credentials or search terms.
export const DISABLED_SITES = "disabledCaptureSites";
export const LOCKED = "captureVaultLocked";

export function captureHost(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return "";
  }
}

export function disabledHosts(value) {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter(host => typeof host === "string" && host &&
    captureHost("https://" + host) === host));
}

export async function readDisabledHosts() {
  const result = await chrome.storage.local.get(DISABLED_SITES);
  return disabledHosts(result[DISABLED_SITES]);
}

export function siteEnabled(url, blocked) {
  const host = captureHost(url);
  return Boolean(host && !blocked.has(host));
}

export async function requireEnabledSite(url) {
  if (!siteEnabled(url, await readDisabledHosts())) {
    throw new Error("此站点已暂停采集，可在 LinkR2 插件中恢复。");
  }
}

export async function setCaptureLocked(locked) {
  // The pause is transient. Never retire the persisted grant on HTTP 423.
  if (locked) await chrome.storage.session.set({ [LOCKED]: true });
  else await chrome.storage.session.remove(LOCKED);
}
