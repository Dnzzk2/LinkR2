import { useEffect, useMemo, useRef, useState } from "react";

import { useVirtualRows } from "@/hooks/useVirtualRows";

import { useI18n } from "@/lib/i18n";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleSlash,
  Copy,
  Download,
  Eye,
  FileText,
  FolderInput,
  FolderOpen,
  Info,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  useRegisterScrollExtras,
  type ScrollExtras,
} from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { shortUploadFailureReason } from "@/lib/errorFeedback";
import { fileKind, formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import type { FileEntry, FolderEntry, UploadItem } from "@/types";
import {
  ArchiveIcon,
  AudioIcon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  PdfIcon,
  VideoIcon,
} from "./Icons";

type FileSortField = "name" | "size" | "lastModified";
type FileSortDir = "asc" | "desc";
type SortState = { field: FileSortField; dir: FileSortDir } | null;

const DRAG_MIME = "application/x-linkr2-keys";

type ObjectsTableProps = {
  folders: FolderEntry[];
  files: FileEntry[];
  query: string;
  hasPrefix: boolean;
  selected: Set<string>;
  onSelectSet?: (next: Set<string>) => void;
  onToggle: (key: string, selected: boolean) => void;
  onToggleAll: (selected: boolean, keys: string[]) => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
  onDetails: (file: FileEntry) => void;
  onPreview: (file: FileEntry, list?: FileEntry[]) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onCopyLink: (file: FileEntry) => void;
  onCopyMarkdown: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
  onDeleteSelected?: () => void;
  onRenameInline?: (
    file: FileEntry,
    nextName: string,
    existingFiles?: FileEntry[],
  ) => Promise<boolean>;
  onMoveToFolder?: (files: FileEntry[], targetFolderPrefix: string) => Promise<void>;
  busyKeys?: Set<string>;
  onClearQuery: () => void;
  uploads?: UploadItem[];
  onCancelUpload?: (id: string) => void;
  onRetryUpload?: (upload: UploadItem) => void;
  onDismissUpload?: (id: string) => void;
};

function KindIcon({ name }: { name: string }) {
  const kind = fileKind(name);
  const size = 16;

  const icon =
    kind === "image" ? (
      <ImageIcon size={size} />
    ) : kind === "video" ? (
      <VideoIcon size={size} />
    ) : kind === "audio" ? (
      <AudioIcon size={size} />
    ) : kind === "pdf" ? (
      <PdfIcon size={size} />
    ) : kind === "archive" ? (
      <ArchiveIcon size={size} />
    ) : (
      <FileIcon size={size} />
    );

  return <span className="shrink-0 text-muted-foreground">{icon}</span>;
}


function UploadRing({
  progress,
  status,
}: {
  progress: number;
  status: UploadItem["status"];
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        className="size-4 text-emerald-600 dark:text-emerald-400"
        aria-hidden="true"
      />
    );
  }
  if (status === "error") {
    return <AlertCircle className="size-4 text-destructive" aria-hidden="true" />;
  }
  if (status === "canceled") {
    return <CircleSlash className="size-4 text-muted-foreground" aria-hidden="true" />;
  }
  const percent = Math.round(progress * 100);
  return (
    <svg
      viewBox="0 0 20 20"
      className="size-4 -rotate-90"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="text-muted-foreground/20"
      />
      <circle
        cx="10"
        cy="10"
        r="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        pathLength="100"
        strokeDasharray={`${percent} 100`}
        strokeLinecap="round"
        className="text-foreground transition-[stroke-dasharray] duration-[var(--duration-sm)] ease-[var(--ease-out)]"
      />
    </svg>
  );
}

