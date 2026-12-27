import {
  buildDropSlots,
  downloadBestImage,
  fileNameFor,
  isLocalTarget,
  listTargets,
  normalizeDirectory,
  PairingExpiredError,
  pairingTargetLabel,
  uploadImage,
  VaultLockedError,
} from "../lib/api.js";
import { normalizeFonts } from "../lib/fonts.js";
import {
  DISABLED_SITES, LOCKED, readDisabledHosts, requireEnabledSite,
  setCaptureLocked, siteEnabled,
} from "../lib/site-policy.js";

// The webpage overlay gets display data through messages. Only the popup
// and worker should ever have access to the persisted pairing grant.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });

const MENU_IMAGE_ID = "linkr2-capture-image";
const MENU_AREA_ID = "linkr2-capture-area";
const PAIRING_KEY = "pairing";
const TARGET_KEY = "captureTarget";
const TARGETS_CACHE_KEY = "captureTargetsCache";
const FONT_CONSENT_KEY = "fontSyncConsent";
const DESKTOP_FONTS_KEY = "desktopFonts";
const TARGETS_TTL_MS = 5 * 60 * 1000;
const IMAGE_TIMEOUT_MS = 30_000;
let refreshTargetsPromise = null;

function messageOf(cause) {
  if (cause?.message) return cause.message;
  return "采集失败，请重新尝试。";
}

function isCapturableUrl(url) {
  return /^https?:\/\//i.test(String(url || ""));
}

async function requireCapture(url) {
  await requireEnabledSite(url);
  if ((await chrome.storage.session.get(LOCKED))[LOCKED]) {
    throw new VaultLockedError("LinkR2 已锁定，请先解锁桌面应用。");
  }
}

async function captureSource(sender) {
  if (isCapturableUrl(sender.tab?.url)) return sender.tab.url;
  // A user action from the extension popup refers to the active webpage.
  if (sender.url?.startsWith(chrome.runtime.getURL("popup/"))) {
    return (await getActiveCapturableTab()).url;
  }
  throw new Error("当前页面不支持采集。");
}

async function recordPairingError(cause, pairing) {
  if (!(cause instanceof PairingExpiredError || cause instanceof VaultLockedError)) return;
  if ((await readPairing())?.token !== pairing.token) return;
  if (cause instanceof VaultLockedError) {
    await setCaptureLocked(true);
  } else {
    await chrome.storage.local.remove([PAIRING_KEY, TARGET_KEY, TARGETS_CACHE_KEY]);
    await setCaptureLocked(false);
  }
}

async function readPairing() {
  try {
    const local = await chrome.storage.local.get(PAIRING_KEY);
    if (local[PAIRING_KEY]) return local[PAIRING_KEY];
    // Migrate any pre-existing session pairing to persistent local storage.
    const session = await chrome.storage.session.get(PAIRING_KEY);
    if (session[PAIRING_KEY]) {
      await chrome.storage.local.set({ [PAIRING_KEY]: session[PAIRING_KEY] });
      await chrome.storage.session.remove(PAIRING_KEY);
      return session[PAIRING_KEY];
    }
    return null;
  } catch {
    return null;
  }
}

