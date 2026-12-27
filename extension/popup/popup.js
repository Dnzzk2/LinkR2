import {
  captureHost,
  DISABLED_SITES,
  readDisabledHosts,
  setCaptureLocked,
} from "../lib/site-policy.js";
import {
  checkTarget,
  isLocalTarget,
  listFolders,
  listTargets,
  normalizeDirectory,
  PairingExpiredError,
  pairingTargetLabel,
  parsePairingCode,
  VaultLockedError,
} from "../lib/api.js";
import {
  buildOpticalFontVars,
  DEFAULT_FONTS,
  fontDisplayName,
  measureFontOpticalOffset,
  needsOpticalAlignment,
  normalizeFonts,
  resolveFontFamily,
} from "../lib/fonts.js";

const PAIRING_KEY = "pairing";
const TARGET_KEY = "captureTarget";
const TARGETS_CACHE_KEY = "captureTargetsCache";
const FONT_CONSENT_KEY = "fontSyncConsent";
const DESKTOP_FONTS_KEY = "desktopFonts";
const SYNC_UI_CACHE_KEY = "linkr2_popup_ui_v1";
const SVG_NS = "http://www.w3.org/2000/svg";

const els = {
  siteSetting: document.getElementById("site-setting"),
  siteHost: document.getElementById("site-host"),
  siteEnabled: document.getElementById("site-enabled"),
  brandLogo: document.querySelector(".brand-logo"),
  statusPill: document.getElementById("status-pill"),
  statusText: document.getElementById("status-text"),
  changePairBtn: document.getElementById("change-pair-btn"),
  pairedCard: document.getElementById("paired-card"),
  shotActions: document.getElementById("shot-actions"),
  areaShotBtn: document.getElementById("area-shot-btn"),
  visibleShotBtn: document.getElementById("visible-shot-btn"),
  destTrigger: document.getElementById("dest-trigger"),
  destPicker: document.getElementById("dest-picker"),
  folderSummary: document.getElementById("folder-summary"),
  targetLabel: document.getElementById("target-label"),
  refreshTargetsBtn: document.getElementById("refresh-targets-btn"),
  localGroup: document.getElementById("local-group"),
  localHead: document.getElementById("local-head"),
  localPills: document.getElementById("local-pills"),
  connectionGroup: document.getElementById("connection-group"),
  connectionPills: document.getElementById("connection-pills"),
  bucketGroup: document.getElementById("bucket-group"),
  bucketHead: document.getElementById("bucket-head"),
  bucketPills: document.getElementById("bucket-pills"),
  folderList: document.getElementById("folder-list"),
  customFolderForm: document.getElementById("custom-folder-form"),
  folderInput: document.getElementById("folder-input"),
  connectionNote: document.getElementById("connection-note"),
  connectionNoteText: document.getElementById("connection-note-text"),
  retryBtn: document.getElementById("retry-btn"),
  pairCard: document.getElementById("pair-card"),
  pairForm: document.getElementById("pair-form"),
  pairCode: document.getElementById("pair-code"),
  pairBtn: document.getElementById("pair-btn"),
  cancelPairBtn: document.getElementById("cancel-pair-btn"),
  pairMessage: document.getElementById("pair-message"),
  forgetPairBtn: document.getElementById("forget-pair-btn"),
  footerHint: document.getElementById("footer-hint"),
  fontConsentModal: document.getElementById("font-consent-modal"),
  fontConsentDesc: document.getElementById("font-consent-desc"),
  fontAgreeBtn: document.getElementById("font-agree-btn"),
  fontDeclineBtn: document.getElementById("font-decline-btn"),
  toast: document.getElementById("popup-toast"),
};

let pairing = null;
let selectedTarget = null;
let defaultTarget = null;
let connections = [];
let localSpaces = [];
let availableFolders = [];
let fontSyncConsent = null; // null | "granted" | "declined"
let desktopFonts = { ...DEFAULT_FONTS };
let verifying = false;
let pairingBusy = false;
let editingPairing = false;
let pickerOpen = false;
let toastTimer = null;
let folderLoadSeq = 0;
let lastRenderedPillsSig = "";

let opticalFontSeq = 0;

