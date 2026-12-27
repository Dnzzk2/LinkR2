import { extensionOf, fileKind } from "@/lib/format";
import { localMaterialStatus, type LocalMaterialStatus } from "@/lib/localStatus";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

export function compactLocalPath(full: string): string {
  return full.replace(/^\/Users\/[^/]+/, "~");
}

export type LocalViewMode = "grid" | "gallery" | "list";
export type LocalSortField = "manual" | "modified" | "name" | "size" | "type";
export type LocalSortDir = "asc" | "desc";
export type LocalCloudFilter = "all" | LocalMaterialStatus;

export type LocalSortState = {
  field: LocalSortField;
  dir: LocalSortDir;
};

export type LocalDirectoryStats = {
  folderCount: number;
  fileCount: number;
  totalBytes: number;
  statusCounts: Record<LocalMaterialStatus, number>;
  viewMode?: LocalViewMode;
  /** Optional match count shown in the footer while search/filter is active. */
  filteredCount?: number;
};

const VIEW_MODE_KEY = "linkr2:local-view-mode";
const SORT_STATE_KEY = "linkr2:local-sort-state";

const NATURAL_COLLATOR = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});

export function defaultDirForField(field: LocalSortField): LocalSortDir {
  return field === "manual" || field === "name" || field === "type" ? "asc" : "desc";
}