async function readSelectedTarget() {
  try {
    const stored = await chrome.storage.local.get(TARGET_KEY);
    const target = stored[TARGET_KEY];
    if (target && typeof target === "object") {
      if (isLocalTarget(target) && target.spaceId) {
        return {
          targetKind: "local",
          spaceId: String(target.spaceId),
          spaceName: String(target.spaceName || target.label || ""),
          directory: String(target.directory || ""),
        };
      }
      if (target.bucket) {
        return {
          targetKind: "r2",
          connectionId: String(target.connectionId || ""),
          bucket: String(target.bucket || ""),
          directory: String(target.directory || ""),
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function readTargetsCache() {
  try {
    const stored = await chrome.storage.local.get(TARGETS_CACHE_KEY);
    const cached = stored[TARGETS_CACHE_KEY];
    if (
      cached &&
      typeof cached === "object" &&
      (Array.isArray(cached.connections) || Array.isArray(cached.localSpaces))
    ) {
      return cached;
    }
    return null;
  } catch {
    return null;
  }
}

async function refreshTargetsCache(pairing, { force = false } = {}) {
  if (!pairing) return null;
  if (!force) {
    const existing = await readTargetsCache();
    if (
      existing &&
      Date.now() - Number(existing.updatedAt || 0) < TARGETS_TTL_MS
    ) {
      return existing;
    }
  }
  if (refreshTargetsPromise) return refreshTargetsPromise;
  refreshTargetsPromise = (async () => {
    try {
      const data = await listTargets(pairing, {
        signal: AbortSignal.timeout(5_000),
      });
      if ((await readPairing())?.token !== pairing.token) return null;
      await setCaptureLocked(false);
      const snapshot = {
        updatedAt: Date.now(),
        defaultTarget: data.defaultTarget,
        connections: data.connections,
        localSpaces: data.localSpaces || [],
      };
      const updates = { [TARGETS_CACHE_KEY]: snapshot };
      if (data.fonts) {
        updates[DESKTOP_FONTS_KEY] = normalizeFonts(data.fonts);
      }
      await chrome.storage.local.set(updates);
      return snapshot;
    } catch (cause) {
      await recordPairingError(cause, pairing);
      return null;
    } finally {
      refreshTargetsPromise = null;
    }
  })();
  return refreshTargetsPromise;
}

async function readSyncedFonts() {
  try {
    const stored = await chrome.storage.local.get([
      FONT_CONSENT_KEY,
      DESKTOP_FONTS_KEY,
    ]);
    if (stored[FONT_CONSENT_KEY] !== "granted") return null;
    return stored[DESKTOP_FONTS_KEY]
      ? normalizeFonts(stored[DESKTOP_FONTS_KEY])
      : null;
  } catch {
    return null;
  }
}

async function buildCaptureState({
  triggerRefresh = false,
  forceRefresh = false,
} = {}) {
  const pairing = await readPairing();
  if (!pairing) {
    return { paired: false, dropSlots: [], fonts: null };
  }
  if (triggerRefresh && forceRefresh) {
    await refreshTargetsCache(pairing, { force: true });
    if ((await readPairing())?.token !== pairing.token) {
      return { paired: false, dropSlots: [], fonts: null };
    }
  }
  if ((await chrome.storage.session.get(LOCKED))[LOCKED]) {
    return { paired: false, locked: true, dropSlots: [], fonts: null };
  }
  const [selectedTarget, cached, fonts] = await Promise.all([
    readSelectedTarget(),
    readTargetsCache(),
    readSyncedFonts(),
  ]);
  const localSpaces = Array.isArray(cached?.localSpaces)
    ? cached.localSpaces
    : [];
  const firstLocal = localSpaces.find((s) => s?.id && s?.exists !== false);
  const fallback = cached?.defaultTarget?.bucket
    ? cached.defaultTarget
    : pairing.bucket
      ? pairing
      : firstLocal
        ? {
            targetKind: "local",
            spaceId: firstLocal.id,
            spaceName: firstLocal.name,
            directory: "",
          }
        : pairing;
  const dropSlots = buildDropSlots(
    cached?.connections || [],
    selectedTarget,
    fallback,
    localSpaces,
  );
  if (
    triggerRefresh &&
    !forceRefresh &&
    (!cached || Date.now() - Number(cached.updatedAt || 0) >= TARGETS_TTL_MS)
  ) {
    void refreshTargetsCache(pairing);
  }
  return { paired: true, dropSlots, fonts };
}

function updateMenu(enabled) {
  chrome.contextMenus.update(MENU_IMAGE_ID, { enabled }, () => {
    void chrome.runtime.lastError;
  });
  chrome.contextMenus.update(MENU_AREA_ID, { enabled }, () => {
    void chrome.runtime.lastError;
  });
}

function createMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: MENU_IMAGE_ID,
        title: "采集高清图片到 LinkR2",
        contexts: ["image"],
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
    chrome.contextMenus.create(
      {
        id: MENU_AREA_ID,
        title: "框选截图到 LinkR2",
        contexts: ["page", "frame", "selection", "link"],
      },
      () => {
        void chrome.runtime.lastError;
        void broadcastState();
      },
    );
  });
}

async function ensureContentScript(tabId, state) {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "CAPTURE_STATE",
      ...state,
    });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/content.js"],
      });
      await chrome.tabs.sendMessage(tabId, {
        type: "CAPTURE_STATE",
        ...state,
      });
      return true;
    } catch {
      // Chrome internal pages, the Web Store, and PDF viewers cannot be injected.
      return false;
    }
  }
}