function syncPopupOpticalMetrics() {
  const root = document.documentElement;
  const rootStyle = root.style;
  const shouldMeasure =
    fontSyncConsent === "granted" && needsOpticalAlignment(desktopFonts.ui);
  const computedFamily = shouldMeasure ? getComputedStyle(root).fontFamily : "";
  const vars = buildOpticalFontVars(
    shouldMeasure ? measureFontOpticalOffset(computedFamily) : 0,
  );
  if (vars.adjusted) {
    root.dataset.opticalFont = "adjusted";
  } else {
    delete root.dataset.opticalFont;
  }
  rootStyle.setProperty("--l2-icon-optical-y", vars.iconY);
  rootStyle.setProperty("--l2-pill-pad-t", vars.pillPadT);
  rootStyle.setProperty("--l2-pill-pad-b", vars.pillPadB);
  rootStyle.setProperty("--l2-pill-shift-y", vars.pillShiftY);
}

function applyPopupFonts() {
  const rootStyle = document.documentElement.style;
  if (fontSyncConsent === "granted") {
    rootStyle.setProperty("--font", resolveFontFamily("ui", desktopFonts.ui));
    rootStyle.setProperty("--mono", resolveFontFamily("mono", desktopFonts.mono));
  } else {
    rootStyle.removeProperty("--font");
    rootStyle.removeProperty("--mono");
  }
  const seq = ++opticalFontSeq;
  syncPopupOpticalMetrics();
  void document.fonts?.ready.then(() => {
    if (seq === opticalFontSeq) syncPopupOpticalMetrics();
  });
}

function updateFontConsentModal() {
  if (!pairing || editingPairing || fontSyncConsent !== null) {
    els.fontConsentModal.hidden = true;
    return;
  }
  const uiName = fontDisplayName("ui", desktopFonts.ui);
  const monoName = fontDisplayName("mono", desktopFonts.mono);
  if (desktopFonts.ui !== DEFAULT_FONTS.ui && desktopFonts.ui !== "system") {
    els.fontConsentDesc.textContent = `检测到本机 LinkR2 正在使用「${uiName}」，是否同步到插件界面与网页浮层？`;
  } else if (desktopFonts.mono !== DEFAULT_FONTS.mono) {
    els.fontConsentDesc.textContent = `检测到本机 LinkR2 正在使用「${monoName}」等宽字体，是否同步到插件界面与网页浮层？`;
  } else {
    els.fontConsentDesc.textContent =
      "是否将本机 LinkR2 桌面端的字体设置同步到插件界面与网页浮层？";
  }
  els.fontConsentModal.hidden = false;
}

