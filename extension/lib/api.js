import { normalizeFonts } from "./fonts.js";
import { buildHdCandidates } from "./hd-url.js";

const PAIRING_PATTERN = /^(\d{1,5}):([a-fA-F0-9]{64})$/;

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export class PairingExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = "PairingExpiredError";
  }
}

export class VaultLockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "VaultLockedError";
  }
}

export function parsePairingCode(input) {
  const match = String(input ?? "")
    .trim()
    .match(PAIRING_PATTERN);
  if (!match) {
    throw new Error("配对码格式不正确。请从 LinkR2 偏好设置复制完整配对码。");
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("配对码里的端口无效，请重新生成配对码。");
  }
  return { port, token: match[2].toLowerCase() };
}

export function apiBase(pairing) {
  return `http://127.0.0.1:${pairing.port}`;
}

export function normalizeDirectory(raw) {
  const trimmed = String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
  return trimmed ? `${trimmed}/` : "";
}

export function isLocalTarget(target) {
  return Boolean(
    target &&
      typeof target === "object" &&
      (target.targetKind === "local" || (!target.bucket && target.spaceId)),
  );
}

export function pairingTargetLabel(target) {
  const directory = String(target?.directory || "").replace(/^\/+|\/+$/g, "");
  if (isLocalTarget(target)) {
    const name = String(
      target?.spaceName || target?.label || target?.spaceId || "",
    );
    if (!name) return "未选择本地空间";
    return directory ? `本地 · ${name} / ${directory}` : `本地 · ${name} / 根目录`;
  }
  const bucket = String(target?.bucket || "");
  if (!bucket) return "未选择存储桶";
  return directory ? `${bucket} / ${directory}` : `${bucket} / 根目录`;
}

export const MAX_DROP_SLOTS = 6;