async function broadcastState({ triggerRefresh = true } = {}) {
  const [state, blocked, tabs] = await Promise.all([
    buildCaptureState({ triggerRefresh }), readDisabledHosts(), chrome.tabs.query({}),
  ]);
  updateMenu(state.paired);
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id == null || !isCapturableUrl(tab.url)) return;
      const disabled = !siteEnabled(tab.url, blocked);
      if (!disabled && state.paired) {
        await ensureContentScript(tab.id, state);
        return;
      }
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "CAPTURE_STATE", paired: false, dropSlots: [], fonts: null,
          disabled, locked: Boolean(state.locked),
        });
      } catch {
        // Paused and restricted pages have no overlay.
      }
    }),
  );
}

function normalizeOverrideTarget(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (isLocalTarget(raw) && raw.spaceId) {
    return {
      targetKind: "local",
      spaceId: String(raw.spaceId),
      spaceName: String(raw.spaceName || raw.label || ""),
      directory: normalizeDirectory(raw.directory || ""),
    };
  }
  if (raw.bucket) {
    return {
      targetKind: "r2",
      connectionId: String(raw.connectionId || ""),
      bucket: String(raw.bucket || ""),
      directory: normalizeDirectory(raw.directory || ""),
    };
  }
  return null;
}

function describeCaptureTarget(result, effectiveTarget) {
  const cleanDir = String(effectiveTarget?.directory || "").replace(
    /^\/+|\/+$/g,
    "",
  );
  if (result?.savedLocal || isLocalTarget(effectiveTarget)) {
    const spaceName =
      result?.spaceName ||
      effectiveTarget?.spaceName ||
      effectiveTarget?.label ||
      "本地空间";
    const targetDisplay = cleanDir ? `${spaceName} / ${cleanDir}` : spaceName;
    const targetLabel = pairingTargetLabel({
      targetKind: "local",
      spaceId: result?.spaceId || effectiveTarget?.spaceId || "",
      spaceName,
      directory: effectiveTarget?.directory || "",
    });
    return { targetDisplay, targetLabel };
  }
  const bucket = result?.bucket || effectiveTarget?.bucket || "";
  const targetDisplay = bucket
    ? cleanDir
      ? `${bucket} / ${cleanDir}`
      : bucket
    : "LinkR2";
  const targetLabel = pairingTargetLabel({
    bucket,
    directory: effectiveTarget?.directory || "",
  });
  return { targetDisplay, targetLabel };
}

