import type { FileEntry, FolderEntry, UploadItem } from "@/types";
import { extensionOf } from "./format";
import { defaultDirForField, type LocalSortField } from "./localSort";

export type ObjectField = Exclude<LocalSortField, "manual">;
export type ObjectLayout = "grid" | "list";
export type ObjectDisplay = { layout: ObjectLayout; field: ObjectField; dir: "asc" | "desc" };

export const OBJECT_FIELDS = ["name", "type", "size", "modified"] as const;
const DEFAULT: ObjectDisplay = { layout: "grid", field: "name", dir: "asc" };
const DISPLAY_KEY = "linkr2:object-display";
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function parseObjectDisplay(raw: string | null): ObjectDisplay {
  try {
    const data = JSON.parse(raw ?? "null");
    const field = OBJECT_FIELDS.find(item => item === data?.field) ?? DEFAULT.field;
    return {
      layout: data?.layout === "list" ? "list" : "grid",
      field,
      dir: data?.dir === "asc" || data?.dir === "desc" ? data.dir : defaultDirForField(field),
    };
  } catch {
    return DEFAULT;
  }
}

export function readObjectDisplay(): ObjectDisplay {
  try {
    return parseObjectDisplay(localStorage.getItem(DISPLAY_KEY));
  } catch {
    return DEFAULT;
  }
}

export function saveObjectDisplay(display: ObjectDisplay) {
  try {
    localStorage.setItem(DISPLAY_KEY, JSON.stringify(display));
  } catch {
    // Keep the session choice even when preferences cannot be saved.
  }
}

export function changeObjectSort(current: ObjectDisplay, field: ObjectField): ObjectDisplay {
  const dir = current.field === field ? current.dir === "asc" ? "desc" : "asc" : defaultDirForField(field);
  return { ...current, field, dir };
}

type ObjectRow = { kind: "file"; file: FileEntry } | { kind: "upload"; upload: UploadItem };

/** Sort only the loaded page set. The service order and continuation token must stay intact. */
export function objectRows(
  folders: FolderEntry[], files: FileEntry[], uploads: UploadItem[], query: string, display: ObjectDisplay,
) {
  const q = query.trim().toLowerCase();
  const match = (entry: { name: string }) => !q || entry.name.toLowerCase().includes(q);
  const sign = display.dir === "asc" ? 1 : -1;
  const visibleFolders = folders.filter(match).sort((a, b) =>
    (display.field === "name" ? sign : 1) * collator.compare(a.name, b.name));
  const visibleUploads = uploads.filter(match);
  const rows: ObjectRow[] = [
    ...files.filter(match).map(file => ({ kind: "file" as const, file })),
    ...visibleUploads.map(upload => ({ kind: "upload" as const, upload })),
  ];

  const indexed = rows.map(row => {
    const entry = row.kind === "file" ? row.file : row.upload;
    const value = display.field === "size" ? entry.size
      : display.field === "modified" ? row.kind === "file" ? Date.parse(row.file.lastModified) : row.upload.startedAt
      : display.field === "type" ? extensionOf(entry.name) : entry.name;
    return { row, value, name: entry.name };
  });
  indexed.sort((a, b) => {
    const missingA = a.value === undefined || Number.isNaN(a.value);
    const missingB = b.value === undefined || Number.isNaN(b.value);
    if (missingA !== missingB) return missingA ? 1 : -1;
    const diff = missingA ? 0
      : typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value
      : collator.compare(String(a.value), String(b.value));
    return diff * sign || collator.compare(a.name, b.name);
  });
  const fileRows = indexed.map(entry => entry.row);
  const sortedFiles = fileRows.flatMap(row => row.kind === "file" ? [row.file] : []);
  return { visibleFolders, visibleUploads, fileRows, sortedFiles };
}