function saveSyncUiCache() {
  try {
    if (!pairing) {
      localStorage.removeItem(SYNC_UI_CACHE_KEY);
      return;
    }
    // Store only non-secret UI display metadata so subsequent opens paint with 0ms delay and zero jump.
    const snapshot = {
      paired: true,
      selectedTarget: selectedTarget || null,
      defaultTarget: defaultTarget || null,
      fallbackTarget: {
        bucket: pairing.bucket || "",
        directory: pairing.directory || "",
      },
      connections,
      localSpaces,
      availableFolders,
      fontSyncConsent,
      desktopFonts,
    };
    localStorage.setItem(SYNC_UI_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota / disabled localStorage.
  }
}

function readSyncUiCache() {
  try {
    const raw = localStorage.getItem(SYNC_UI_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function makeSvg(size, paths, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.85");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const def of paths) {
    const el = document.createElementNS(SVG_NS, def.tag);
    for (const [k, v] of Object.entries(def.attrs)) {
      el.setAttribute(k, v);
    }
    svg.append(el);
  }
  return svg;
}

let siteRequest = 0;
function syncCaptureActions() {
  const paused = !els.siteSetting.hidden && !els.siteEnabled.checked;
  const locked = els.statusPill.dataset.state === "locked";
  els.areaShotBtn.disabled = paused || locked;
  els.visibleShotBtn.disabled = paused || locked;
  if (pairing) els.footerHint.textContent = paused ? "此站点已暂停采集" : QUICK_CAPTURE_HINT;
}

async function loadSiteSetting() {
  const request = ++siteRequest;
  try {
    const [[tab], blocked] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      readDisabledHosts(),
    ]);
    if (request !== siteRequest) return;
    const host = captureHost(tab?.url);
    els.siteHost.textContent = host;
    els.siteSetting.hidden = !host;
    els.siteEnabled.checked = !!host && !blocked.has(host);
    els.siteEnabled.disabled = !host;
    syncCaptureActions();
  } catch {
    if (request === siteRequest) els.siteSetting.hidden = true;
  }
}

async function changeSiteSetting() {
  const host = els.siteHost.textContent;
  if (!host) return;
  const next = els.siteEnabled.checked;
  els.siteEnabled.disabled = true;
  syncCaptureActions();
  try {
    const blocked = await readDisabledHosts();
    if (next) blocked.delete(host);
    else blocked.add(host);
    await chrome.storage.local.set({ [DISABLED_SITES]: [...blocked] });
  } catch {
    showToast("未能保存站点偏好，请重试。");
  } finally {
    await loadSiteSetting();
  }
}

function setStatus(text, state = "") {
  if (els.statusText.textContent !== text) {
    els.statusText.textContent = text;
  }
  if (state) {
    if (els.statusPill.dataset.state !== state) {
      els.statusPill.dataset.state = state;
    }
  } else {
    delete els.statusPill.dataset.state;
  }
  syncCaptureActions();
}

function setPickerOpen(open) {
  pickerOpen = open;
  els.destPicker.hidden = !open;
  els.destTrigger.setAttribute("aria-expanded", String(open));
}

function triggerLogoLock() {
  if (!els.brandLogo) return;
  els.brandLogo.classList.remove("is-celebrating");
  void els.brandLogo.offsetWidth;
  els.brandLogo.classList.add("is-celebrating");
}

function triggerFormShake() {
  els.pairForm.classList.remove("is-shaking");
  void els.pairForm.offsetWidth;
  els.pairForm.classList.add("is-shaking");
}

function setPairMessage(text = "", tone = "error") {
  els.pairMessage.textContent = text;
  els.pairMessage.dataset.tone = tone;
  els.pairMessage.hidden = !text;
}

function hideConnectionNote() {
  els.connectionNote.hidden = true;
  els.connectionNoteText.textContent = "";
}

function showConnectionNote(text) {
  els.connectionNoteText.textContent = text;
  els.connectionNote.hidden = false;
}

function setPairingBusy(busy) {
  pairingBusy = busy;
  els.pairBtn.disabled = busy;
  els.pairCode.disabled = busy;
  els.pairBtn.textContent = busy ? "连接中…" : "连接";
}

function activeTarget() {
  if (isLocalTarget(selectedTarget) && selectedTarget.spaceId) {
    return selectedTarget;
  }
  if (selectedTarget?.bucket) return selectedTarget;
  if (defaultTarget?.bucket) return defaultTarget;
  if (pairing?.bucket) return pairing;
  const firstLocal = localSpaces.find((s) => s?.id && s?.exists !== false);
  if (firstLocal) {
    return {
      targetKind: "local",
      spaceId: firstLocal.id,
      spaceName: firstLocal.name,
      directory: "",
    };
  }
  return pairing || { targetKind: "r2", connectionId: "", bucket: "", directory: "" };
}

function syncTargetSummary() {
  const current = activeTarget();
  els.targetLabel.textContent = pairingTargetLabel(current);
  const cleanDir = String(current.directory || "").replace(/^\/+|\/+$/g, "");
  if (els.folderSummary) {
    els.folderSummary.textContent = cleanDir || "根目录";
  }
  if (document.activeElement !== els.folderInput) {
    els.folderInput.value = cleanDir;
  }
  renderFolderList();
}

const QUICK_CAPTURE_HINT = /mac/i.test(navigator.platform || navigator.userAgent)
  ? "拖拽 · Option+右键 · 截图"
  : "拖拽 · Alt+右键 · 截图";

function renderPaired() {
  editingPairing = false;
  els.pairedCard.hidden = false;
  els.shotActions.hidden = false;
  els.pairCard.hidden = true;
  els.changePairBtn.hidden = false;
  els.forgetPairBtn.hidden = false;
  syncCaptureActions();
  syncTargetSummary();
}

function showPairForm() {
  editingPairing = true;
  setPickerOpen(false);
  els.pairedCard.hidden = true;
  els.shotActions.hidden = true;
  els.pairCard.hidden = false;
  els.changePairBtn.hidden = true;
  els.cancelPairBtn.hidden = !pairing;
  els.forgetPairBtn.hidden = !pairing;
  setPairMessage();
  els.pairCode.focus();
}

function showUnpairedForm() {
  pairing = null;
  selectedTarget = null;
  defaultTarget = null;
  connections = [];
  localSpaces = [];
  availableFolders = [];
  lastRenderedPillsSig = "";
  editingPairing = true;
  setPickerOpen(false);
  els.pairedCard.hidden = true;
  els.shotActions.hidden = true;
  els.pairCard.hidden = false;
  els.changePairBtn.hidden = true;
  els.cancelPairBtn.hidden = true;
  els.forgetPairBtn.hidden = true;
  els.footerHint.textContent = "未连接本机 LinkR2";
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.dataset.show = "true";
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.dataset.show = "false";
  }, 1800);
}