async function captureImage(payload, pageUrl) {
  await requireCapture(pageUrl);
  const pairing = await readPairing();
  if (!pairing) throw new Error("请先打开 LinkR2 插件完成配对。");
  const url = String(payload?.url || "");
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("这张图片的地址暂不支持采集。");
  }
  const alt = String(payload?.alt || "").slice(0, 200);
  const candidates = Array.isArray(payload?.candidates)
    ? payload.candidates.slice(0, 8)
    : [];
  const downloaded = await downloadBestImage(url, {
    candidates,
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  await requireCapture(pageUrl);
  const filename = fileNameFor(
    { url: downloaded.resolvedUrl, alt },
    0,
    downloaded.blob.type,
  );
  const selectedTarget =
    normalizeOverrideTarget(payload?.target) || (await readSelectedTarget());
  let result;
  try {
    result = await uploadImage(pairing, filename, downloaded.blob, {
      target: selectedTarget || undefined,
      pageUrl,
      pageTitle: payload?.pageTitle || "",
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
  } catch (cause) {
    await recordPairingError(cause, pairing);
    throw cause;
  }
  const effectiveTarget = selectedTarget || pairing;
  const { targetLabel, targetDisplay } = describeCaptureTarget(
    result,
    effectiveTarget,
  );
  return {
    ...result,
    targetLabel,
    targetDisplay,
    upgradedHd: Boolean(downloaded.upgradedHd),
    resolvedUrl: downloaded.resolvedUrl,
  };
}

function screenshotFileName(prefix = "shot") {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${prefix}-${date}-${time}.png`;
}

function videoFrameFileName(currentTime, mime) {
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
  const secs = Number(currentTime);
  if (Number.isFinite(secs) && secs >= 1) {
    const total = Math.floor(secs);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const rem = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      hrs > 0
        ? `${pad(hrs)}h${pad(mins)}m${pad(rem)}s`
        : `${pad(mins)}m${pad(rem)}s`;
    return `frame-${stamp}.${ext}`;
  }
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `frame-${date}-${time}.${ext}`;
}

async function captureVideoFrame(payload, pageUrl) {
  await requireCapture(pageUrl);
  const pairing = await readPairing();
  if (!pairing) throw new Error("请先打开 LinkR2 插件完成配对。");
  const dataUrl = String(payload?.dataUrl || "");
  if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(dataUrl)) {
    throw new Error("无法读取当前视频画面。");
  }
  const blob = await (await fetch(dataUrl)).blob();
  if (!blob.size) throw new Error("捕获的视频画面为空。");
  const filename = videoFrameFileName(payload?.currentTime, blob.type);
  const selectedTarget =
    normalizeOverrideTarget(payload?.target) || (await readSelectedTarget());
  let result;
  try {
    result = await uploadImage(pairing, filename, blob, {
      target: selectedTarget || undefined,
      pageUrl,
      pageTitle: payload?.pageTitle || "",
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
  } catch (cause) {
    await recordPairingError(cause, pairing);
    throw cause;
  }
  const effectiveTarget = selectedTarget || pairing;
  const { targetLabel, targetDisplay } = describeCaptureTarget(
    result,
    effectiveTarget,
  );
  return { ...result, targetLabel, targetDisplay };
}

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${blob.type || "image/png"};base64,${btoa(binary)}`;
}

async function cropAndThumbPng(pngBlob, rect, viewport) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(pngBlob);
  } catch {
    return { blob: pngBlob, thumbDataUrl: "" };
  }
  try {
    let sx = 0;
    let sy = 0;
    let sw = bitmap.width;
    let sh = bitmap.height;

    if (
      rect &&
      viewport &&
      Number(viewport.width) > 0 &&
      Number(viewport.height) > 0
    ) {
      const scaleX = bitmap.width / Number(viewport.width);
      const scaleY = bitmap.height / Number(viewport.height);
      sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(rect.x * scaleX)));
      sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(rect.y * scaleY)));
      sw = Math.max(
        1,
        Math.min(bitmap.width - sx, Math.round(rect.width * scaleX)),
      );
      sh = Math.max(
        1,
        Math.min(bitmap.height - sy, Math.round(rect.height * scaleY)),
      );
    }

    let finalBlob = pngBlob;
    if (sx !== 0 || sy !== 0 || sw !== bitmap.width || sh !== bitmap.height) {
      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      finalBlob = await canvas.convertToBlob({ type: "image/png" });
    }

    let thumbDataUrl = "";
    try {
      const maxThumb = 96;
      const ratio = Math.min(1, maxThumb / Math.max(sw, sh));
      const tw = Math.max(1, Math.round(sw * ratio));
      const th = Math.max(1, Math.round(sh * ratio));
      const thumbCanvas = new OffscreenCanvas(tw, th);
      const thumbCtx = thumbCanvas.getContext("2d");
      thumbCtx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, tw, th);
      const thumbBlob = await thumbCanvas.convertToBlob({
        type: "image/jpeg",
        quality: 0.72,
      });
      thumbDataUrl = await blobToDataUrl(thumbBlob);
    } catch {
      thumbDataUrl = "";
    }

    return { blob: finalBlob, thumbDataUrl };
  } finally {
    bitmap.close();
  }
}

async function getActiveCapturableTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((item) => item.id != null);
  if (!tab || !isCapturableUrl(tab.url)) {
    throw new Error("当前页面不支持截图，请切换到普通网页标签页。");
  }
  return tab;
}