export function buildDropSlots(
  connections,
  selectedTarget,
  fallbackPairing,
  localSpaces = [],
) {
  const resolveActive = (candidate) => {
    if (!candidate || typeof candidate !== "object") return null;
    if (isLocalTarget(candidate) && candidate.spaceId) {
      return {
        targetKind: "local",
        spaceId: String(candidate.spaceId),
        spaceName: String(candidate.spaceName || candidate.label || ""),
        connectionId: "",
        bucket: "",
        directory: normalizeDirectory(candidate.directory || ""),
      };
    }
    if (candidate.bucket) {
      return {
        targetKind: "r2",
        spaceId: "",
        spaceName: "",
        connectionId: String(candidate.connectionId || ""),
        bucket: String(candidate.bucket || ""),
        directory: normalizeDirectory(candidate.directory || ""),
      };
    }
    return null;
  };

  const active = resolveActive(selectedTarget) || resolveActive(fallbackPairing);

  const localList = Array.isArray(localSpaces) ? localSpaces : [];
  const localSlots = [];
  const seenLocal = new Set();
  for (const item of localList) {
    const spaceId = String(item?.id || "");
    const spaceName = String(item?.name || "");
    if (!spaceId || !spaceName || item?.exists === false) continue;
    if (seenLocal.has(spaceId)) continue;
    seenLocal.add(spaceId);
    const isDefault = Boolean(
      active && active.targetKind === "local" && active.spaceId === spaceId,
    );
    localSlots.push({
      targetKind: "local",
      spaceId,
      spaceName,
      connectionId: "",
      connectionName: "",
      bucket: "",
      label: spaceName,
      directory: isDefault ? active.directory : "",
      isDefault,
    });
  }
  if (
    active?.targetKind === "local" &&
    active.spaceId &&
    !localSlots.some((slot) => slot.isDefault)
  ) {
    localSlots.unshift({
      targetKind: "local",
      spaceId: active.spaceId,
      spaceName: active.spaceName || active.spaceId,
      connectionId: "",
      connectionName: "",
      bucket: "",
      label: active.spaceName || active.spaceId,
      directory: active.directory,
      isDefault: true,
    });
  }

  const list = Array.isArray(connections) ? connections : [];
  const rawR2Slots = [];
  const seen = new Set();

  for (const conn of list) {
    const connectionId = String(conn?.id || "");
    const connectionName = String(conn?.name || "");
    const buckets = Array.isArray(conn?.buckets) ? conn.buckets : [];
    for (const item of buckets) {
      const bucket = String(item?.name || "");
      if (!bucket) continue;
      const key = `${connectionId}::${bucket}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const isDefault = Boolean(
        active &&
          active.targetKind === "r2" &&
          active.bucket === bucket &&
          (!active.connectionId ||
            !connectionId ||
            active.connectionId === connectionId),
      );
      rawR2Slots.push({
        targetKind: "r2",
        spaceId: "",
        spaceName: "",
        connectionId,
        connectionName,
        bucket,
        label: String(item?.label || bucket),
        directory: isDefault ? active.directory : "",
        isDefault,
      });
    }
  }

  if (
    active?.targetKind === "r2" &&
    active.bucket &&
    !rawR2Slots.some((slot) => slot.isDefault)
  ) {
    rawR2Slots.unshift({
      targetKind: "r2",
      spaceId: "",
      spaceName: "",
      connectionId: active.connectionId,
      connectionName: "",
      bucket: active.bucket,
      label: active.bucket,
      directory: active.directory,
      isDefault: true,
    });
  }

  const labelCounts = new Map();
  for (const slot of rawR2Slots) {
    labelCounts.set(slot.label, (labelCounts.get(slot.label) || 0) + 1);
  }
  const r2Slots = rawR2Slots.map((slot) => ({
    ...slot,
    label:
      (labelCounts.get(slot.label) || 0) > 1 && slot.connectionName
        ? `${slot.connectionName} · ${slot.label}`
        : slot.label,
  }));

  const combined = [...localSlots, ...r2Slots];
  if (combined.length <= MAX_DROP_SLOTS) return combined;

  const sliceKeepingDefault = (items, limit) => {
    if (items.length <= limit) return items;
    const out = items.slice(0, limit);
    const def = items.find((slot) => slot.isDefault);
    if (def && !out.some((slot) => slot.isDefault) && out.length > 0) {
      out[out.length - 1] = def;
    }
    return out;
  };

  if (localSlots.length > 0 && r2Slots.length > 0) {
    const localCap = Math.min(
      localSlots.length,
      Math.max(1, MAX_DROP_SLOTS - Math.min(r2Slots.length, 3)),
    );
    const r2Cap = Math.max(1, MAX_DROP_SLOTS - localCap);
    return [
      ...sliceKeepingDefault(localSlots, localCap),
      ...sliceKeepingDefault(r2Slots, r2Cap),
    ];
  }
  return sliceKeepingDefault(combined, MAX_DROP_SLOTS);
}

function resolvedFetch(fetchImpl) {
  return fetchImpl || ((input, init) => globalThis.fetch(input, init));
}

async function readPayload(response) {
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

async function requestJson(fetchImpl, url, init, networkMessage) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, credentials: "omit", redirect: "error" });
  } catch (cause) {
    if (cause?.name === "AbortError") throw cause;
    throw new Error(networkMessage, { cause });
  }
  const payload = await readPayload(response);
  if (response.status === 423 || payload.locked === true) {
    throw new VaultLockedError(
      typeof payload.error === "string"
        ? payload.error
        : "LinkR2 已锁定，请先解锁桌面应用。",
    );
  }
  if (response.status === 401) {
    throw new PairingExpiredError(
      typeof payload.error === "string"
        ? payload.error
        : "配对码已失效或已撤销，请在 LinkR2 重新配对。",
    );
  }
  if (!response.ok) {
    throw new ApiError(
      typeof payload.error === "string"
        ? payload.error
        : `请求失败（HTTP ${response.status}）`,
      response.status,
    );
  }
  return payload;
}

export async function checkTarget(pairing, options = {}) {
  const fetchImpl = resolvedFetch(options.fetchImpl);
  const payload = await requestJson(
    fetchImpl,
    `${apiBase(pairing)}/api/capture/status`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${pairing.token}` },
      cache: "no-store",
      signal: options.signal,
    },
    "无法连接 LinkR2。请确认桌面应用已打开。",
  );
  return {
    bucket: String(payload.bucket || ""),
    directory: String(payload.directory || ""),
    fonts: payload.fonts ? normalizeFonts(payload.fonts) : null,
  };
}