function makeChoicePill({ label, checked, onClick, isLocal = false }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = isLocal ? "choice-pill is-local" : "choice-pill";
  btn.setAttribute("role", "radio");
  btn.setAttribute("aria-checked", String(checked));
  if (checked) {
    btn.append(
      makeSvg(
        12,
        [{ tag: "path", attrs: { d: "M5 13l4 4L19 7" } }],
        isLocal ? "choice-pill-icon" : "",
      ),
    );
  } else if (isLocal) {
    btn.append(
      makeSvg(
        12,
        [
          {
            tag: "path",
            attrs: {
              d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
            },
          },
        ],
        "choice-pill-icon",
      ),
    );
  }
  const span = document.createElement("span");
  span.className = "choice-pill-text";
  span.textContent = label;
  btn.append(span);
  btn.addEventListener("click", onClick);
  return btn;
}

function makeFolderOption({ label, value, isRoot, selected }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "folder-option";
  btn.setAttribute("role", "option");
  btn.setAttribute("aria-selected", String(selected));

  const iconSpan = document.createElement("span");
  iconSpan.className = "folder-option-icon";
  iconSpan.append(
    isRoot
      ? makeSvg(14, [
          { tag: "path", attrs: { d: "m3 10 9-7 9 7" } },
          { tag: "path", attrs: { d: "M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9" } },
        ])
      : makeSvg(14, [
          { tag: "path", attrs: { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" } },
        ]),
  );

  const nameSpan = document.createElement("span");
  nameSpan.className = "folder-option-name";
  nameSpan.textContent = label;

  const checkSpan = makeSvg(
    14,
    [{ tag: "path", attrs: { d: "M5 13l4 4L19 7" } }],
    "folder-option-check",
  );

  btn.append(iconSpan, nameSpan, checkSpan);
  btn.addEventListener("click", () => {
    void commitSelectedTarget({ ...activeTarget(), directory: value }).then(() => {
      setPickerOpen(false);
    });
  });
  return btn;
}

function renderFolderList() {
  const currentDir = normalizeDirectory(activeTarget().directory);
  const dirs = Array.from(
    new Set(
      [
        ...availableFolders.map((dir) => normalizeDirectory(dir)),
        currentDir,
      ].filter(Boolean),
    ),
  );

  const items = [
    makeFolderOption({
      label: "根目录",
      value: "",
      isRoot: true,
      selected: currentDir === "",
    }),
  ];
  for (const dir of dirs) {
    items.push(
      makeFolderOption({
        label: dir.replace(/\/+$/, ""),
        value: dir,
        isRoot: false,
        selected: currentDir === dir,
      }),
    );
  }
  els.folderList.replaceChildren(...items);
}

async function loadFoldersForCurrentBucket() {
  const current = activeTarget();
  const isLocal = isLocalTarget(current);
  if (!pairing || (isLocal ? !current.spaceId : !current.bucket)) {
    availableFolders = [];
    renderFolderList();
    return;
  }
  const seq = ++folderLoadSeq;
  try {
    const folders = await listFolders(
      pairing,
      isLocal
        ? { targetKind: "local", spaceId: current.spaceId, prefix: "" }
        : {
            targetKind: "r2",
            connectionId: current.connectionId || "",
            bucket: current.bucket,
            prefix: "",
          },
    );
    if (seq !== folderLoadSeq) return;
    availableFolders = folders;
    renderFolderList();
    saveSyncUiCache();
  } catch {
    if (seq !== folderLoadSeq) return;
    availableFolders = [];
    renderFolderList();
  }
}

function renderPickers({ force = false } = {}) {
  const current = activeTarget();
  const localActive = isLocalTarget(current);
  const visibleLocalSpaces = localSpaces.filter(
    (item) => item?.id && item?.name && item.exists !== false,
  );
  const hasLocalSpaces = visibleLocalSpaces.length > 0;
  const activeLocalId = localActive ? String(current.spaceId || "") : "";

  const hasMultipleConnections = connections.length > 1;
  const conn =
    connections.find((c) => c.id === current.connectionId) ||
    connections[0] ||
    null;

  const buckets = conn?.buckets || [];
  const bucketOptions = [...buckets];
  if (
    !localActive &&
    current.bucket &&
    !bucketOptions.some((b) => b.name === current.bucket)
  ) {
    bucketOptions.unshift({ name: current.bucket, label: current.bucket });
  }
  const activeBucketName = localActive
    ? ""
    : current.bucket || bucketOptions[0]?.name || "";
  const showBucketGroup = bucketOptions.length > 0 || !hasLocalSpaces;

  // Skip DOM replacement if identical to already-rendered pills (prevents layout jitter).
  const sig = JSON.stringify({
    locals: visibleLocalSpaces.map((s) => s.id + "|" + s.name),
    activeLocalId,
    conns: hasMultipleConnections ? connections.map((c) => c.id + c.name) : [],
    activeConn: conn?.id || "",
    buckets: bucketOptions.map((b) => b.name + "|" + (b.label || "")),
    activeBucketName,
    showBucketGroup,
  });
  if (!force && sig === lastRenderedPillsSig) {
    syncTargetSummary();
    return;
  }
  lastRenderedPillsSig = sig;

  els.localGroup.hidden = !hasLocalSpaces;
  if (hasLocalSpaces) {
    els.localPills.replaceChildren(
      ...visibleLocalSpaces.map((item) =>
        makeChoicePill({
          label: item.name,
          isLocal: true,
          checked: localActive && item.id === activeLocalId,
          onClick: () => {
            if (localActive && item.id === current.spaceId) return;
            void commitSelectedTarget(
              {
                targetKind: "local",
                spaceId: item.id,
                spaceName: item.name,
                directory: "",
              },
              { reloadFolders: true },
            ).then(() => renderPickers({ force: true }));
          },
        }),
      ),
    );
  }

  // Keep refresh button visible on whichever top destination header is shown.
  const refreshHost = hasLocalSpaces ? els.localHead : els.bucketHead;
  if (refreshHost && els.refreshTargetsBtn.parentElement !== refreshHost) {
    refreshHost.append(els.refreshTargetsBtn);
  }

  els.connectionGroup.hidden = !hasMultipleConnections;
  if (hasMultipleConnections) {
    els.connectionPills.replaceChildren(
      ...connections.map((item) =>
        makeChoicePill({
          label: item.name,
          checked: !localActive && (conn ? item.id === conn.id : false),
          onClick: () => {
            const nextBucket = item.buckets?.[0]?.name || "";
            void commitSelectedTarget(
              {
                targetKind: "r2",
                connectionId: item.id,
                bucket: nextBucket,
                directory: "",
              },
              { reloadFolders: true },
            ).then(() => renderPickers({ force: true }));
          },
        }),
      ),
    );
  }

  els.bucketGroup.hidden = !showBucketGroup;
  if (bucketOptions.length === 0) {
    const empty = document.createElement("span");
    empty.className = "choice-pill-empty";
    empty.textContent = "暂无可用存储桶";
    els.bucketPills.replaceChildren(empty);
  } else {
    els.bucketPills.replaceChildren(
      ...bucketOptions.map((item) =>
        makeChoicePill({
          label: item.label || item.name,
          checked: !localActive && item.name === activeBucketName,
          onClick: () => {
            if (!localActive && item.name === current.bucket) return;
            void commitSelectedTarget(
              {
                targetKind: "r2",
                connectionId: conn?.id || current.connectionId || "",
                bucket: item.name,
                directory: "",
              },
              { reloadFolders: true },
            ).then(() => renderPickers({ force: true }));
          },
        }),
      ),
    );
  }

  syncTargetSummary();
}

async function commitSelectedTarget(next, { reloadFolders = false } = {}) {
  const normalized = isLocalTarget(next)
    ? {
        targetKind: "local",
        spaceId: String(next?.spaceId || ""),
        spaceName: String(next?.spaceName || next?.label || ""),
        directory: normalizeDirectory(next?.directory || ""),
      }
    : {
        targetKind: "r2",
        connectionId: String(next?.connectionId || ""),
        bucket: String(next?.bucket || ""),
        directory: normalizeDirectory(next?.directory || ""),
      };
  selectedTarget = normalized;
  await chrome.storage.local.set({ [TARGET_KEY]: normalized });
  syncTargetSummary();
  saveSyncUiCache();
  if (reloadFolders) {
    await loadFoldersForCurrentBucket();
  }
}

async function loadTargets({ spin = false } = {}) {
  if (!pairing) return;
  if (spin) els.refreshTargetsBtn.classList.add("is-spinning");
  try {
    const data = await listTargets(pairing);
    defaultTarget = data.defaultTarget;
    connections = data.connections;
    localSpaces = data.localSpaces || [];
    const updates = {
      [TARGETS_CACHE_KEY]: {
        updatedAt: Date.now(),
        defaultTarget,
        connections,
        localSpaces,
      },
    };
    if (data.fonts) {
      desktopFonts = normalizeFonts(data.fonts);
      updates[DESKTOP_FONTS_KEY] = desktopFonts;
      applyPopupFonts();
      if (fontSyncConsent === null && !els.fontConsentModal.hidden) {
        updateFontConsentModal();
      }
    }
    await chrome.storage.local.set(updates);

    let storedValid = false;
    if (isLocalTarget(selectedTarget) && selectedTarget.spaceId) {
      const matched = localSpaces.find(
        (s) => s.id === selectedTarget.spaceId && s.exists !== false,
      );
      if (matched) {
        storedValid = true;
        if (selectedTarget.spaceName !== matched.name) {
          selectedTarget = { ...selectedTarget, spaceName: matched.name };
          await chrome.storage.local.set({ [TARGET_KEY]: selectedTarget });
        }
      }
    } else if (selectedTarget?.bucket) {
      storedValid = connections.some(
        (c) =>
          (!selectedTarget.connectionId || c.id === selectedTarget.connectionId) &&
          (c.buckets.length === 0 ||
            c.buckets.some((b) => b.name === selectedTarget.bucket)),
      );
    }

    if (!storedValid) {
      const firstConn =
        connections.find((c) => c.id === defaultTarget.connectionId) ||
        connections[0];
      const fallbackBucket =
        defaultTarget.bucket || firstConn?.buckets?.[0]?.name || "";
      const firstLocal = localSpaces.find((s) => s?.id && s?.exists !== false);
      if (fallbackBucket) {
        selectedTarget = {
          targetKind: "r2",
          connectionId: firstConn?.id || defaultTarget.connectionId || "",
          bucket: fallbackBucket,
          directory: normalizeDirectory(defaultTarget.directory || ""),
        };
        await chrome.storage.local.set({ [TARGET_KEY]: selectedTarget });
      } else if (firstLocal) {
        selectedTarget = {
          targetKind: "local",
          spaceId: firstLocal.id,
          spaceName: firstLocal.name,
          directory: "",
        };
        await chrome.storage.local.set({ [TARGET_KEY]: selectedTarget });
      }
    }
    renderPickers();
    saveSyncUiCache();
    await loadFoldersForCurrentBucket();
  } catch {
    renderPickers();
  } finally {
    els.refreshTargetsBtn.classList.remove("is-spinning");
  }
}

async function verifyPairing({ quiet = false } = {}) {
  if (!pairing || verifying) return;
  const current = pairing;
  verifying = true;
  if (!quiet) {
    setStatus("连接中", "checking");
  }
  try {
    const target = await checkTarget(current);
    if (pairing !== current) return;
    await setCaptureLocked(false);
    hideConnectionNote();
    const changed =
      pairing.bucket !== target.bucket || pairing.directory !== target.directory;
    if (changed) {
      pairing = {
        ...pairing,
        bucket: target.bucket,
        directory: target.directory,
      };
      await chrome.storage.local.set({ [PAIRING_KEY]: pairing });
    }
    if (target.fonts) {
      desktopFonts = normalizeFonts(target.fonts);
      await chrome.storage.local.set({ [DESKTOP_FONTS_KEY]: desktopFonts });
      applyPopupFonts();
    }
    if (!editingPairing) {
      renderPaired();
      if (fontSyncConsent === null) {
        updateFontConsentModal();
      }
    } else {
      syncTargetSummary();
    }
    setStatus("已连接", "ok");
    saveSyncUiCache();
    void loadTargets();
  } catch (cause) {
    if (pairing !== current) return;
    if (cause instanceof PairingExpiredError) {
      pairing = null;
      await chrome.storage.local.remove([
        PAIRING_KEY,
        TARGET_KEY,
        TARGETS_CACHE_KEY,
      ]);
      saveSyncUiCache();
      showUnpairedForm();
      setPairMessage(cause.message, "error");
      setStatus("未连接");
    } else if (cause instanceof VaultLockedError) {
      await setCaptureLocked(true);
      setStatus("已锁定", "locked");
      showConnectionNote("LinkR2 已锁定，解锁后自动恢复。");
    } else {
      setStatus("未运行", "error");
      showConnectionNote(
        cause?.message || "暂时无法连接 LinkR2，请确认桌面应用已打开。",
      );
    }
  } finally {
    verifying = false;
  }
}

async function submitPairing(event) {
  event.preventDefault();
  if (pairingBusy) return;
  let parsed;
  try {
    parsed = parsePairingCode(els.pairCode.value);
  } catch (cause) {
    setPairMessage(cause.message, "error");
    triggerFormShake();
    els.pairCode.focus();
    return;
  }
  setPairingBusy(true);
  setPairMessage();
  try {
    const target = await checkTarget(parsed);
    pairing = {
      ...parsed,
      bucket: target.bucket,
      directory: target.directory,
      connectedAt: Date.now(),
    };
    selectedTarget = null;
    if (target.fonts) {
      desktopFonts = normalizeFonts(target.fonts);
    }
    const storeUpdates = { [PAIRING_KEY]: pairing };
    if (target.fonts) storeUpdates[DESKTOP_FONTS_KEY] = desktopFonts;
    await chrome.storage.local.set(storeUpdates);
    await setCaptureLocked(false);
    await chrome.storage.local.remove(TARGET_KEY);
    applyPopupFonts();
    renderPaired();
    setStatus("已连接", "ok");
    triggerLogoLock();
    hideConnectionNote();
    els.pairCode.value = "";
    saveSyncUiCache();
    if (fontSyncConsent === null) {
      updateFontConsentModal();
    }
    void loadTargets();
  } catch (cause) {
    setPairMessage(
      cause?.message || "连接失败，请检查配对码和 LinkR2 是否正在运行。",
      "error",
    );
    triggerFormShake();
  } finally {
    setPairingBusy(false);
  }
}

async function forgetPairing() {
  await chrome.storage.local.remove([
    PAIRING_KEY,
    TARGET_KEY,
    TARGETS_CACHE_KEY,
    FONT_CONSENT_KEY,
    DESKTOP_FONTS_KEY,
  ]);
  await chrome.storage.session.remove(PAIRING_KEY);
  pairing = null;
  fontSyncConsent = null;
  desktopFonts = { ...DEFAULT_FONTS };
  els.fontConsentModal.hidden = true;
  applyPopupFonts();
  saveSyncUiCache();
  showUnpairedForm();
  setPairMessage("已断开本机配对，可随时重新粘贴配对码连接。", "warn");
  setStatus("未连接");
}

function wireEvents() {
  els.siteEnabled.addEventListener("change", () => void changeSiteSetting());
  chrome.tabs.onActivated.addListener(() => void loadSiteSetting());
  els.pairForm.addEventListener("submit", (event) => void submitPairing(event));
  els.pairCode.addEventListener("input", () => setPairMessage());
  els.changePairBtn.addEventListener("click", showPairForm);
  els.cancelPairBtn.addEventListener("click", () => {
    setPairMessage();
    if (pairing) renderPaired();
    else showUnpairedForm();
  });
  els.forgetPairBtn.addEventListener("click", () => void forgetPairing());
  els.retryBtn.addEventListener("click", () => void verifyPairing());
  els.refreshTargetsBtn.addEventListener(
    "click",
    () => void loadTargets({ spin: true }),
  );

  els.destTrigger.addEventListener("click", () => {
    setPickerOpen(!pickerOpen);
  });

  els.fontAgreeBtn.addEventListener("click", () => {
    void (async () => {
      fontSyncConsent = "granted";
      els.fontConsentModal.hidden = true;
      applyPopupFonts();
      saveSyncUiCache();
      await chrome.storage.local.set({
        [FONT_CONSENT_KEY]: "granted",
        [DESKTOP_FONTS_KEY]: desktopFonts,
      });
      showToast("已开启 LinkR2 字体同步");
    })();
  });

  els.fontDeclineBtn.addEventListener("click", () => {
    void (async () => {
      fontSyncConsent = "declined";
      els.fontConsentModal.hidden = true;
      applyPopupFonts();
      saveSyncUiCache();
      await chrome.storage.local.set({ [FONT_CONSENT_KEY]: "declined" });
    })();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.fontConsentModal.hidden) {
      els.fontConsentModal.hidden = true;
    }
  });

  els.areaShotBtn.addEventListener("click", () => {
    if (!pairing) return;
    els.areaShotBtn.disabled = true;
    void (async () => {
      try {
        const res = await chrome.runtime.sendMessage({
          type: "START_AREA_CAPTURE_ACTIVE_TAB",
        });
        if (!res?.ok) {
          showToast(res?.error || "当前页面不支持框选截图");
          return;
        }
        window.close();
      } catch {
        showToast("当前页面不支持框选截图");
      } finally {
        syncCaptureActions();
      }
    })();
  });

  els.visibleShotBtn.addEventListener("click", () => {
    if (!pairing) return;
    els.visibleShotBtn.disabled = true;
    const labelSpan = els.visibleShotBtn.querySelector("span");
    const prevText = labelSpan?.textContent || "截取可见页";
    if (labelSpan) labelSpan.textContent = "截图中…";
    void (async () => {
      try {
        const res = await chrome.runtime.sendMessage({
          type: "CAPTURE_VISIBLE_TAB",
        });
        if (!res?.ok) {
          showToast(res?.error || "当前页面不支持截图");
          return;
        }
        showToast(res.result?.savedLocal ? "页面截图已保存到本地" : "页面截图已上传");
      } catch {
        showToast("当前页面不支持截图");
      } finally {
        syncCaptureActions();
        if (labelSpan) labelSpan.textContent = prevText;
      }
    })();
  });

  els.customFolderForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const current = activeTarget();
    const nextDir = normalizeDirectory(els.folderInput.value);
    void commitSelectedTarget({ ...current, directory: nextDir }).then(() => {
      setPickerOpen(false);
      showToast(
        nextDir ? `已切换到 ${nextDir.replace(/\/+$/, "")}` : "已切换到根目录",
      );
    });
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[DISABLED_SITES]) void loadSiteSetting();
    if (areaName === "local" && changes[PAIRING_KEY]) {
      const next = changes[PAIRING_KEY].newValue || null;
      if (JSON.stringify(next) !== JSON.stringify(pairing)) {
        pairing = next;
        if (pairing) {
          renderPaired();
          void verifyPairing({ quiet: true });
        } else {
          saveSyncUiCache();
          showUnpairedForm();
          setStatus("未连接");
        }
      }
    }
  });
}