async function startAreaCaptureOnTab(tab) {
  await requireCapture(tab?.url);
  const state = await buildCaptureState({ triggerRefresh: true });
  if (!state.paired) throw new Error("请先打开 LinkR2 插件完成配对。");
  if (!tab || tab.id == null || !isCapturableUrl(tab.url)) {
    throw new Error("当前页面不支持框选截图，请切换到普通网页标签页。");
  }
  const injected = await ensureContentScript(tab.id, state);
  if (!injected) {
    throw new Error("当前页面不允许注入截图工具。");
  }
  await chrome.tabs.sendMessage(tab.id, {
    type: "START_AREA_CAPTURE",
    dropSlots: state.dropSlots,
  });
}

async function captureScreenshotOnTab({
  tab,
  rect = null,
  viewport = null,
  target = null,
  isVideoFrame = false,
}) {
  const pairing = await readPairing();
  if (!pairing) throw new Error("请先打开 LinkR2 插件完成配对。");
  if (!tab || tab.id == null || tab.windowId == null) {
    throw new Error("找不到可截图的标签页。");
  }
  if (!isCapturableUrl(tab.url)) {
    throw new Error("当前页面不支持截图，请切换到普通网页标签页。");
  }

  const selectedTarget =
    normalizeOverrideTarget(target) || (await readSelectedTarget());
  const effectiveTarget = selectedTarget || pairing;
  const isLocal = isLocalTarget(effectiveTarget);
  const { targetDisplay } = describeCaptureTarget(null, effectiveTarget);

  // captureVisibleTab reads the *current* tab in a window. If focus moves,
  // discard the capture rather than uploading a different page.
  const checkActive = async () => {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id || active.url !== tab.url) throw new Error("当前页面已切换，请重新截图。");
    await requireCapture(active.url);
  };
  await checkActive();
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
    format: "png",
  });
  const rawResponse = await fetch(dataUrl);
  const rawBlob = await rawResponse.blob();
  const { blob, thumbDataUrl } = await cropAndThumbPng(rawBlob, rect, viewport);
  await checkActive();

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: "SCREENSHOT_CAPTURED",
      rect: rect || null,
      thumbDataUrl,
      targetDisplay,
      isLocal,
      isVideoFrame,
    });
  } catch {
    // Content script may not be active; upload still proceeds.
  }

  const filename = screenshotFileName(isVideoFrame ? "frame" : "shot");
  let result;
  try {
    result = await uploadImage(pairing, filename, blob, {
      target: selectedTarget || undefined,
      pageUrl: tab.url || "",
      pageTitle: tab.title || "",
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
  } catch (cause) {
    await recordPairingError(cause, pairing);
    throw cause;
  }

  const finalTarget = describeCaptureTarget(result, effectiveTarget);
  return {
    ...result,
    targetLabel: finalTarget.targetLabel,
    targetDisplay: finalTarget.targetDisplay,
    thumbDataUrl,
  };
}

async function sendResult(tabId, payload) {
  if (tabId == null) return;
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "CAPTURE_RESULT",
      ...payload,
    });
  } catch {
    // Restricted tabs do not have the in-page overlay.
  }
}

chrome.runtime.onInstalled.addListener(() => {
  createMenu();
});