export async function listTargets(pairing, options = {}) {
  const fetchImpl = resolvedFetch(options.fetchImpl);
  const payload = await requestJson(
    fetchImpl,
    `${apiBase(pairing)}/api/capture/targets`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${pairing.token}` },
      cache: "no-store",
      signal: options.signal,
    },
    "无法连接 LinkR2。请确认桌面应用已打开。",
  );
  const defaultTarget = payload.defaultTarget || {};
  const connections = Array.isArray(payload.connections)
    ? payload.connections.map((conn) => ({
        id: String(conn?.id || ""),
        name: String(conn?.name || "R2"),
        pinnedBucket: conn?.pinnedBucket ? String(conn.pinnedBucket) : null,
        buckets: Array.isArray(conn?.buckets)
          ? conn.buckets
              .map((b) => ({
                name: String(b?.name || ""),
                label: String(b?.label || b?.name || ""),
              }))
              .filter((b) => b.name)
          : [],
      }))
    : [];
  const localSpaces = Array.isArray(payload.localSpaces)
    ? payload.localSpaces
        .map((space) => ({
          id: String(space?.id || ""),
          name: String(space?.name || ""),
          exists: space?.exists !== false,
        }))
        .filter((space) => space.id && space.name)
    : [];
  return {
    defaultTarget: {
      connectionId: String(defaultTarget.connectionId || ""),
      connectionName: String(defaultTarget.connectionName || ""),
      bucket: String(defaultTarget.bucket || ""),
      directory: String(defaultTarget.directory || ""),
    },
    connections,
    localSpaces,
    fonts: payload.fonts ? normalizeFonts(payload.fonts) : null,
  };
}

export async function listFolders(
  pairing,
  {
    targetKind = "r2",
    spaceId = "",
    connectionId = "",
    bucket = "",
    prefix = "",
  } = {},
  options = {},
) {
  const fetchImpl = resolvedFetch(options.fetchImpl);
  const local = targetKind === "local" || (!bucket && Boolean(spaceId));
  const payload = await requestJson(
    fetchImpl,
    `${apiBase(pairing)}/api/capture/folders`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${pairing.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        local
          ? { targetKind: "local", spaceId, prefix }
          : { targetKind: "r2", connectionId, bucket, prefix },
      ),
      cache: "no-store",
      signal: options.signal,
    },
    "无法读取目录列表。",
  );
  return Array.isArray(payload.folders)
    ? payload.folders.map((item) => String(item || "")).filter(Boolean)
    : [];
}

export async function downloadImage(url, options = {}) {
  const fetchImpl = resolvedFetch(options.fetchImpl);
  if (!/^https?:\/\//i.test(String(url))) {
    throw new Error("不支持的图片地址，请重新采集当前页面。");
  }
  let response;
  try {
    response = await fetchImpl(url, {
      signal: options.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: options.bypassCache ? "reload" : "force-cache",
    });
  } catch (cause) {
    if (cause?.name === "AbortError") throw cause;
    throw new Error("无法下载原图，可能链接已失效或源站阻止访问。", { cause });
  }
  if (!response.ok) {
    throw new Error(`下载原图失败（HTTP ${response.status}）。`);
  }
  const contentType = response.headers.get("content-type") || "";
  if (/^text\/html/i.test(contentType)) {
    throw new Error("图片地址返回了网页，无法上传。");
  }
  if (/^(?:text\/|application\/(?:json|xml|xhtml))/i.test(contentType)) {
    throw new Error("图片地址返回了非图片内容，无法上传。");
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error("下载到的图片为空。");
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error("图片超过 20 MB 上限，未上传。");
  }
  return blob;
}

const HD_PROBE_TIMEOUT_MS = 8_000;

export async function downloadBestImage(url, options = {}) {
  const candidates = buildHdCandidates(url, options.candidates || []);
  if (candidates.length === 0) {
    throw new Error("不支持的图片地址，请重新采集当前页面。");
  }
  const lastIndex = candidates.length - 1;
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const isFallback = i === lastIndex;
    let probeSignal = options.signal;
    if (!isFallback && typeof AbortSignal?.timeout === "function") {
      const timeoutSignal = AbortSignal.timeout(
        options.probeTimeoutMs || HD_PROBE_TIMEOUT_MS,
      );
      probeSignal =
        options.signal && typeof AbortSignal?.any === "function"
          ? AbortSignal.any([options.signal, timeoutSignal])
          : timeoutSignal;
    }
    try {
      const blob = await downloadImage(candidate, {
        ...options,
        signal: probeSignal,
      });
      return {
        blob,
        resolvedUrl: candidate,
        upgradedHd: candidate !== url,
      };
    } catch (cause) {
      if (isFallback) throw cause;
      if (options.signal?.aborted) throw cause;
      // Upgraded HD URL unavailable (e.g. 404/403/timeout); silently fall through.
    }
  }
  throw new Error("无法下载原图，请重新尝试。");
}

export async function uploadImage(pairing, filename, blob, options = {}) {
  const fetchImpl = resolvedFetch(options.fetchImpl);
  const params = new URLSearchParams({ name: filename });
  const target = options.target;
  if (isLocalTarget(target)) {
    params.set("targetKind", "local");
    if (target.spaceId) params.set("spaceId", String(target.spaceId));
    if (target.directory !== undefined) {
      params.set("directory", normalizeDirectory(target.directory));
    }
  } else if (target && typeof target === "object") {
    if (target.connectionId) params.set("connectionId", String(target.connectionId));
    if (target.bucket) params.set("bucket", String(target.bucket));
    if (target.directory !== undefined) {
      params.set("directory", normalizeDirectory(target.directory));
    }
  }
  if (options.pageUrl) {
    params.set("pageUrl", String(options.pageUrl).slice(0, 1024));
  }
  if (options.pageTitle) {
    params.set("pageTitle", String(options.pageTitle).slice(0, 200));
  }
  const url = `${apiBase(pairing)}/api/capture/image?${params.toString()}`;
  const payload = await requestJson(
    fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${pairing.token}`,
        "Content-Type": blob.type || "application/octet-stream",
      },
      body: blob,
      cache: "no-store",
      signal: options.signal,
    },
    "无法连接 LinkR2。请确认桌面应用已打开。",
  );
  if (payload.savedLocal === true) {
    if (typeof payload.key !== "string") {
      throw new Error("LinkR2 返回的结果不完整，请检查桌面应用版本。");
    }
    return {
      savedLocal: true,
      key: payload.key,
      url: "",
      bucket: "",
      spaceId: String(payload.spaceId || target?.spaceId || ""),
      spaceName: String(payload.spaceName || target?.spaceName || ""),
      isPresigned: false,
      formattedLink: "",
    };
  }
  if (typeof payload.url !== "string" || typeof payload.key !== "string") {
    throw new Error("LinkR2 返回的结果不完整，请检查桌面应用版本。");
  }
  return {
    savedLocal: false,
    key: payload.key,
    url: payload.url,
    bucket: String(payload.bucket || target?.bucket || ""),
    spaceId: "",
    spaceName: "",
    isPresigned: Boolean(payload.isPresigned),
    formattedLink: String(payload.formattedLink || payload.url),
  };
}

