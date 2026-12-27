import { desktopFetch, desktopHeaders } from "./desktopAccess";
import type { SystemFont } from "./fonts";
import type { DownloadDestination } from "./downloadDestination";
import type { DownloadOutcome } from "./operationResults";
import { parseRetryAfter } from "./retry";
import { normalizeBillingUsage } from "./usage";
import type {
  AuthStatus,
  BatchTransferResult,
  BiometricsStatus,
  BucketInfo,
  DeleteObjectsResult,
  Listing,
  MultipartPart,
  ConnectionInfo,
  ConnectionInput,
  FileEntry,
  LocalFileEntry,
  LocalFolderEntry,
  LocalListing,
  LocalReceiptMatch,
  LocalSpaceSummary,
  LocalPromoteResult,
  QuickUploadConfig,
  QuickUploadItem,
  QuickUploadResult,
  QuickUploadTarget,
  QuotaPolicy,
  SingleCopyResult,
  ThumbnailCacheStats,
  UploadPreview,
  UploadReceipt,
  UploadReservationClaim,
  Usage,
  VaultBackupVerifyResult,
  VaultStatus,
} from "../types";

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

function quickUploadTargetQuery(target?: QuickUploadTarget): Record<string, string | undefined> {
  if (!target) return {};
  return {
    connectionId: target.connectionId,
    bucket: target.bucket,
    directory: target.directory,
  };
}

let activeConnectionId = "";

export function setActiveConnection(id: string) {
  activeConnectionId = id;
}

type ApiFailure = Error & {
  code?: string;
  status?: number;
  retryAfterMs?: number;
  transientNetwork?: boolean;
};

function failure(message: string, status: number, code?: string): ApiFailure {
  const error = new Error(message) as ApiFailure;
  error.status = status;
  if (code) error.code = code;
  return error;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  connectionId?: string,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const targetConnection = connectionId ?? activeConnectionId;
  if (targetConnection) headers.set("x-r2-connection", targetConnection);

  let response: Response;
  try {
    response = await desktopFetch(path, { credentials: "same-origin", ...init, headers });
  } catch (cause) {
    // Callers rely on messageOf/errorCodeOf, so network failures must look like
    // API errors too instead of a bare TypeError from fetch.
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    const error = failure("无法连接到本地服务，请确认应用仍在运行。", 0);
    error.transientNetwork = true;
    throw error;
  }

  const raw = await response.text();
  let payload: unknown;
  try {
    payload = raw.trim() === "" ? undefined : JSON.parse(raw);
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const body = typeof payload === "object" && payload !== null ? payload : null;
    const message =
      body && "error" in body
        ? String((body as { error: unknown }).error)
        : `请求失败（HTTP ${response.status}）`;
    const code = body && "code" in body ? (body as { code?: unknown }).code : undefined;
    const error = failure(
      message,
      response.status,
      typeof code === "string" ? code : undefined,
    );
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
    throw error;
  }

  if (payload === undefined) {
    // Every endpoint answers JSON; an empty or unparseable 200 means the
    // response is not what the caller's type claims it is.
    throw failure(`服务返回了无法解析的响应（HTTP ${response.status}）`, response.status);
  }

  return payload as T;
}

export type CorsRule = {
  id?: string;
  allowedOrigins: string[];
  allowedMethods: string[];
  allowedHeaders: string[];
  exposeHeaders: string[];
  maxAgeSeconds?: number;
};

export type IncompleteUpload = {
  key: string;
  uploadId: string;
  initiated: string;
};

export type LifecycleRule = {
  id: string;
  enabled: boolean;
  prefix: string;
  deleteAfterDays?: number | null;
  abortMultipartDays?: number | null;
  transitionIaDays?: number | null;
};

export type ObjectMetadata = {
  key: string;
  size: number;
  etag?: string;
  lastModified?: string;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  storageClass?: string;
  metadata: Record<string, string>;
};

export type ObjectMetadataInput = {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  metadata?: Record<string, string>;
};

