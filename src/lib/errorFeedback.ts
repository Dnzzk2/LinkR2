import type { UploadItem } from "../types";

export type UploadFailureKind = "network" | "unknown";
export type ConnectionFailureKind = "timeout" | "network" | "unknown";

const NETWORK_PATTERN =
  /(网络|无法连接|连接已断开|连接中断|连接丢失|超时|timeout|timed?\s*out|failed to fetch|networkerror|network error|network connection|connection (?:lost|closed|interrupted|failed)|offline|err_network|err_connection|econn|enotfound|cors)/i;
const TIMEOUT_PATTERN = /(超时|timeout|timed?\s*out)/i;

/** Classify only causes we can name confidently; everything else stays unknown. */
export function classifyUploadFailure(message: string | undefined): UploadFailureKind {
  if (!message) return "unknown";
  return NETWORK_PATTERN.test(message) ? "network" : "unknown";
}

export function classifyConnectionFailure(message: string | undefined): ConnectionFailureKind {
  if (!message) return "unknown";
  if (TIMEOUT_PATTERN.test(message)) return "timeout";
  if (NETWORK_PATTERN.test(message)) return "network";
  return "unknown";
}

/**
 * Strip signed URLs, tokens, credentials, headers and oversized opaque values
 * before an error is shown in a details disclosure. The marker is language
 * neutral so both the Chinese and English UI share the same result.
 */
export function sanitizeErrorDetail(raw: string | undefined | null): string {
  if (!raw) return "";
  let value = raw;
  // Safe log/response excerpts are often JSON with quoted keys. Handle those
  // before the plain header-line pass so a raw server response cannot smuggle
  // Authorization/Cookie values or credentials through details.
  value = value.replace(
    /"((?:authorization|proxy-authorization|cookie|set-cookie|x-amz-signature|x-amz-credential|x-amz-security-token|x-amz-signedheaders|signature|token|secret|password|passwd|api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?access[_-]?key|awsaccesskeyid))"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
    (_match, name: string) => `"${name}":"…"`,
  );
  value = value
    .replace(
      /\b(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]*/gi,
      (_match, name: string) => `${name}: …`,
    )
    .replace(/\r?\n\s+at\s+[^\r\n]+/g, "")
    .replace(/\r?\n/g, " ");

  // Signed URLs and presigned query strings never need to be displayed.
  value = value.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (url) =>
    url.replace(/[?#].*$/, "?…"),
  );

  value = value.replace(
    /\b(authorization|proxy-authorization|cookie|set-cookie|x-amz-signature|x-amz-credential|x-amz-security-token|x-amz-signedheaders|signature|token|secret|password|passwd|api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?access[_-]?key|awsaccesskeyid)\b(\s*[:=]\s*)([^\s,;]+)/gi,
    (_match, key: string, separator: string) => `${key}${separator}…`,
  );
  value = value.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer …");
  value = value.replace(/\bAKIA[0-9A-Z]{16}\b/g, "AKIA…");
  value = value.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "…");
  value = value.replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g, "…");

  value = value.replace(/\s+/g, " ").trim();
  return value.length > 240 ? `${value.slice(0, 239)}…` : value;
}

/** Short inline reason for a failed upload tile. */
export function shortUploadFailureReason(
  message: string | undefined,
  networkLabel: string,
  fallback: string,
): string {
  if (classifyUploadFailure(message) === "network") return networkLabel;
  const sanitized = sanitizeErrorDetail(message);
  if (!sanitized) return fallback;
  return sanitized.length > 80 ? `${sanitized.slice(0, 79)}…` : sanitized;
}

export type UploadFailureGroup = {
  batchId: string;
  total: number;
  failed: UploadItem[];
};

/**
 * Group failed tasks by batch, never by filename. Two same-named inputs keep
 * their own task ids and both appear in the same batch count.
 */
export function groupUploadFailures(uploads: UploadItem[]): UploadFailureGroup[] {
  const groups = new Map<string, UploadFailureGroup>();
  for (const upload of uploads) {
    if (upload.status !== "error") continue;
    const batchId = upload.batchId ?? upload.id;
    let group = groups.get(batchId);
    if (!group) {
      group = { batchId, total: 0, failed: [] };
      groups.set(batchId, group);
    }
    group.total = Math.max(group.total, upload.batchTotal ?? 0);
    group.failed.push(upload);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    total: group.total || group.failed.length,
  }));
}

export function uploadTaskToastId(taskId: string): string {
  return `upload-task:${taskId}`;
}

export function uploadBatchToastId(batchId: string): string {
  return `upload-batch:${batchId}`;
}

export function uploadProgressToastId(batchId: string): string {
  return `upload-progress:${batchId}`;
}

/** A task counts as visible only when a meaningful part of its row is on screen. */
export const UPLOAD_VISIBLE_RATIO = 0.5;

export type FeedbackRect = {
  top: number;
  left: number;
  bottom: number;
  right: number;
};

export function isUploadTaskVisible(
  upload: Pick<UploadItem, "id" | "connectionId" | "bucket" | "prefix">,
  current: { connectionId: string; bucket: string; prefix: string },
  visibleTaskIds: ReadonlySet<string>,
): boolean {
  return (
    upload.connectionId === current.connectionId &&
    upload.bucket === current.bucket &&
    upload.prefix === current.prefix &&
    visibleTaskIds.has(upload.id)
  );
}

/** Fraction of an upload row overlapping its scroll viewport. */
export function rectVisibilityRatio(
  rect: FeedbackRect,
  viewport: FeedbackRect,
): number {
  const width = Math.max(
    0,
    Math.min(rect.right, viewport.right) - Math.max(rect.left, viewport.left),
  );
  const height = Math.max(
    0,
    Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top),
  );
  const area =
    Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
  if (area <= 0) return 0;
  return (width * height) / area;
}

export function isUploadRectVisible(
  rect: FeedbackRect,
  viewport: FeedbackRect,
  minimumRatio = UPLOAD_VISIBLE_RATIO,
): boolean {
  return rectVisibilityRatio(rect, viewport) >= minimumRatio;
}