const AUTO_ALT_PATTERN =
  /^(?:其中包括(?:图片|图像|照片|内容)?|图中包含|图片中?可能?包含|图像可能包含|可能是一?张|这可能包含|这?张?图片?显示|this\s+may\s+contain|image\s+may\s+contain|may\s+be\s+an?\s+image\s+of|pin\s+image|story\s+pin\s+image|photo\s+by)[:：\s]*/i;

const HEX_HASH_PATTERN = /^[a-f0-9]{16,}$/i;
const UUID_OR_HASH_PATTERN = /^(?:[a-f0-9]{16,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;

export function cleanAltLabel(alt) {
  const trimmed = String(alt || "").trim();
  if (!trimmed || AUTO_ALT_PATTERN.test(trimmed) || UUID_OR_HASH_PATTERN.test(trimmed)) {
    return "";
  }
  return trimmed;
}

export function fileNameFor(item, index, mime) {
  let host = "";
  let base = "";
  try {
    const parsed = new URL(item.url);
    host = parsed.hostname.toLowerCase();
    base = decodeURIComponent(
      parsed.pathname.split("/").filter(Boolean).at(-1) || "",
    );
    base = base.replace(/\.[a-z0-9]{1,8}$/i, "");
  } catch {
    base = "";
  }

  const usableAlt = cleanAltLabel(item.alt);
  const shortAlt = usableAlt.length <= 36 ? usableAlt : "";

  let cleanBase = base;
  if (HEX_HASH_PATTERN.test(base) || UUID_OR_HASH_PATTERN.test(base)) {
    const prefix = host.includes("pinimg.") ? "pin" : "img";
    cleanBase = `${prefix}-${base.replace(/-/g, "").slice(0, 8).toLowerCase()}`;
  }

  const raw = shortAlt || cleanBase || `image-${index + 1}`;
  const stem =
    raw
      .replace(/[\\/:*?"<>|#：，,。、；;！!？?'"`()（）[\]【】]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || `image-${index + 1}`;
  const ext =
    mime === "image/png"
      ? "png"
      : mime === "image/webp"
        ? "webp"
        : mime === "image/avif"
          ? "avif"
          : mime === "image/gif"
            ? "gif"
            : "jpg";
  return `${stem}.${ext}`;
}
