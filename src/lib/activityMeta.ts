import {
  Archive,
  Copy,
  Download,
  FolderPlus,
  Move,
  Pencil,
  Trash2,
  Upload,
} from "lucide-react";

import type { ActivityEvent, ActivityType } from "@/types";

export const ACTIVITY_TYPES: readonly ActivityType[] = [
  "upload",
  "download",
  "archive",
  "mkdir",
  "rename",
  "copy",
  "move",
  "delete",
];

export type ActivityTone = "create" | "read" | "edit" | "delete";

export const ACTIVITY_TONE_STYLES: Record<
  ActivityTone,
  {
    iconClass: string;
    badgeClass: string;
    dotClass: string;
    chipIconClass: string;
    legendLabel: string;
    legendDetail: string;
  }
> = {
  create: {
    iconClass:
      "bg-indigo-500/[0.08] text-indigo-600 dark:bg-[#818cf8]/[0.12] dark:text-[#a5b4fc]",
    badgeClass:
      "border-indigo-500/[0.16] bg-indigo-500/[0.07] text-indigo-700 dark:border-[#818cf8]/[0.20] dark:bg-[#818cf8]/[0.10] dark:text-[#a5b4fc]",
    dotClass: "bg-indigo-500 dark:bg-[#818cf8]",
    chipIconClass: "text-indigo-600 dark:text-[#a5b4fc]",
    legendLabel: "新增",
    legendDetail: "上传 / 新建文件夹",
  },
  read: {
    iconClass:
      "bg-sky-500/[0.08] text-sky-600 dark:bg-[#60a5fa]/[0.12] dark:text-[#93c5fd]",
    badgeClass:
      "border-sky-500/[0.16] bg-sky-500/[0.07] text-sky-700 dark:border-[#60a5fa]/[0.20] dark:bg-[#60a5fa]/[0.10] dark:text-[#93c5fd]",
    dotClass: "bg-sky-500 dark:bg-[#60a5fa]",
    chipIconClass: "text-sky-600 dark:text-[#93c5fd]",
    legendLabel: "导出",
    legendDetail: "下载 / 打包下载",
  },
  edit: {
    iconClass:
      "bg-amber-600/[0.08] text-amber-700 dark:bg-[#e5a94c]/[0.12] dark:text-[#f0c377]",
    badgeClass:
      "border-amber-600/[0.18] bg-amber-500/[0.07] text-amber-800 dark:border-[#e5a94c]/[0.20] dark:bg-[#e5a94c]/[0.10] dark:text-[#f0c377]",
    dotClass: "bg-amber-500 dark:bg-[#e5a94c]",
    chipIconClass: "text-amber-700 dark:text-[#f0c377]",
    legendLabel: "整理",
    legendDetail: "重命名 / 复制 / 移动",
  },
  delete: {
    iconClass:
      "bg-rose-500/[0.08] text-rose-600 dark:bg-[#f07178]/[0.12] dark:text-[#fda4af]",
    badgeClass:
      "border-rose-500/[0.16] bg-rose-500/[0.07] text-rose-700 dark:border-[#f07178]/[0.20] dark:bg-[#f07178]/[0.10] dark:text-[#fda4af]",
    dotClass: "bg-rose-500 dark:bg-[#f07178]",
    chipIconClass: "text-rose-600 dark:text-[#fda4af]",
    legendLabel: "删除",
    legendDetail: "删除对象或目录",
  },
};

export const ACTIVITY_TONE_ORDER: readonly ActivityTone[] = [
  "create",
  "read",
  "edit",
  "delete",
];

export const ACTIVITY_META: Record<
  ActivityType,
  {
    label: string;
    Icon: typeof Upload;
    tone: ActivityTone;
  }
> = {
  upload: {
    label: "上传",
    Icon: Upload,
    tone: "create",
  },
  download: {
    label: "下载",
    Icon: Download,
    tone: "read",
  },
  archive: {
    label: "打包下载",
    Icon: Archive,
    tone: "read",
  },
  delete: {
    label: "删除",
    Icon: Trash2,
    tone: "delete",
  },
  mkdir: {
    label: "新建文件夹",
    Icon: FolderPlus,
    tone: "create",
  },
  rename: {
    label: "重命名",
    Icon: Pencil,
    tone: "edit",
  },
  copy: {
    label: "复制",
    Icon: Copy,
    tone: "edit",
  },
  move: {
    label: "移动",
    Icon: Move,
    tone: "edit",
  },
};

export function activityTargetLabel(
  event: ActivityEvent,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (event.type === "archive") {
    return t("打包 {count} 个文件", { count: event.count ?? 0 });
  }
  if (
    (event.type === "move" || event.type === "copy" || event.type === "rename") &&
    event.sourceKey &&
    event.key &&
    event.sourceKey !== event.key
  ) {
    return `${event.sourceKey} → ${event.key}`;
  }
  return event.key || event.bucket;
}

/** Cross-bucket moves/copies are shown as a route instead of only the target. */
export function activitySourceBucket(event: ActivityEvent): string | null {
  return event.sourceBucket && event.sourceBucket !== event.bucket
    ? event.sourceBucket
    : null;
}

/**
 * Folder prefix to navigate to when opening an activity item in the file
 * browser: returns the folder itself for `mkdir`, or the parent directory for
 * object keys.
 */
export function activityFolderPrefix(event: ActivityEvent): string {
  const key = event.key?.trim();
  if (!key) return "";
  if (event.type === "mkdir") {
    return key.endsWith("/") ? key : `${key}/`;
  }
  const normalized = key.endsWith("/") ? key.slice(0, -1) : key;
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(0, slash + 1) : "";
}