export function toggleSortField(
  current: LocalSortState,
  nextField: LocalSortField,
): LocalSortState {
  if (nextField === "manual") {
    return { field: "manual", dir: "asc" };
  }
  if (current.field === nextField) {
    return { field: nextField, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { field: nextField, dir: defaultDirForField(nextField) };
}

export function readStoredLocalViewMode(): LocalViewMode {
  try {
    const raw = localStorage.getItem(VIEW_MODE_KEY);
    if (raw === "grid" || raw === "gallery" || raw === "list") return raw;
  } catch {
    // Ignore storage unavailability.
  }
  return "grid";
}

export function writeStoredLocalViewMode(mode: LocalViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage unavailability.
  }
}

export function readStoredLocalSort(): LocalSortState {
  try {
    const raw = localStorage.getItem(SORT_STATE_KEY);
    if (!raw) return { field: "modified", dir: "desc" };
    const parsed = JSON.parse(raw) as Partial<LocalSortState>;
    const field =
      parsed.field === "manual" ||
      parsed.field === "modified" ||
      parsed.field === "name" ||
      parsed.field === "size" ||
      parsed.field === "type"
        ? parsed.field
        : "modified";
    const dir = parsed.dir === "asc" || parsed.dir === "desc" ? parsed.dir : defaultDirForField(field);
    return { field, dir };
  } catch {
    return { field: "modified", dir: "desc" };
  }
}

export function writeStoredLocalSort(state: LocalSortState): void {
  try {
    localStorage.setItem(SORT_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage unavailability.
  }
}

export function localFileTypeLabel(
  file: Pick<LocalFileEntry, "name" | "contentType">,
  t: (label: string) => string = (label) => label,
): string {
  const ext = extensionOf(file.name).toUpperCase();
  const kind = fileKind(file.name);
  if (kind === "image" || file.contentType.startsWith("image/")) {
    return ext ? `${t("图片")} · ${ext}` : t("图片");
  }
  if (kind === "video" || file.contentType.startsWith("video/")) {
    return ext ? `${t("视频")} · ${ext}` : t("视频");
  }
  if (kind === "audio" || file.contentType.startsWith("audio/")) {
    return ext ? `${t("音频")} · ${ext}` : t("音频");
  }
  if (kind === "pdf") return "PDF";
  if (kind === "code" || kind === "text") return ext ? `${t("文本")} · ${ext}` : t("文本");
  return ext || t("文件");
}

function typeRank(file: Pick<LocalFileEntry, "name" | "contentType">): string {
  const kind = fileKind(file.name);
  const ext = extensionOf(file.name);
  const group =
    kind === "image" || file.contentType.startsWith("image/")
      ? "0-image"
      : kind === "video" || file.contentType.startsWith("video/")
        ? "1-video"
        : kind === "audio" || file.contentType.startsWith("audio/")
          ? "2-audio"
          : kind === "pdf"
            ? "3-pdf"
            : kind === "code" || kind === "text"
              ? "4-text"
              : "5-other";
  return `${group}:${ext}`;
}

export function filterAndSortLocalFolders(
  folders: LocalFolderEntry[],
  query: string,
  sort: LocalSortState,
): LocalFolderEntry[] {
  const q = query.trim().toLowerCase();
  const list = q
    ? folders.filter((f) => f.name.toLowerCase().includes(q))
    : [...folders];
  const sign = sort.field === "name" && sort.dir === "desc" ? -1 : 1;
  list.sort((a, b) => sign * NATURAL_COLLATOR.compare(a.name, b.name));
  return list;
}

export function filterAndSortLocalFiles(
  files: LocalFileEntry[],
  options: {
    query: string;
    sort: LocalSortState;
    cloudFilter: LocalCloudFilter;
    manualOrder?: readonly string[];
    statusByPath?: ReadonlyMap<string, LocalMaterialStatus>;
  },
): LocalFileEntry[] {
  const q = options.query.trim().toLowerCase();
  const matched = files.filter((f) => {
    const status = options.statusByPath?.get(f.relativePath) ?? localMaterialStatus(f);
    if (options.cloudFilter !== "all" && status !== options.cloudFilter) return false;
    if (!q) return true;
    return (
      f.name.toLowerCase().includes(q) ||
      (f.sourceTitle || "").toLowerCase().includes(q) ||
      (f.sourcePageUrl || "").toLowerCase().includes(q) ||
      f.uploads.some((u) => u.bucket.toLowerCase().includes(q))
    );
  });

  if (options.sort.field === "manual") {
    const rank = new Map<string, number>();
    (options.manualOrder ?? []).forEach((name, idx) => {
      if (!rank.has(name)) rank.set(name, idx);
    });
    matched.sort((a, b) => {
      const ra = rank.get(a.name);
      const rb = rank.get(b.name);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      // Newly added files not yet in manualOrder appear first (newest first) so they are immediately visible.
      if (ra === undefined && rb !== undefined) return -1;
      if (ra !== undefined && rb === undefined) return 1;
      const cmp = b.lastModified.localeCompare(a.lastModified);
      return cmp !== 0 ? cmp : NATURAL_COLLATOR.compare(a.name, b.name);
    });
    return matched;
  }

  const sign = options.sort.dir === "asc" ? 1 : -1;
  matched.sort((a, b) => {
    let cmp = 0;
    switch (options.sort.field) {
      case "name":
        cmp = NATURAL_COLLATOR.compare(a.name, b.name);
        break;
      case "size":
        cmp = a.size - b.size;
        break;
      case "type":
        cmp = typeRank(a).localeCompare(typeRank(b));
        break;
      case "modified":
      default:
        cmp = a.lastModified.localeCompare(b.lastModified);
        break;
    }
    if (cmp !== 0) return cmp * sign;
    return NATURAL_COLLATOR.compare(a.name, b.name);
  });

  return matched;
}

/**
 * Compute a new custom filename ordering after dragging one or more items before/after a target item.
 * Returns `null` when the drop is a no-op (result order equals input order).
 */
export function computeReorderedNames(
  orderedNames: readonly string[],
  draggedNames: readonly string[],
  targetName: string,
  position: "before" | "after",
): string[] | null {
  if (draggedNames.length === 0) return null;
  const draggedSet = new Set(draggedNames);
  if (draggedSet.has(targetName)) return null;

  const moving = orderedNames.filter((name) => draggedSet.has(name));
  if (moving.length === 0) return null;

  const remaining = orderedNames.filter((name) => !draggedSet.has(name));
  const targetIdx = remaining.indexOf(targetName);
  if (targetIdx < 0) return null;

  const insertAt = position === "before" ? targetIdx : targetIdx + 1;
  const next = [
    ...remaining.slice(0, insertAt),
    ...moving,
    ...remaining.slice(insertAt),
  ];

  const unchanged =
    next.length === orderedNames.length &&
    next.every((name, idx) => name === orderedNames[idx]);
  return unchanged ? null : next;
}

export function summarizeLocalDirectory(
  folders: LocalFolderEntry[],
  files: LocalFileEntry[],
  statusByPath?: ReadonlyMap<string, LocalMaterialStatus>,
): LocalDirectoryStats {
  let totalBytes = 0;
  const statusCounts: Record<LocalMaterialStatus, number> = {
    local_only: 0,
    uploaded: 0,
    locally_modified: 0,
    cloud_changed: 0,
    unverified: 0,
    cloud_missing: 0,
    association_error: 0,
  };
  for (const file of files) {
    totalBytes += file.size;
    const status = statusByPath?.get(file.relativePath) ?? localMaterialStatus(file);
    statusCounts[status] += 1;
  }
  return {
    folderCount: folders.length,
    fileCount: files.length,
    totalBytes,
    statusCounts,
  };
}