function UploadRow({
  upload,
  onCancel,
  onRetry,
  onDismiss,
}: {
  upload: UploadItem;
  onCancel?: (id: string) => void;
  onRetry?: (upload: UploadItem) => void;
  onDismiss?: (id: string) => void;
}) {
  const { t } = useI18n();
  const failureReason =
    upload.status === "error"
      ? shortUploadFailureReason(
          upload.error,
          t("网络连接已断开"),
          t("上传未完成"),
        )
      : undefined;
  const canRetry = Boolean(upload.file && upload.bucket && upload.connectionId);
  const reselect = upload.status === "error" && !canRetry;
  const inlineFailure = reselect ? t("请重新选择文件后上传。") : failureReason;
  return (
    <TableRow
      className={cn(
        "loading-enter h-[49px] border-b border-border/40 transition-colors duration-[var(--duration-sm)] last:border-0",
        upload.status === "done" && "bg-emerald-500/5",
      )}
      aria-busy={upload.status === "uploading"}
      title={upload.status === "uploading" && upload.detail ? upload.detail : inlineFailure}
    >
      <TableCell className="pl-3.5">
        <UploadRing progress={upload.progress} status={upload.status} />
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <KindIcon name={upload.name} />
          <MiddleTruncate text={upload.name} className="min-w-0 text-sm" />
        </div>
      </TableCell>
      <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
        {typeof upload.size === "number" ? formatBytes(upload.size) : "—"}
      </TableCell>
      <TableCell className="hidden text-xs text-muted-foreground tabular-nums sm:table-cell">
        <span
          className={cn(
            upload.status === "error" ? "normal-case" : "tabular-nums",
            "block truncate",
          )}
          title={upload.status === "uploading" && upload.detail ? upload.detail : inlineFailure}
        >
          {upload.status === "uploading"
            ? (upload.detail ?? `${Math.round(upload.progress * 100)}%`)
            : upload.status === "done"
              ? t("完成")
              : upload.status === "canceled"
                ? t("已取消")
                : (inlineFailure ?? "")}
        </span>
      </TableCell>
      <TableCell className="pr-3">
        <div className="flex h-6 items-center justify-end gap-1">
          {upload.status === "uploading" && onCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("取消上传")}
              title={t("取消上传")}
              onClick={() => onCancel(upload.id)}
            >
              <X />
            </Button>
          ) : null}
          {upload.status === "error" && onRetry && canRetry ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 px-1.5 text-[11px] font-medium text-foreground/80 hover:text-foreground"
              aria-label={t("重试")}
              title={t("重试")}
              onClick={() => onRetry(upload)}
            >
              {t("重试")}
            </Button>
          ) : null}
          {(upload.status === "error" || upload.status === "canceled") && onDismiss ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("移除")}
              title={t("移除")}
              onClick={() => onDismiss(upload.id)}
            >
              <X />
            </Button>
          ) : null}
          {upload.status === "done" ? (
            <span className="size-6 shrink-0" aria-hidden="true" />
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function ObjectsTable({
  folders,
  files,
  query,
  hasPrefix,
  selected,
  onSelectSet,
  onToggle,
  onToggleAll,
  onOpenFolder,
  onDeleteFolder,
  onDetails,
  onPreview,
  onMove,
  onCopy,
  onDownload,
  onCopyLink,
  onCopyMarkdown,
  onDelete,
  onDeleteSelected,
  onRenameInline,
  onMoveToFolder,
  busyKeys,
  onClearQuery,
  uploads = [],
  onCancelUpload,
  onRetryUpload,
  onDismissUpload,
}: ObjectsTableProps) {
  const { t } = useI18n();
  const [sort, setSort] = useState<SortState>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [dropFolderPrefix, setDropFolderPrefix] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameLockRef = useRef(false);
  const anchorFileKeyRef = useRef<string | null>(null);

  function toggleSort(field: FileSortField) {
    const firstDir: FileSortDir = field === "name" ? "asc" : "desc";
    const secondDir: FileSortDir = firstDir === "asc" ? "desc" : "asc";
    setSort((prev) => {
      if (!prev || prev.field !== field) return { field, dir: firstDir };
      if (prev.dir === firstDir) return { field, dir: secondDir };
      return null;
    });
  }

  const normalized = query.trim().toLowerCase();
  const visibleFolders = useMemo(() => {
    const filtered = normalized
      ? folders.filter((folder) => folder.name.toLowerCase().includes(normalized))
      : folders;
    return [...filtered].sort((a, b) =>
      sort?.field === "name" && sort.dir === "desc"
        ? b.name.localeCompare(a.name)
        : a.name.localeCompare(b.name),
    );
  }, [folders, normalized, sort]);

  const visibleFiles = useMemo(() => {
    const filtered = normalized
      ? files.filter((file) => file.name.toLowerCase().includes(normalized))
      : files;
    if (!sort) {
      return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }
    const mul = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sort.field === "size") return (a.size - b.size) * mul || a.name.localeCompare(b.name);
      if (sort.field === "lastModified") {
        const ta = a.lastModified ? Date.parse(a.lastModified) : 0;
        const tb = b.lastModified ? Date.parse(b.lastModified) : 0;
        return (ta - tb) * mul || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name) * mul;
    });
  }, [files, normalized, sort]);

  const visibleUploads = normalized
    ? uploads.filter((upload) => upload.name.toLowerCase().includes(normalized))
    : uploads;

  const fileRows = useMemo(
    () => [
      ...visibleUploads.map((upload) => ({ kind: "upload" as const, upload })),
      ...visibleFiles.map((file) => ({ kind: "file" as const, file })),
    ],
    [visibleFiles, visibleUploads],
  );

  // Upload rows are taller than the 40px file rows, so the list is only
  // windowed while no upload is in flight; otherwise every row is rendered.
  const windowed = visibleUploads.length === 0;
  const virtual = useVirtualRows<HTMLTableSectionElement>({
    count: windowed ? fileRows.length : 0,
    rowHeight: 40,
  });

  // Section 7: position bubble while dragging a long file table.
  const scrollExtras = useMemo<ScrollExtras | null>(() => {
    const totalCount = visibleFolders.length + fileRows.length;
    if (totalCount < 25) return null;

    const labelForName = (name: string): string => {
      const ch = name.trim().charAt(0).toUpperCase();
      if (!ch) return "#";
      if (/[A-Z0-9]/.test(ch)) return ch;
      return ch;
    };

    const labelForSize = (bytes: number): string => {
      if (bytes >= 1024 * 1024 * 1024) return "≥ 1 GB";
      if (bytes >= 100 * 1024 * 1024) return "≥ 100 MB";
      if (bytes >= 10 * 1024 * 1024) return "≥ 10 MB";
      if (bytes >= 1024 * 1024) return "≥ 1 MB";
      if (bytes >= 1024) return "≥ 1 KB";
      return "< 1 KB";
    };

    const labelForDate = (iso?: string): string => {
      if (!iso) return "—";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "—";
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    };

    return {
      resolveDragGroup: (viewportY, viewport) => {
        const tbody = virtual.ref.current;
        if (!tbody) return null;
        const tbodyRect = tbody.getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const targetClientY = vpRect.top + viewportY;
        if (targetClientY < tbodyRect.top && visibleFolders.length > 0) {
          return t("文件夹");
        }
        const offsetInBody = Math.max(0, targetClientY - tbodyRect.top);
        const fileIndex = Math.max(
          0,
          Math.min(fileRows.length - 1, Math.floor(offsetInBody / 40)),
        );
        const fileEntry = fileRows[fileIndex];
        if (!fileEntry) return visibleFolders.length > 0 ? t("文件夹") : null;
        if (fileEntry.kind === "upload") return t("上传中");
        if (sort?.field === "size") return labelForSize(fileEntry.file.size);
        if (sort?.field === "lastModified") return labelForDate(fileEntry.file.lastModified);
        return labelForName(fileEntry.file.name);
      },
    };
  }, [fileRows, sort, t, virtual.ref, visibleFolders.length]);

  useRegisterScrollExtras(scrollExtras);

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  const navigableItems = useMemo(
    () => [
      ...visibleFolders.map((folder) => ({
        id: `folder:${folder.prefix}`,
        kind: "folder" as const,
        folder,
      })),
      ...visibleFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
    ],
    [visibleFolders, visibleFiles],
  );

  if (focusedKey && !navigableItems.some((item) => item.id === focusedKey)) {
    setFocusedKey(null);
  }

  function startInlineRename(file: FileEntry) {
    if (busyKeys?.has(file.key)) return;
    if (!onRenameInline) {
      onMove(file);
      return;
    }
    renameLockRef.current = false;
    setRenamingKey(file.key);
    setRenameDraft(file.name);
    requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const dot = file.name.lastIndexOf(".");
      if (dot > 0) input.setSelectionRange(0, dot);
      else input.select();
    });
  }

  async function commitInlineRename(file: FileEntry) {
    if (renameLockRef.current) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === file.name || !onRenameInline) {
      setRenamingKey(null);
      return;
    }
    renameLockRef.current = true;
    setRenameBusy(true);
    try {
      const ok = await onRenameInline(file, trimmed, files);
      if (ok) setRenamingKey(null);
    } finally {
      renameLockRef.current = false;
      setRenameBusy(false);
    }
  }

  function handleFileRowClick(event: React.MouseEvent, file: FileEntry, rowId: string) {
    if (renamingKey === file.key || busyKeys?.has(file.key)) return;
    setFocusedKey(rowId);

    const isMeta = event.metaKey || event.ctrlKey;
    if (event.shiftKey && onSelectSet && anchorFileKeyRef.current) {
      const anchorIdx = visibleFiles.findIndex((f) => f.key === anchorFileKeyRef.current);
      const currentIdx = visibleFiles.findIndex((f) => f.key === file.key);
      if (anchorIdx !== -1 && currentIdx !== -1) {
        const [start, end] = anchorIdx < currentIdx ? [anchorIdx, currentIdx] : [currentIdx, anchorIdx];
        const next = isMeta ? new Set(selected) : new Set<string>();
        for (let i = start; i <= end; i += 1) {
          next.add(visibleFiles[i].key);
        }
        onSelectSet(next);
        return;
      }
    }

    anchorFileKeyRef.current = file.key;
    if (isMeta) {
      onToggle(file.key, !selected.has(file.key));
    } else if (onSelectSet) {
      onSelectSet(new Set([file.key]));
    }
  }

  const tableKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (renamingKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"]',
        )
      ) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        if (visibleFiles.length === 0) return;
        event.preventDefault();
        onToggleAll(true, visibleFiles.map((file) => file.key));
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (navigableItems.length === 0) return;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const currentIdx = focusedKey
          ? navigableItems.findIndex((item) => item.id === focusedKey)
          : -1;
        const nextIdx =
          event.key === "ArrowDown"
            ? Math.min(navigableItems.length - 1, currentIdx + 1)
            : currentIdx <= 0
              ? 0
              : currentIdx - 1;
        const nextItem = navigableItems[nextIdx];
        if (nextItem) {
          setFocusedKey(nextItem.id);
          rowRefs.current.get(nextItem.id)?.scrollIntoView({ block: "nearest" });
          if (onSelectSet) {
            if (nextItem.kind === "file") {
              if (event.shiftKey) {
                const next = new Set(selected);
                next.add(nextItem.file.key);
                onSelectSet(next);
              } else {
                anchorFileKeyRef.current = nextItem.file.key;
                onSelectSet(new Set([nextItem.file.key]));
              }
            } else if (!event.shiftKey) {
              onSelectSet(new Set());
            }
          }
        }
        return;
      }

      if (event.key === "Escape") {
        if (focusedKey) setFocusedKey(null);
        if (selected.size > 0 && onSelectSet) onSelectSet(new Set());
        return;
      }

      const activeItem = focusedKey
        ? navigableItems.find((item) => item.id === focusedKey)
        : undefined;

      if (event.key === "F2") {
        const targetFile =
          activeItem?.kind === "file"
            ? activeItem.file
            : selected.size === 1
              ? visibleFiles.find((f) => f.key === [...selected][0])
              : undefined;
        if (targetFile) {
          event.preventDefault();
          startInlineRename(targetFile);
        }
        return;
      }

      if (event.key === " ") {
        if (activeItem?.kind === "file") {
          event.preventDefault();
          onPreview(activeItem.file, visibleFiles);
          return;
        }
        if (selected.size === 1) {
          const singleKey = [...selected][0];
          const singleFile = visibleFiles.find((file) => file.key === singleKey);
          if (singleFile) {
            event.preventDefault();
            onPreview(singleFile, visibleFiles);
          }
        }
        return;
      }

      if (event.key === "Enter" && activeItem) {
        event.preventDefault();
        if (activeItem.kind === "folder") onOpenFolder(activeItem.folder.prefix);
        else onPreview(activeItem.file, visibleFiles);
        return;
      }

      if (event.key === "Backspace" || event.key === "Delete") {
        if (selected.size > 1 && onDeleteSelected) {
          event.preventDefault();
          onDeleteSelected();
          return;
        }
        if (selected.size === 1) {
          const onlyFile = visibleFiles.find((f) => f.key === [...selected][0]);
          if (onlyFile) {
            event.preventDefault();
            onDelete(onlyFile);
            return;
          }
        }
        if (activeItem) {
          event.preventDefault();
          if (activeItem.kind === "folder") onDeleteFolder(activeItem.folder);
          else onDelete(activeItem.file);
        }
      }
    }

    tableKeyDownRef.current = handleKeyDown;
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => tableKeyDownRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  if (folders.length + files.length === 0 && visibleUploads.length === 0) {
    return (
      <Empty className="bg-card/70">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderIcon size={20} />
          </EmptyMedia>
          <EmptyTitle>{t(hasPrefix ? "这里没有文件" : "这个桶是空的")}</EmptyTitle>
          <EmptyDescription>{t("拖入文件、按 ⌘V 粘贴上传，或点右上角上传。")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (visibleFolders.length + visibleFiles.length === 0 && visibleUploads.length === 0) {
    return (
      <Empty className="bg-card/70">
        <EmptyHeader>
          <EmptyTitle>{t("没有匹配项")}</EmptyTitle>
          <EmptyDescription>{t("换一个关键词试试。")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="secondary" size="sm" onClick={onClearQuery}>
            {t("清除筛选")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const allSelected =
    visibleFiles.length > 0 && visibleFiles.every((file) => selected.has(file.key));
  const someSelected = visibleFiles.some((file) => selected.has(file.key));

  const renderFileRow = (file: FileEntry) => {
    const rowId = `file:${file.key}`;
    const isFocused = focusedKey === rowId;
    const isRenaming = renamingKey === file.key;
    const isBusy = Boolean(busyKeys?.has(file.key));
    return (
            <ContextMenu key={file.key}>
              <ContextMenuTrigger asChild>
                <TableRow
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowId, el);
                    else rowRefs.current.delete(rowId);
                  }}
                  draggable={Boolean(onMoveToFolder) && !isRenaming && !isBusy}
                  onDragStart={(event) => {
                    if (!onMoveToFolder || isRenaming || isBusy) return;
                    const rawKeys = selected.has(file.key) ? [...selected] : [file.key];
                    const keys = rawKeys.filter((k) => !busyKeys?.has(k));
                    if (keys.length === 0) {
                      event.preventDefault();
                      return;
                    }
                    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(keys));
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={(event) => handleFileRowClick(event, file, rowId)}
                  onDoubleClick={(event) => {
                    if (isRenaming || isBusy) return;
                    event.stopPropagation();
                    onPreview(file, visibleFiles);
                  }}
                  className={cn(
                    "group/row select-none border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35 data-[state=selected]:bg-[var(--brand-soft)]/55",
                    isFocused && !selected.has(file.key) && "bg-muted/45",
                    isBusy && "pointer-events-none opacity-55",
                  )}
                  aria-busy={isBusy || undefined}
                  data-state={selected.has(file.key) ? "selected" : undefined}
                >
              <TableCell
                className="pl-3.5"
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                {isBusy ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
                ) : (
                  <Checkbox
                    checked={selected.has(file.key)}
                    onCheckedChange={(value) => {
                      anchorFileKeyRef.current = file.key;
                      onToggle(file.key, value === true);
                    }}
                    aria-label={t("选择 {name}", { name: file.name })}
                  />
                )}
              </TableCell>
              <TableCell>
                {isRenaming ? (
                  <div
                    className="flex min-w-0 items-center gap-2.5"
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                  >
                    <KindIcon name={file.name} />
                    <input
                      ref={renameInputRef}
                      value={renameDraft}
                      disabled={renameBusy}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void commitInlineRename(file);
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setRenamingKey(null);
                        }
                      }}
                      onBlur={() => void commitInlineRename(file)}
                      className="h-6 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground outline-none ring-2 ring-ring/30"
                      aria-label={t("重命名")}
                    />
                  </div>
                ) : (
                  <div className="flex w-full min-w-0 items-center gap-2.5">
                    <KindIcon name={file.name} />
                    <span className="truncate text-sm">{file.name}</span>
                  </div>
                )}
              </TableCell>
              <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                {formatBytes(file.size)}
              </TableCell>
              <TableCell className="hidden text-xs text-muted-foreground tabular-nums sm:table-cell">
                {formatDate(file.lastModified)}
              </TableCell>
              <TableCell
                className="pr-3"
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <div
                  className={cn(
                    "flex items-center justify-end gap-0.5 transition-opacity duration-150",
                    isFocused
                      ? "opacity-100"
                      : "opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                    aria-label={t("分享链接")}
                    title={t("分享链接")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onCopyLink(file);
                    }}
                  >
                    <Link2 />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                    aria-label={t("下载")}
                    title={t("下载")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDownload(file);
                    }}
                  >
                    <Download />
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:text-foreground"
                        aria-label={t("操作 {name}", { name: file.name })}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56 whitespace-nowrap">
                      <DropdownMenuItem onSelect={() => onDetails(file)}>
                        <Info /> {t("详情")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onPreview(file, visibleFiles)}>
                        <Eye /> {t("预览")}
                      </DropdownMenuItem>
                      {onRenameInline ? (
                        <DropdownMenuItem onSelect={() => startInlineRename(file)}>
                          <Pencil /> {t("重命名")}
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem onSelect={() => onMove(file)}>
                        <FolderInput /> {t(onRenameInline ? "移动到…" : "重命名 / 移动")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onCopy(file)}>
                        <Copy /> {t("复制到")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onCopyLink(file)}>
                        <Link2 /> {t("分享链接")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onCopyMarkdown(file)}>
                        <FileText /> {t("复制 Markdown")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onDownload(file)}>
                        <Download /> {t("下载")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => onDelete(file)}>
                        <Trash2 /> {t("删除")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </TableCell>
                </TableRow>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-56 whitespace-nowrap">
                <ContextMenuItem onSelect={() => onDetails(file)}>
                  <Info /> {t("详情")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onPreview(file, visibleFiles)}>
                  <Eye /> {t("预览")}
                  <ContextMenuShortcut>Space</ContextMenuShortcut>
                </ContextMenuItem>
                {onRenameInline ? (
                  <ContextMenuItem onSelect={() => startInlineRename(file)}>
                    <Pencil /> {t("重命名")}
                    <ContextMenuShortcut>F2</ContextMenuShortcut>
                  </ContextMenuItem>
                ) : null}
                <ContextMenuItem onSelect={() => onMove(file)}>
                  <FolderInput /> {t(onRenameInline ? "移动到…" : "重命名 / 移动")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onCopy(file)}>
                  <Copy /> {t("复制到")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onCopyLink(file)}>
                  <Link2 /> {t("复制链接")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onCopyMarkdown(file)}>
                  <FileText /> {t("复制 Markdown")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onDownload(file)}>
                  <Download /> {t("下载")}
                  <ContextMenuShortcut>⌘⇧E</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem variant="destructive" onSelect={() => onDelete(file)}>
                  <Trash2 /> {t("删除")}
                  <ContextMenuShortcut>⌫</ContextMenuShortcut>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
    );
  };

  const sortIcon = (field: FileSortField) => {
    if (!sort || sort.field !== field) return null;
    return sort.dir === "asc" ? (
      <ArrowUp className="size-3 shrink-0" />
    ) : (
      <ArrowDown className="size-3 shrink-0" />
    );
  };

  return (
    <div className="rounded-xl border border-border/80 bg-card">
      <Table>
        <TableHeader>
          <TableRow className="border-b border-border/60 bg-muted/25 hover:bg-muted/25">
            <TableHead className="w-11 pl-3.5 text-xs font-medium text-muted-foreground">
              <Checkbox
                checked={allSelected ? true : someSelected ? "indeterminate" : false}
                onCheckedChange={(value) =>
                  onToggleAll(value === true, visibleFiles.map((file) => file.key))
                }
                aria-label={t("全选当前列出的文件")}
              />
            </TableHead>
            <TableHead className="text-xs font-medium text-muted-foreground">
              <button
                type="button"
                onClick={() => toggleSort("name")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                  sort?.field === "name" && "text-foreground",
                )}
              >
                {t("名称")}
                {sortIcon("name")}
              </button>
            </TableHead>
            <TableHead className="w-20 text-right text-xs font-medium text-muted-foreground sm:w-24">
              <button
                type="button"
                onClick={() => toggleSort("size")}
                className={cn(
                  "ml-auto inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                  sort?.field === "size" && "text-foreground",
                )}
              >
                {sortIcon("size")}
                {t("大小")}
              </button>
            </TableHead>
            <TableHead className="hidden w-32 text-xs font-medium text-muted-foreground sm:table-cell">
              <button
                type="button"
                onClick={() => toggleSort("lastModified")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                  sort?.field === "lastModified" && "text-foreground",
                )}
              >
                {t("修改时间")}
                {sortIcon("lastModified")}
              </button>
            </TableHead>
            <TableHead className="w-24 pr-3" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {visibleFolders.map((folder) => {
            const rowId = `folder:${folder.prefix}`;
            const isFocused = focusedKey === rowId;
            const isDropTarget = dropFolderPrefix === folder.prefix;
            return (
            <ContextMenu key={folder.prefix}>
              <ContextMenuTrigger asChild>
                <TableRow
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowId, el);
                    else rowRefs.current.delete(rowId);
                  }}
                  onClick={() => {
                    setFocusedKey(rowId);
                    if (onSelectSet) onSelectSet(new Set());
                  }}
                  onDoubleClick={() => onOpenFolder(folder.prefix)}
                  onDragOver={(event) => {
                    if (!onMoveToFolder) return;
                    if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    if (dropFolderPrefix !== folder.prefix) setDropFolderPrefix(folder.prefix);
                  }}
                  onDragLeave={() => {
                    if (dropFolderPrefix === folder.prefix) setDropFolderPrefix(null);
                  }}
                  onDrop={(event) => {
                    if (!onMoveToFolder) return;
                    const raw = event.dataTransfer.getData(DRAG_MIME);
                    setDropFolderPrefix(null);
                    if (!raw) return;
                    event.preventDefault();
                    try {
                      const keySet = new Set(JSON.parse(raw) as string[]);
                      const targets = files.filter(
                        (f) => keySet.has(f.key) && !busyKeys?.has(f.key),
                      );
                      if (targets.length > 0) void onMoveToFolder(targets, folder.prefix);
                    } catch {
                      // Ignore malformed drag payload
                    }
                  }}
                  className={cn(
                    "group/row select-none border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35",
                    isFocused && "bg-muted/45",
                    isDropTarget && "bg-[var(--brand-soft)]/75 ring-1 ring-inset ring-[var(--brand)]/50",
                  )}
                >
              <TableCell className="pl-3.5" />
              <TableCell>
                <div className="flex w-full min-w-0 items-center gap-2.5">
                  <FolderIcon size={16} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm font-medium">{folder.name}</span>
                </div>
              </TableCell>
              <TableCell className="text-right text-xs text-muted-foreground">—</TableCell>
              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">—</TableCell>
              <TableCell className="pr-3">
                <div
                  className={cn(
                    "flex items-center justify-end transition-opacity duration-150",
                    isFocused
                      ? "opacity-100"
                      : "opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
                  )}
                >
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:text-foreground"
                        aria-label={t("操作 {name}", { name: folder.name })}
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56 whitespace-nowrap">
                      <DropdownMenuItem onSelect={() => onOpenFolder(folder.prefix)}>
                        <FolderOpen /> {t("打开")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => onDeleteFolder(folder)}
                      >
                        <Trash2 /> {t("删除文件夹")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </TableCell>
                </TableRow>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-56 whitespace-nowrap">
                <ContextMenuItem onSelect={() => onOpenFolder(folder.prefix)}>
                  <FolderOpen /> {t("打开")}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  variant="destructive"
                  onSelect={() => onDeleteFolder(folder)}
                >
                  <Trash2 /> {t("删除文件夹")}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
            );
          })}
        </TableBody>

        <TableBody ref={virtual.ref}>
          {windowed ? (
            <>
              {virtual.paddingTop > 0 ? (
                <tr aria-hidden="true" className="border-0">
                  <td colSpan={5} className="p-0" style={{ height: virtual.paddingTop }} />
                </tr>
              ) : null}
              {fileRows
                .slice(virtual.start, virtual.end)
                .map((row) => (row.kind === "file" ? renderFileRow(row.file) : null))}
              {virtual.paddingBottom > 0 ? (
                <tr aria-hidden="true" className="border-0">
                  <td colSpan={5} className="p-0" style={{ height: virtual.paddingBottom }} />
                </tr>
              ) : null}
            </>
          ) : (
            fileRows.map((row) =>
              row.kind === "upload" ? (
                <UploadRow
                  key={`upload-${row.upload.id}`}
                  upload={row.upload}
                  onCancel={onCancelUpload}
                  onRetry={onRetryUpload}
                  onDismiss={onDismissUpload}
                />
              ) : (
                renderFileRow(row.file)
              ),
            )
          )}
        </TableBody>
      </Table>
    </div>
  );
}