export const api = {
  systemFonts: () => request<SystemFont[]>("/api/desktop/fonts"),
  syncFontPreferences: (fonts: { ui: string; mono: string }) =>
    request<{ ok: boolean; fonts: { ui: string; mono: string } }>(
      "/api/desktop/fonts",
      { method: "PUT", body: JSON.stringify(fonts) },
    ),
  authStatus: () => request<AuthStatus>("/api/auth/status"),

  vaultStatus: () => request<VaultStatus>("/api/vault/status"),

  setupVault: (password: string) =>
    request<{ ok: boolean; vault: VaultStatus; connections: ConnectionInfo[] }>(
      "/api/vault/setup",
      { method: "POST", body: JSON.stringify({ password }) },
    ),

  unlockVault: (password: string) =>
    request<{ ok: boolean; vault: VaultStatus; connections: ConnectionInfo[] }>(
      "/api/vault/unlock",
      { method: "POST", body: JSON.stringify({ password }) },
    ),

  unlockVaultWithBiometrics: () =>
    request<{ ok: boolean; vault: VaultStatus; connections: ConnectionInfo[] }>(
      "/api/vault/unlock/biometrics",
      { method: "POST" },
    ),

  changeVaultPassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; biometrics?: BiometricsStatus }>("/api/vault/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  enableBiometrics: (password: string) =>
    request<{ ok: boolean; biometrics: BiometricsStatus }>("/api/vault/biometrics/enable", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  disableBiometrics: () =>
    request<{ ok: boolean; biometrics: BiometricsStatus }>("/api/vault/biometrics/disable", {
      method: "POST",
    }),

  exportVaultBackup: async (): Promise<{ content: string; filename: string }> => {
    const response = await desktopFetch("/api/vault/backup", {
      credentials: "same-origin",
      headers: activeConnectionId ? { "x-r2-connection": activeConnectionId } : undefined,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = `请求失败（HTTP ${response.status}）`;
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (parsed?.error) message = String(parsed.error);
      } catch {
        // Response body is not JSON; keep HTTP status fallback.
      }
      throw failure(message, response.status);
    }
    const content = await response.text();
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    return { content, filename: `linkr2-vault-backup-${stamp}.json` };
  },

  verifyVaultBackup: (backup: string, password: string) =>
    request<VaultBackupVerifyResult>("/api/vault/backup/verify", {
      method: "POST",
      body: JSON.stringify({ backup, password }),
    }),

  restoreVaultBackup: (backup: string, password: string, currentPassword?: string) =>
    request<{ ok: boolean; vault: VaultStatus; connections: ConnectionInfo[] }>(
      "/api/vault/backup/restore",
      {
        method: "POST",
        body: JSON.stringify(
          currentPassword !== undefined
            ? { backup, password, currentPassword }
            : { backup, password },
        ),
      },
    ),

  getQuickUploadConfig: () =>
    request<{ config: QuickUploadConfig }>("/api/quick-upload/config"),

  pairCapture: () => request<{ code: string }>("/api/quick-upload/pair", { method: "POST" }),
  revokeCapture: () => request<{ ok: boolean }>("/api/quick-upload/pair", { method: "DELETE" }),

  updateQuickUploadConfig: (input: Partial<QuickUploadConfig>) =>
    request<{ ok: boolean; config: QuickUploadConfig }>("/api/quick-upload/config", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  triggerClipboardUpload: (target?: QuickUploadTarget) =>
    request<{ ok: boolean; result: QuickUploadResult }>(
      `/api/quick-upload/clipboard${query(quickUploadTargetQuery(target))}`,
      { method: "POST" },
    ),

  uploadQuickFile: async (
    file: File,
    target?: QuickUploadTarget,
  ): Promise<{ ok: boolean; result: QuickUploadResult }> => {
    const headers = new Headers();
    if (activeConnectionId) headers.set("x-r2-connection", activeConnectionId);
    headers.set("Content-Type", file.type || "application/octet-stream");
    const response = await desktopFetch(
      `/api/quick-upload/file${query({
        name: file.name || "drop-upload.bin",
        ...quickUploadTargetQuery(target),
      })}`,
      {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: file,
      },
    );
    const raw = await response.text();
    let payload: unknown;
    try {
      payload = raw.trim() === "" ? undefined : JSON.parse(raw);
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const body = typeof payload === "object" && payload !== null ? payload : null;
      const msg =
        body && "error" in body
          ? String((body as { error: unknown }).error)
          : `请求失败（HTTP ${response.status}）`;
      throw failure(msg, response.status);
    }
    return payload as { ok: boolean; result: QuickUploadResult };
  },

  desktopWindowAction: (
    action:
      | "show_main"
      | "hide_popover"
      | "open_quick_upload_prefs"
      | "pin_popover"
      | "unpin_popover"
      | "suspend_popover_blur"
      | "resume_popover_blur"
      | "popover_theme_light"
      | "popover_theme_dark",
  ) =>
    request<{ ok: boolean }>("/api/desktop/window", {
      method: "POST",
      body: JSON.stringify({ action }),
    }),

  /** Tell the native shell the main window's authoritative theme choice. */
  syncTheme: (mode: "light" | "dark" | "system", theme: "light" | "dark") =>
    request<{ ok: boolean }>("/api/desktop/window", {
      method: "POST",
      body: JSON.stringify({ action: "theme_sync", mode, theme }),
    }),

  syncDesktopSession: () =>
    request<{ ok: boolean; vault: VaultStatus; connections: ConnectionInfo[] }>(
      "/api/desktop/sync-session",
      { method: "POST" },
    ),

  quickUploadHistory: () =>
    request<{ items: QuickUploadItem[] }>("/api/quick-upload/history"),

  quickUploadHistoryLink: (id: string) =>
    request<{ link: string }>(
      `/api/quick-upload/history/${encodeURIComponent(id)}/link`,
      { method: "POST" },
    ),

  lockVault: () =>
    request<{ ok: boolean }>("/api/vault/lock", {
      method: "POST",
    }),

  preferences: () => request<{ preferences: QuotaPolicy }>("/api/preferences"),

  updatePreferences: (input: Partial<QuotaPolicy>) =>
    request<{ preferences: QuotaPolicy }>("/api/preferences", {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  connections: () => request<{ connections: ConnectionInfo[] }>("/api/connections"),

  createConnection: (input: ConnectionInput) =>
    request<{ connection: ConnectionInfo }>("/api/connections", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  updateConnection: (id: string, input: Partial<ConnectionInput>) =>
    request<{ connection: ConnectionInfo }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  deleteConnection: (id: string) =>
    request<{ ok: boolean }>(`/api/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  testConnection: (id: string) =>
    request<{ ok: boolean; buckets: BucketInfo[] }>(
      `/api/connections/${encodeURIComponent(id)}/test`,
      { method: "POST" },
    ),

  activity: {
    list: (params: {
      limit?: number;
      connection?: string;
      bucket?: string;
      type?: string;
    }) =>
      request<{ events: import("@/types").ActivityEvent[] }>(
        `/api/activity${query({
          limit: params.limit ? String(params.limit) : undefined,
          connection: params.connection,
          bucket: params.bucket,
          type: params.type,
        })}`,
      ),
    record: (input: {
      type: import("@/types").ActivityType;
      status?: "success" | "failed";
      connectionId: string;
      bucket: string;
      key?: string;
      size?: number;
      count?: number;
      error?: string;
    }) =>
      request<{ event: import("@/types").ActivityEvent | null }>("/api/activity", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  },

  overview: (refresh = false) =>
    request<import("@/types").Overview>(
      `/api/overview${query({ refresh: refresh ? "1" : undefined })}`,
    ),

  /** Clear server-side snapshot caches before re-reading cloud state. */
  revalidateWorkspace: () =>
    request<{ ok: boolean }>("/api/workspace/revalidate", { method: "POST" }),

  metrics: (
    id: string,
    range: import("@/types").UsageRange,
    bucket: string,
    refresh = false,
  ) =>
    request<{ metrics: import("@/types").UsageMetrics }>(
      `/api/connections/${encodeURIComponent(id)}/metrics${query({
        range,
        bucket: bucket || undefined,
        refresh: refresh ? "1" : undefined,
      })}`,
    ),

  usage: (id: string, bucket: string, refresh = false) =>
    request<{ usage: Usage; quota: ConnectionInfo["quota"] }>(
      `/api/connections/${encodeURIComponent(id)}/usage${query({ bucket, refresh: refresh ? "1" : undefined })}`,
    ).then(result => ({ ...result, usage: normalizeBillingUsage(result.usage) })),
  /** Read-only quota preview; it never reserves bytes. */
  previewUpload: (
    connectionId: string,
    bucket: string,
    expectedBytes: number,
    claims: UploadReservationClaim[] = [],
  ) =>
    request<UploadPreview>(
      `/api/connections/${encodeURIComponent(connectionId)}/upload-preview`,
      {
        method: "POST",
        body: JSON.stringify({ bucket, expectedBytes, claims }),
      },
    ),

  /** A single presigned PUT finished; convert its reservation into pending usage. */
  completeSingleUpload: (bucket: string, key: string, connectionId?: string) =>
    request<{ ok: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/upload-reservation/complete`,
      { method: "POST", body: JSON.stringify({ key }) },
      connectionId,
    ),

  /** A single presigned PUT failed or was cancelled; release its reservation. */
  releaseSingleUpload: (bucket: string, key: string, connectionId?: string) =>
    request<{ ok: boolean; released: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/upload-reservation/release`,
      { method: "POST", body: JSON.stringify({ key }) },
      connectionId,
    ),


  publicAccess: (bucket: string, connectionId?: string) =>
    request<{
      bucket: string;
      managed: { enabled: boolean; domain?: string | null; error?: string | null };
      customDomains: Array<{ domain: string; enabled: boolean; zoneName?: string | null }>;
    }>(
      `/api/buckets/${encodeURIComponent(bucket)}/public-access`,
      undefined,
      connectionId,
    ),

  setManagedPublicAccess: (bucket: string, enabled: boolean, connectionId?: string) =>
    request<{ enabled: boolean; domain?: string | null }>(
      `/api/buckets/${encodeURIComponent(bucket)}/public-access/managed`,
      { method: "PUT", body: JSON.stringify({ enabled }) },
      connectionId,
    ),

  cloudflareZones: (connectionId?: string) =>
    request<{ zones: Array<{ id: string; name: string }> }>(
      "/api/cloudflare/zones",
      undefined,
      connectionId,
    ),

  addCustomDomain: (
    bucket: string,
    domain: string,
    zoneId: string,
    connectionId?: string,
  ) =>
    request<{ domain: string; enabled: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/public-access/custom`,
      { method: "POST", body: JSON.stringify({ domain, zoneId }) },
      connectionId,
    ),

  customDomainConflicts: (
    bucket: string,
    domain: string,
    zoneId: string,
    connectionId?: string,
  ) =>
    request<{
      records: Array<{
        id: string | null;
        type: string;
        name: string;
        content: string;
        proxied: boolean | null;
      }>;
      workerRoutes: Array<{
        id: string | null;
        pattern: string;
        script: string;
      }>;
    }>(
      `/api/buckets/${encodeURIComponent(bucket)}/public-access/custom-domain-conflicts`,
      { method: "POST", body: JSON.stringify({ domain, zoneId }) },
      connectionId,
    ),

  removeCustomDomain: (bucket: string, domain: string, connectionId?: string) =>
    request<{ ok: true }>(
      `/api/buckets/${encodeURIComponent(bucket)}/public-access/custom/${encodeURIComponent(domain)}`,
      { method: "DELETE" },
      connectionId,
    ),

  getBucketCors: (bucket: string, connectionId?: string) =>
    request<{ rules: CorsRule[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/cors`,
      undefined,
      connectionId,
    ),

  putBucketCors: (bucket: string, rules: CorsRule[], connectionId?: string) =>
    request<{ ok: true; rules: CorsRule[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/cors`,
      { method: "PUT", body: JSON.stringify({ rules }) },
      connectionId,
    ),

  deleteBucketCors: (bucket: string, connectionId?: string) =>
    request<{ ok: true; rules: CorsRule[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/cors`,
      { method: "DELETE" },
      connectionId,
    ),

  getBucketLifecycle: (bucket: string, connectionId?: string) =>
    request<{ rules: LifecycleRule[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/lifecycle`,
      undefined,
      connectionId,
    ),

  putBucketLifecycle: (bucket: string, rules: LifecycleRule[], connectionId?: string) =>
    request<{ ok: true; rules: LifecycleRule[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/lifecycle`,
      { method: "PUT", body: JSON.stringify({ rules }) },
      connectionId,
    ),

  listMultipartUploads: (bucket: string, connectionId?: string) =>
    request<{ uploads: IncompleteUpload[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/uploads`,
      undefined,
      connectionId,
    ),

  abortMultipartBatch: (bucket: string, uploads: IncompleteUpload[], connectionId?: string) =>
    request<{
      ok: true;
      aborted: number;
      failed: Array<{ key: string; uploadId: string; error: string }>;
    }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/abort-all`,
      { method: "POST", body: JSON.stringify(uploads.map(({key, uploadId}) => ({key, uploadId}))) },
      connectionId,
    ),

  createBucket: (name: string, connectionId?: string) =>
    request<{ ok: boolean; name: string }>(
      "/api/buckets",
      { method: "POST", body: JSON.stringify({ name }) },
      connectionId,
    ),

  deleteBucket: (bucket: string, connectionId?: string) =>
    request<{ ok: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}`,
      { method: "DELETE" },
      connectionId,
    ),

  buckets: (connectionId?: string) =>
    request<{ buckets: BucketInfo[] }>("/api/buckets", undefined, connectionId),

  objects: (
    bucket: string,
    prefix: string,
    token?: string,
    connectionId?: string,
    refresh = false,
  ) =>
    request<Listing>(
      `/api/buckets/${encodeURIComponent(bucket)}/objects${query({
        prefix,
        token,
        refresh: refresh ? "1" : undefined,
      })}`,
      undefined,
      connectionId,
    ),

  presignUpload: (
    bucket: string,
    key: string,
    contentType: string,
    size: number,
    connectionId?: string,
  ) =>
    request<{ url: string; key: string; contentType: string; expiresIn: number }>(
      `/api/buckets/${encodeURIComponent(bucket)}/presign-upload`,
      { method: "POST", body: JSON.stringify({ key, contentType, size }) },
      connectionId,
    ),

  createMultipart: (
    bucket: string,
    key: string,
    contentType: string,
    size: number,
    connectionId?: string,
  ) =>
    request<{ uploadId: string; key: string; contentType: string }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/create`,
      { method: "POST", body: JSON.stringify({ key, contentType, size }) },
      connectionId,
    ),

  presignPart: (
    bucket: string,
    key: string,
    uploadId: string,
    partNumber: number,
    size: number,
    connectionId?: string,
  ) =>
    request<{ url: string; partNumber: number; expiresIn: number }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/part-url`,
      { method: "POST", body: JSON.stringify({ key, uploadId, partNumber, size }) },
      connectionId,
    ),

  completeMultipart: (
    bucket: string,
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
    connectionId?: string,
  ) =>
    request<{ key: string; etag?: string }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/complete`,
      { method: "POST", body: JSON.stringify({ key, uploadId, parts }) },
      connectionId,
    ),

  abortMultipart: (
    bucket: string,
    key: string,
    uploadId: string,
    connectionId?: string,
  ) =>
    request<{ aborted: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/abort`,
      { method: "POST", body: JSON.stringify({ key, uploadId }) },
      connectionId,
    ),

  listParts: (
    bucket: string,
    key: string,
    uploadId: string,
    connectionId?: string,
  ) =>
    request<{ parts: MultipartPart[] }>(
      `/api/buckets/${encodeURIComponent(bucket)}/multipart/parts${query({ key, uploadId })}`,
      undefined,
      connectionId,
    ),

  presignDownload: (
    bucket: string,
    key: string,
    download: boolean,
    options?: { expiresIn?: number; filename?: string; connectionId?: string },
  ) =>
    request<{ url: string; expiresIn: number }>(
      `/api/buckets/${encodeURIComponent(bucket)}/presign-download${query({
        key,
        download: download ? "1" : undefined,
        expires: options?.expiresIn ? String(options.expiresIn) : undefined,
        filename: options?.filename,
      })}`,
      undefined,
      options?.connectionId,
    ),

  downloadToFolder: (
    bucket: string,
    items: Array<{ key: string; name: string }>,
    destination: DownloadDestination,
    connectionId?: string,
  ) =>
    request<DownloadOutcome>(
      `/api/buckets/${encodeURIComponent(bucket)}/download-to-folder`,
      {
        method: "POST",
        body: JSON.stringify(
          destination.kind === "space"
            ? {
                items,
                spaceId: destination.spaceId,
                subpath: destination.subpath,
              }
            : { items, destinationDir: destination.path },
        ),
      },
      connectionId,
    ),

  revealDownload: (id: string) => request<{ ok: boolean }>("/api/downloads/reveal", {
    method: "POST", body: JSON.stringify({ id }),
  }),

  deleteObject: (bucket: string, key: string, connectionId?: string, etag?: string) =>
    request<{ deleted: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/object${query({ key, etag })}`,
      { method: "DELETE" },
      connectionId,
    ),

  copyObject: (
    bucket: string,
    sourceKey: string,
    destinationKey: string,
    move: boolean,
    targetBucket?: string,
    options?: { connectionId?: string; ifNoneMatch?: boolean },
  ) =>
    request<SingleCopyResult>(
      `/api/buckets/${encodeURIComponent(bucket)}/object/copy`,
      {
        method: "POST",
        body: JSON.stringify({
          sourceKey,
          destinationKey,
          move,
          targetBucket,
          ...(options?.ifNoneMatch ? { ifNoneMatch: true } : {}),
        }),
      },
      options?.connectionId,
    ),

  copyObjects: (
    bucket: string,
    keys: string[],
    targetBucket: string,
    targetPrefix: string,
    move: boolean,
    connectionId?: string,
  ) =>
    request<BatchTransferResult>(
      `/api/buckets/${encodeURIComponent(bucket)}/objects/copy`,
      {
        method: "POST",
        body: JSON.stringify({ keys, targetBucket, targetPrefix, move }),
      },
      connectionId,
    ),

  copyObjectItems: (
    bucket: string,
    items: Array<{ sourceKey: string; destinationKey: string; ifNoneMatch?: boolean }>,
    targetBucket: string,
    move: boolean,
    connectionId?: string,
  ) =>
    request<BatchTransferResult>(
      `/api/buckets/${encodeURIComponent(bucket)}/objects/copy`,
      {
        method: "POST",
        body: JSON.stringify({ items, targetBucket, move }),
      },
      connectionId,
    ),

  deleteObjects: (bucket: string, keys: string[], connectionId?: string, versions?: Record<string, string>) =>
    request<DeleteObjectsResult>(
      `/api/buckets/${encodeURIComponent(bucket)}/objects/delete`,
      { method: "POST", body: JSON.stringify({ keys, versions }) },
      connectionId,
    ),

  headObject: (bucket: string, key: string, connectionId?: string) =>
    request<ObjectMetadata>(
      `/api/buckets/${encodeURIComponent(bucket)}/object/head${query({ key })}`,
      undefined,
      connectionId,
    ),

  objectExists: (bucket: string, key: string, connectionId?: string) =>
    request<{ exists: boolean }>(
      `/api/buckets/${encodeURIComponent(bucket)}/object/exists${query({ key })}`,
      undefined,
      connectionId,
    ),

  updateObjectMetadata: (
    bucket: string,
    key: string,
    input: ObjectMetadataInput,
    connectionId?: string,
  ) =>
    request<ObjectMetadata>(
      `/api/buckets/${encodeURIComponent(bucket)}/object/metadata`,
      { method: "PATCH", body: JSON.stringify({ key, ...input }) },
      connectionId,
    ),

  searchObjects: (
    bucket: string,
    q: string,
    token: string | undefined,
    connectionId?: string,
    signal?: AbortSignal,
    prefix?: string,
  ) =>
    request<{ files: FileEntry[]; nextToken?: string; scanned: number }>(
      `/api/buckets/${encodeURIComponent(bucket)}/search${query({
        q,
        token,
        prefix,
      })}`,
      { signal },
      connectionId,
    ),

  createFolder: (bucket: string, prefix: string, connectionId?: string) =>
    request<{ key: string }>(
      `/api/buckets/${encodeURIComponent(bucket)}/folder`,
      { method: "POST", body: JSON.stringify({ prefix }) },
      connectionId,
    ),

  thumbnailCacheStats: () => request<ThumbnailCacheStats>("/api/cache/thumbnails"),

  clearThumbnailCache: () =>
    request<{ ok: boolean; removedCount: number; freedBytes: number }>(
      "/api/cache/thumbnails",
      { method: "DELETE" },
    ),

  localSpaces: () =>
    request<{ spaces: LocalSpaceSummary[]; defaultRoot: string }>("/api/local/spaces"),

  createLocalSpace: (input: {
    mode: "create" | "link";
    name?: string;
    path?: string;
    parentPath?: string;
  }) =>
    request<{ space: LocalSpaceSummary }>("/api/local/spaces", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  pickLocalDirectory: (input?: { title?: string; defaultDir?: string }) =>
    request<{ path: string | null }>("/api/local/pick-directory", {
      method: "POST",
      body: JSON.stringify(input ?? {}),
    }),

  renameLocalSpace: (id: string, name: string) =>
    request<{ space: LocalSpaceSummary }>(`/api/local/spaces/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),

  removeLocalSpace: (id: string) =>
    request<{ ok: boolean }>(`/api/local/spaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  inspectLocal: (spaceId: string, files: { relativePath: string; version: string }[]) =>
    request<{ files: LocalFileEntry[] }>("/api/local/inspect", {
      method: "POST",
      body: JSON.stringify({ spaceId, files }),
    }),

  listLocal: (spaceId: string, subpath = "") =>
    request<LocalListing>(`/api/local/list${query({ spaceId, subpath })}`),

  createLocalFolder: (spaceId: string, subpath: string, name: string) =>
    request<{ folder: LocalFolderEntry }>("/api/local/folder", {
      method: "POST",
      body: JSON.stringify({ spaceId, subpath, name }),
    }),

  renameLocalEntry: (spaceId: string, relativePath: string, newName: string) =>
    request<{ relativePath: string }>("/api/local/rename", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePath, newName }),
    }),

  moveLocalEntries: (spaceId: string, relativePaths: string[], targetSubpath: string) =>
    request<{
      moved: Array<{ from: string; to: string }>;
      errors: Array<{ path: string; message: string }>;
    }>("/api/local/move", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePaths, targetSubpath }),
    }),

  duplicateLocalEntry: (spaceId: string, relativePath: string) =>
    request<{ relativePath: string; name: string }>("/api/local/duplicate", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePath }),
    }),

  listLocalFolders: (spaceId: string) =>
    request<{ folders: string[] }>(`/api/local/folders${query({ spaceId })}`),

  saveLocalOrder: (spaceId: string, subpath: string, orderedNames: string[]) =>
    request<{ orderedNames: string[] }>("/api/local/order", {
      method: "POST",
      body: JSON.stringify({ spaceId, subpath, orderedNames }),
    }),

  importLocalFile: async (spaceId: string, subpath: string, file: File) => {
    const url = `/api/local/upload${query({ spaceId, subpath, name: file.name })}`;
    const response = await desktopFetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    const raw = await response.text();
    const payload = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (!response.ok) {
      throw failure(
        typeof payload.error === "string"
          ? payload.error
          : `导入失败（HTTP ${response.status}）`,
        response.status,
      );
    }
    return payload as { item: { relativePath: string; name: string } };
  },

  deleteLocalEntries: (
    spaceId: string,
    items: Array<{ path: string; version: string; fingerprint?: string; intent: "local" }>,
  ) => request<{
    trashed: string[];
    items: {path: string; code: string}[];
    localErrors: {path: string; code: string; message: string}[];
  }>("/api/local/delete", {
    method: "POST",
    body: JSON.stringify({ spaceId, items }),
  }),

  revealLocalEntry: (spaceId: string, relativePath = "") =>
    request<{ ok: boolean }>("/api/local/reveal", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePath }),
    }),

  promoteLocalFiles: (input: {
    spaceId: string;
    relativePaths: string[];
    target?: QuickUploadTarget;
    trashLocalAfter?: boolean;
    publishWebp?: boolean;
    expectedVersions?: Record<string, string>;
    reuseExistingLink?: boolean;
    reusePaths?: string[];
    receiptKey?: string;
    expectedUploadIds?: Record<string, string>;
    copyClipboard?: boolean;
  }) =>
    request<LocalPromoteResult>("/api/local/promote", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  localReceiptsByRemote: (connectionId: string, bucket: string, keys: string[]) =>
    request<{ matches: LocalReceiptMatch[] }>("/api/local/receipts/by-remote", {
      method: "POST",
      body: JSON.stringify({ connectionId, bucket, keys }),
    }),

  verifyLocalReceipt: (spaceId: string, relativePath: string, receipt: UploadReceipt) =>
    request<{
      status: "ok" | "changed" | "unverified" | "missing" | "error";
      code?: string; etag?: string; uploadEtag?: string; checkedAt?: string; message?: string;
    }>("/api/local/receipt/verify", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePath, connectionId: receipt.connectionId, bucket: receipt.bucket, key: receipt.key, uploadId: receipt.uploadId }),
    }),

  removeLocalReceipt: (spaceId: string, relativePath: string, receipt: UploadReceipt) =>
    request<{ ok: boolean }>("/api/local/receipt/remove", {
      method: "POST",
      body: JSON.stringify({ spaceId, relativePath, connectionId: receipt.connectionId, bucket: receipt.bucket, key: receipt.key, uploadId: receipt.uploadId }),
    }),

  localFileUrl: (spaceId: string, relativePath: string) =>
    `/preview-media/local/file${query({ spaceId, relativePath })}`,

  localThumbUrl: (spaceId: string, relativePath: string, size = 360) =>
    `/preview-media/local/thumb${query({ spaceId, relativePath, size: String(size) })}`,
};

/**
 * Upload a Blob straight to R2 with a presigned PUT.
 *
 * `fetch` cannot report upload progress, so this uses XMLHttpRequest. That is
 * also a good reminder that the bytes never pass through the lab server: the
 * request below goes to <account>.r2.cloudflarestorage.com.
 */
function parsePutError(status: number, responseText: string): string {
  const trimmed = responseText.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: string };
      if (parsed?.error) return parsed.error;
    } catch {
      // Fall through to XML / plain text handling.
    }
  }
  const code = trimmed.match(/<Code>([^<]+)<\/Code>/)?.[1]?.trim();
  const message = trimmed.match(/<Message>([^<]+)<\/Message>/)?.[1]?.trim();
  if (code === "AccessDenied") {
    return "上传被拒绝（403 AccessDenied）：当前 R2 密钥没有写入权限，或受 Bucket 限制。";
  }
  if (code === "SignatureDoesNotMatch") {
    return "上传签名校验失败（403 SignatureDoesNotMatch），请检查密钥或系统时间。";
  }
  if (code) {
    return message
      ? `R2 返回 HTTP ${status}（${code}）：${message}`
      : `R2 返回 HTTP ${status}（${code}）`;
  }
  return `R2 返回 HTTP ${status}：${trimmed.slice(0, 200) || "没有响应体"}`;
}

function sendPut(
  url: string,
  blob: Blob,
  contentType: string,
  onProgress: (ratio: number) => void,
  options: { signal?: AbortSignal; extraHeaders?: Record<string, string>; withCredentials?: boolean },
): Promise<{ etag: string | null }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new DOMException("上传已取消", "AbortError"));
      return;
    }

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);

    xhr.open("PUT", url);
    xhr.withCredentials = Boolean(options.withCredentials);
    xhr.setRequestHeader("Content-Type", contentType);
    if (options.extraHeaders) {
      for (const [name, value] of Object.entries(options.extraHeaders)) {
        xhr.setRequestHeader(name, value);
      }
    }
    xhr.timeout = 30 * 60 * 1000;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve({ etag: xhr.getResponseHeader("ETag") });
        return;
      }
      const error = new Error(parsePutError(xhr.status, xhr.responseText)) as ApiFailure;
      error.status = xhr.status;
      const retryAfterMs = parseRetryAfter(xhr.getResponseHeader("Retry-After"));
      if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
      reject(error);
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        Object.assign(new Error("NETWORK_CORS_ERROR"), {
          status: 0,
          transientNetwork: true,
        }),
      );
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(
        Object.assign(new Error("上传超时。"), {
          status: 0,
          transientNetwork: true,
        }),
      );
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("上传已取消", "AbortError"));
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    xhr.send(blob);
  });
}

export async function putFile(
  url: string,
  blob: Blob,
  contentType: string,
  onProgress: (ratio: number) => void,
  options: { signal?: AbortSignal } = {},
): Promise<{ etag: string | null }> {
  try {
    return await sendPut(url, blob, contentType, onProgress, options);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "NETWORK_CORS_ERROR") {
      try {
        return await sendPut("/api/s3-put", blob, contentType, onProgress, {
          signal: options.signal,
          withCredentials: true,
          extraHeaders: Object.fromEntries(desktopHeaders({ "x-r2-target-url": url })),
        });
      } catch (proxyCause) {
        if (proxyCause instanceof Error && proxyCause.message === "NETWORK_CORS_ERROR") {
          throw Object.assign(
            new Error(
              "网络错误。最常见的原因是桶没有配置 CORS，或 AllowedOrigins 没包含当前页面地址。",
            ),
            { status: 0, transientNetwork: true },
          );
        }
        throw proxyCause;
      }
    }
    throw cause;
  }
}
