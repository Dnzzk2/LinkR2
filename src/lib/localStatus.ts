import type { LocalFileEntry } from "@/types";

export type LocalMaterialStatus =
  | "local_only"
  | "uploaded"
  | "locally_modified"
  | "cloud_changed"
  | "unverified"
  | "cloud_missing"
  | "association_error";

export const LOCAL_MATERIAL_STATUSES: readonly LocalMaterialStatus[] = [
  "local_only",
  "uploaded",
  "locally_modified",
  "cloud_changed",
  "unverified",
  "cloud_missing",
  "association_error",
];

export type LocalCloudCheck = {
  status: "unknown" | "checking" | "changed" | "unverified" | "ok" | "missing" | "error";
  message?: string;
  associationIssue?: boolean;
  paused?: boolean;
};

const RECEIPT_FIELDS = ["connectionId", "bucket", "key"] as const;

export function receiptIdentity(
  receipt: Pick<LocalFileEntry["uploads"][number], (typeof RECEIPT_FIELDS)[number]>,
): string {
  return JSON.stringify([receipt.connectionId, receipt.bucket, receipt.key]);
}

export function isAssociationErrorMessage(message?: string): boolean {
  if (!message) return false;
  return /连接(?:已|被)?(?:删除|移除|不存在|失效)|找不到(?:对应的|目标)?(?:\s*R2)?连接|未找到(?:对应的|目标)?(?:\s*R2)?连接|connection.{0,40}(?:missing|not found|does not exist)/iu.test(
    message,
  );
}

function hasMalformedOrDuplicateReceipt(file: LocalFileEntry): boolean {
  const seen = new Set<string>();
  for (const receipt of file.uploads) {
    if (RECEIPT_FIELDS.some((field) => receipt[field].trim().length === 0)) return true;
    const identity = receiptIdentity(receipt);
    if (seen.has(identity)) return true;
    seen.add(identity);
  }
  return false;
}

export function localMaterialStatus(
  file: LocalFileEntry,
  checks: readonly LocalCloudCheck[] = [],
): LocalMaterialStatus {
  if (hasMalformedOrDuplicateReceipt(file) || checks.some((check) => check.associationIssue)) {
    return "association_error";
  }
  if (file.metadataPending) return "unverified";
  if (file.locallyModified) return "locally_modified";
  if (file.uploads.length === 0) return "local_only";
  if (checks.some((check) => check.status === "missing")) return "cloud_missing";
  if (checks.some(check => check.status === "changed")) return "cloud_changed";
  if (checks.length !== file.uploads.length || checks.some(check => check.status !== "ok")) return "unverified";
  return "uploaded";
}

export const LOCAL_STATUS_LABELS: Record<LocalMaterialStatus, string> = {
  local_only: "仅本地",
  uploaded: "已上传",
  cloud_changed: "云端已修改",
  unverified: "暂未验证",
  locally_modified: "本地已修改",
  cloud_missing: "云端失效",
  association_error: "关联异常",
};

export const LOCAL_STATUS_DESCRIPTIONS: Record<LocalMaterialStatus, string> = {
  local_only: "当前版本仅保存在本地，尚未建立云端回执。",
  cloud_changed: "云端版本与上传记录不一致。",
  unverified: "尚未确认云端版本，请稍后刷新。",
  uploaded: "当前本地版本与上传回执匹配，尚未检测到云端失效。",
  locally_modified: "本地内容已改变，云端回执仍指向旧版本。",
  cloud_missing: "至少一条云端回执指向的对象在原路径已不存在。",
  association_error: "云端回执缺少有效关联，或对应连接已不可用。",
};

export function formatLocalStatusSummary(
  counts: Readonly<Record<LocalMaterialStatus, number>>,
  translate: (key: string) => string = key => key,
): string {
  return LOCAL_MATERIAL_STATUSES.filter((status) => counts[status] > 0)
    .map((status) => `${translate(LOCAL_STATUS_LABELS[status])} ${counts[status]}`)
    .join(" · ");
}