chrome.runtime.onStartup.addListener(() => {
  void broadcastState();
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "capture-area") return;
  void (async () => {
    try {
      const tab = await getActiveCapturableTab();
      await startAreaCaptureOnTab(tab);
    } catch {
      // Ignore shortcut on unsupported pages.
    }
  })();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return;
  if (info.menuItemId === MENU_AREA_ID) {
    void startAreaCaptureOnTab(tab).catch((cause) =>
      sendResult(tab.id, { ok: false, error: messageOf(cause) }),
    );
    return;
  }
  if (info.menuItemId !== MENU_IMAGE_ID) return;
  void (async () => {
    try {
      const result = await captureImage({
        url: info.srcUrl || "",
        alt: "",
        pageTitle: tab.title || "",
      }, tab.url || info.pageUrl);
      await sendResult(tab.id, { ok: true, result });
    } catch (cause) {
      await sendResult(tab.id, { ok: false, error: messageOf(cause) });
    }
  })();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "GET_CAPTURE_STATE") {
    (async () => {
      try {
        if (sender.tab && !siteEnabled(sender.tab.url, await readDisabledHosts())) {
          sendResponse({ paired: false, disabled: true, dropSlots: [], fonts: null });
          return;
        }
        sendResponse(
          await buildCaptureState({
            triggerRefresh: true,
            forceRefresh: Boolean(message.force),
          }),
        );
      } catch (cause) {
        sendResponse({ paired: false, dropSlots: [], error: messageOf(cause) });
      }
    })();
    return true;
  }
  if (message?.type === "REFRESH_TARGETS") {
    (async () => {
      try {
        const pairing = await readPairing();
        if (pairing) {
          await refreshTargetsCache(pairing, { force: Boolean(message.force) });
        }
        sendResponse(await buildCaptureState({ triggerRefresh: false }));
      } catch (cause) {
        sendResponse({ paired: false, dropSlots: [], error: messageOf(cause) });
      }
    })();
    return true;
  }
  if (message?.type === "CAPTURE_IMAGE") {
    (async () => {
      try {
        const result = await captureImage(message, await captureSource(sender));
        sendResponse({ ok: true, result });
      } catch (cause) {
        sendResponse({ ok: false, error: messageOf(cause) });
      }
    })();
    return true;
  }
  if (message?.type === "CAPTURE_VIDEO_FRAME") {
    (async () => {
      try {
        const result = await captureVideoFrame(message, await captureSource(sender));
        sendResponse({ ok: true, result });
      } catch (cause) {
        sendResponse({ ok: false, error: messageOf(cause) });
      }
    })();
    return true;
  }
  if (message?.type === "START_AREA_CAPTURE_ACTIVE_TAB") {
    (async () => {
      try {
        const tab = await getActiveCapturableTab();
        await startAreaCaptureOnTab(tab);
        sendResponse({ ok: true });
      } catch (cause) {
        sendResponse({ ok: false, error: messageOf(cause) });
      }
    })();
    return true;
  }
  if (message?.type === "CAPTURE_VISIBLE_TAB") {
    (async () => {
      let tab;
      try {
        tab = sender.tab || (await getActiveCapturableTab());
        await requireCapture(tab.url);
        const state = await buildCaptureState({ triggerRefresh: false });
        if (state.paired) {
          await ensureContentScript(tab.id, state);
          try {
            await chrome.tabs.sendMessage(tab.id, { type: "PREPARE_CAPTURE" });
          } catch {
            // Ignore when content script is unavailable.
          }
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        const result = await captureScreenshotOnTab({
          tab,
          rect: null,
          viewport: null,
          target: message.target || null,
        });
        await sendResult(tab.id, {
          ok: true,
          result,
          isScreenshot: true,
          thumbDataUrl: result.thumbDataUrl,
        });
        sendResponse({ ok: true, result });
      } catch (cause) {
        const error = messageOf(cause);
        if (tab?.id != null) {
          await sendResult(tab.id, { ok: false, error });
        }
        sendResponse({ ok: false, error });
      }
    })();
    return true;
  }
  if (message?.type === "CAPTURE_SCREENSHOT_RECT") {
    (async () => {
      try {
        const tab = sender.tab || (await getActiveCapturableTab());
        const result = await captureScreenshotOnTab({
          tab,
          rect: message.rect || null,
          viewport: message.viewport || null,
          target: message.target || null,
          isVideoFrame: Boolean(message.isVideoFrame),
        });
        sendResponse({ ok: true, result });
      } catch (cause) {
        sendResponse({ ok: false, error: messageOf(cause) });
      }
    })();
    return true;
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (
    (areaName === "local" || areaName === "session") &&
    (changes[PAIRING_KEY] ||
      changes[TARGET_KEY] ||
      changes[TARGETS_CACHE_KEY] ||
      changes[DISABLED_SITES] ||
      changes[LOCKED] ||
      changes[FONT_CONSENT_KEY] ||
      changes[DESKTOP_FONTS_KEY])
  ) {
    void broadcastState({ triggerRefresh: Boolean(changes[PAIRING_KEY]) });
  }
});
