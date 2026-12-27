import type { DeleteObjectsResult, FileEntry } from "@/types";
import type { DownloadDestination } from "./downloadDestination";
import { downloadRelativePath } from "./paths";

export type DownloadPlan = {
  files: FileEntry[];
  preserveStructure: boolean;
  bucket: string;
  prefix: string;
  connectionId: string;
};
export type DownloadOutcome = {
  saved: { key: string; name: string; relativePath: string; path: string; size: number; revealId?: string }[];
  errors: { key: string; message: string; code?: string }[];
};

export type ResultRow = {
  key: string;
  size?: number;
  status: "ok" | "failed" | "unknown";
  code?: string;
  message?: string;
  name?: string;
  path?: string;
  renamed?: boolean;
  revealId?: string;
};

export type RetryPlan =
  | { kind: "download"; plan: DownloadPlan; destination: DownloadDestination }
  | { kind: "delete"; connectionId: string; bucket: string; prefix: string; versions: Record<string, string> };

export type OperationResult = {
  kind: "download" | "delete" | "trash" | "upload";
  location: string;
  rows: ResultRow[];
  retry?: RetryPlan;
};
export type ResultEntry = OperationResult & { id: number; at: number };
export type ReportResult = (result: OperationResult) => { label: string; onClick: () => void } | undefined;

export function downloadItems(plan: DownloadPlan) {
  return plan.files.map(file => ({
    key: file.key, name: downloadRelativePath(file.key, plan.prefix, plan.preserveStructure),
  }));
}

export function downloadResult(
  plan: DownloadPlan, destination: DownloadDestination, location: string, outcome: DownloadOutcome,
): OperationResult {
  const saved = new Map(outcome.saved.map(item => [item.key, item]));
  const failed = new Map(outcome.errors.map(item => [item.key, item]));
  const retry: FileEntry[] = [];
  const rows = downloadItems(plan).map(({ key, name }, i): ResultRow => {
    const item = saved.get(key);
    const failure = failed.get(key);
    if (item && !failure) {
      return {
        key, status: "ok", size: item.size, name: item.name,
        renamed: item.relativePath !== name, path: item.path, revealId: item.revealId,
      };
    }
    if (!item && failure) {
      if (failure.code !== "invalid_name") retry.push(plan.files[i]);
      return { ...failure, status: "failed", size: plan.files[i].size };
    }
    return { key, status: "unknown", code: "outcome_unknown" };
  });
  return {
    kind: "download", location, rows,
    retry: retry.length ? { kind: "download", destination, plan: { ...plan, files: retry } } : undefined,
  };
}

type DeleteScope = { connectionId: string; bucket: string; prefix: string };
export function deleteResult(
  scope: DeleteScope, files: { key: string; size?: number; etag?: string }[], outcome: DeleteObjectsResult,
): OperationResult {
  const removed = new Set(outcome.deleted);
  const errors = new Map(outcome.errors.map(item => [item.key, item]));
  const retry: [string, string][] = [];
  const rows = files.map(({ key, size, etag }): ResultRow => {
    const error = errors.get(key);
    if (removed.has(key) && !error) return { key, size, status: "ok" };
    if (!error || removed.has(key) || !error.code || error.code === "outcome_unknown") {
      return { key, size, status: "unknown", code: "outcome_unknown", message: error?.message };
    }
    // A failed HEAD or definitive refusal can be confirmed again, always
    // against the original ETag. Never retry a replacement or an unknown write.
    if ((error.code === "failed" || error.code === "unverified") &&
        error.retryable !== false && etag && !key.endsWith("/")) {
      retry.push([key, etag]);
    }
    return { key, size, status: "failed", code: error.code, message: error.message };
  });
  return {
    kind: "delete", location: scope.bucket, rows,
    retry: retry.length ? { kind: "delete", ...scope, versions: Object.fromEntries(retry) } : undefined,
  };
}

export function localDeleteResult(
  spaceName: string, paths: readonly string[], outcome: { path: string; code: string }[],
): OperationResult {
  const byPath = new Map(outcome.map(item => [item.path, item.code]));
  const rows = paths.map((key): ResultRow => {
    const code = byPath.get(key);
    if (code === "trashed") return { key, status: "ok" };
    if (!code || code === "outcome_unknown") return { key, status: "unknown", code: "outcome_unknown" };
    const message = code === "unverified" ? "无法确认文件版本，已保留。"
      : code === "local_changed" ? "文件已变更，已保留。" : "未移入废纸篓，请刷新核对。";
    return { key, status: "failed", code, message };
  });
  return { kind: "trash", location: spaceName, rows };
}

export function unknownResult(
  kind: OperationResult["kind"], location: string, keys: string[], message: string,
): OperationResult {
  return {
    kind, location, rows: keys.map(key => ({ key, message, code: "outcome_unknown", status: "unknown" })),
  };
}