function hydrateSynchronouslyBeforeFirstPaint() {
  const cached = readSyncUiCache();
  if (cached?.paired) {
    pairing = {
      bucket: cached.fallbackTarget?.bucket || "",
      directory: cached.fallbackTarget?.directory || "",
    };
    selectedTarget = cached.selectedTarget || null;
    defaultTarget = cached.defaultTarget || null;
    connections = Array.isArray(cached.connections) ? cached.connections : [];
    localSpaces = Array.isArray(cached.localSpaces) ? cached.localSpaces : [];
    availableFolders = Array.isArray(cached.availableFolders)
      ? cached.availableFolders
      : [];
    fontSyncConsent =
      cached.fontSyncConsent === "granted" || cached.fontSyncConsent === "declined"
        ? cached.fontSyncConsent
        : null;
    desktopFonts = cached.desktopFonts
      ? normalizeFonts(cached.desktopFonts)
      : { ...DEFAULT_FONTS };
    applyPopupFonts();
    renderPaired();
    renderPickers();
    setStatus("已连接", "ok");
    return true;
  }
  applyPopupFonts();
  showUnpairedForm();
  setStatus("未连接");
  return false;
}

async function init() {
  wireEvents();
  // Synchronous frame-0 paint prevents Chrome popup height/content jump on open.
  const hadSyncCache = hydrateSynchronouslyBeforeFirstPaint();
  void loadSiteSetting();

  const [local, session] = await Promise.all([
    chrome.storage.local.get([
      PAIRING_KEY,
      TARGET_KEY,
      TARGETS_CACHE_KEY,
      FONT_CONSENT_KEY,
      DESKTOP_FONTS_KEY,
    ]),
    chrome.storage.session.get(PAIRING_KEY),
  ]);
  const storedPairing = local[PAIRING_KEY] || session[PAIRING_KEY] || null;
  if (!local[PAIRING_KEY] && session[PAIRING_KEY]) {
    await chrome.storage.local.set({ [PAIRING_KEY]: session[PAIRING_KEY] });
    await chrome.storage.session.remove(PAIRING_KEY);
  }

  pairing = storedPairing;
  selectedTarget = local[TARGET_KEY] || null;
  fontSyncConsent =
    local[FONT_CONSENT_KEY] === "granted" || local[FONT_CONSENT_KEY] === "declined"
      ? local[FONT_CONSENT_KEY]
      : null;
  if (local[DESKTOP_FONTS_KEY]) {
    desktopFonts = normalizeFonts(local[DESKTOP_FONTS_KEY]);
  }
  applyPopupFonts();
  const cachedTargets = local[TARGETS_CACHE_KEY];
  if (cachedTargets && typeof cachedTargets === "object") {
    if (cachedTargets.defaultTarget) defaultTarget = cachedTargets.defaultTarget;
    if (Array.isArray(cachedTargets.connections)) {
      connections = cachedTargets.connections;
    }
    if (Array.isArray(cachedTargets.localSpaces)) {
      localSpaces = cachedTargets.localSpaces;
    }
  }

  if (pairing) {
    renderPaired();
    renderPickers();
    saveSyncUiCache();
    if (!hadSyncCache) {
      setStatus("连接中", "checking");
    }
    void verifyPairing({ quiet: hadSyncCache });
  } else {
    saveSyncUiCache();
    showUnpairedForm();
    setStatus("未连接");
  }
}

void init();
