import { useEffect, useMemo, useRef, useState } from "react";

import { useVirtualRows } from "@/hooks/useVirtualRows";

import { useI18n } from "@/lib/i18n";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Info,
  Link2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { fileKind, formatBytes, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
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

type ObjectsTableProps = {
  folders: FolderEntry[];
  files: FileEntry[];
  query: string;
  hasPrefix: boolean;
  selected: Set<string>;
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
  if (status === "error" || status === "canceled") {
    return <AlertCircle className="size-4 text-destructive" aria-hidden="true" />;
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
  return (
    <TableRow
      className={cn(
        "loading-enter h-[49px] border-b border-border/40 transition-colors duration-[var(--duration-sm)] last:border-0",
        upload.status === "error" && "bg-destructive/5",
        upload.status === "done" && "bg-emerald-500/5",
      )}
      aria-busy={upload.status === "uploading"}
      title={upload.error}
    >
      <TableCell className="pl-3.5">
        <UploadRing progress={upload.progress} status={upload.status} />
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <KindIcon name={upload.name} />
          <span className="truncate text-sm">{upload.name}</span>
        </div>
      </TableCell>
      <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
        {typeof upload.size === "number" ? formatBytes(upload.size) : "—"}
      </TableCell>
      <TableCell className="hidden text-xs text-muted-foreground tabular-nums sm:table-cell">
        {upload.status === "uploading"
          ? `${Math.round(upload.progress * 100)}%`
          : upload.status === "done"
            ? t("完成")
            : upload.status === "canceled"
              ? t("已取消")
              : t("失败")}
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
          {upload.status === "error" && onRetry ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("重试")}
              title={t("重试")}
              onClick={() => onRetry(upload)}
            >
              <RotateCcw />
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
  onClearQuery,
  uploads = [],
  onCancelUpload,
  onRetryUpload,
  onDismissUpload,
}: ObjectsTableProps) {
  const normalized = query.trim().toLowerCase();
  const visibleFolders = normalized
    ? folders.filter((folder) => folder.name.toLowerCase().includes(normalized))
    : folders;
  const visibleFiles = normalized
    ? files.filter((file) => file.name.toLowerCase().includes(normalized))
    : files;
  const visibleUploads = normalized
    ? uploads.filter((upload) => upload.name.toLowerCase().includes(normalized))
    : uploads;
  const { t } = useI18n();
  const fileRows = [
    ...visibleFiles.map((file) => ({ kind: "file" as const, file })),
    ...visibleUploads.map((upload) => ({ kind: "upload" as const, upload })),
  ].sort((left, right) => {
    const leftName = left.kind === "file" ? left.file.name : left.upload.name;
    const rightName = right.kind === "file" ? right.file.name : right.upload.name;
    return leftName.localeCompare(rightName);
  });

  // Upload rows are taller than the 40px file rows, so the list is only
  // windowed while no upload is in flight; otherwise every row is rendered.
  const windowed = visibleUploads.length === 0;
  const virtual = useVirtualRows<HTMLTableSectionElement>({
    count: windowed ? fileRows.length : 0,
    rowHeight: 40,
  });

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

  useEffect(() => {
    if (focusedKey && !navigableItems.some((item) => item.id === focusedKey)) {
      setFocusedKey(null);
    }
  }, [focusedKey, navigableItems]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;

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
        }
        return;
      }

      if (event.key === "Escape" && focusedKey) {
        setFocusedKey(null);
        return;
      }

      const activeItem = focusedKey
        ? navigableItems.find((item) => item.id === focusedKey)
        : undefined;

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

      if ((event.key === "Backspace" || event.key === "Delete") && activeItem) {
        event.preventDefault();
        if (activeItem.kind === "folder") onDeleteFolder(activeItem.folder);
        else onDelete(activeItem.file);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    focusedKey,
    navigableItems,
    onDelete,
    onDeleteFolder,
    onOpenFolder,
    onPreview,
    onToggleAll,
    selected,
    visibleFiles,
  ]);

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
    return (
            <ContextMenu key={file.key}>
              <ContextMenuTrigger asChild>
                <TableRow
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowId, el);
                    else rowRefs.current.delete(rowId);
                  }}
                  onClick={() => setFocusedKey(rowId)}
                  className={cn(
                    "group/row border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35 data-[state=selected]:bg-[var(--brand-soft)]/55",
                    isFocused && "bg-muted/45",
                  )}
                  data-state={selected.has(file.key) ? "selected" : undefined}
                >
              <TableCell className="pl-3.5">
                <Checkbox
                  checked={selected.has(file.key)}
                  onCheckedChange={(value) => onToggle(file.key, value === true)}
                  aria-label={t("选择 {name}", { name: file.name })}
                />
              </TableCell>
              <TableCell>
                <button
                  type="button"
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 text-left"
                  onClick={(event) => {
                    event.stopPropagation();
                    setFocusedKey(rowId);
                    onPreview(file, visibleFiles);
                  }}
                >
                  <KindIcon name={file.name} />
                  <span className="truncate text-sm">{file.name}</span>
                </button>
              </TableCell>
              <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                {formatBytes(file.size)}
              </TableCell>
              <TableCell className="hidden text-xs text-muted-foreground tabular-nums sm:table-cell">
                {formatDate(file.lastModified)}
              </TableCell>
              <TableCell className="pr-3">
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
                      <DropdownMenuItem onSelect={() => onMove(file)}>
                        <Pencil /> {t("重命名 / 移动")}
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
                <ContextMenuItem onSelect={() => onMove(file)}>
                  <Pencil /> {t("重命名 / 移动")}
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

  return (
    <div className="overflow-x-auto rounded-xl border border-border/80 bg-card">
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
            <TableHead className="text-xs font-medium text-muted-foreground">{t("名称")}</TableHead>
            <TableHead className="w-20 text-right text-xs font-medium text-muted-foreground sm:w-24">{t("大小")}</TableHead>
            <TableHead className="hidden w-32 text-xs font-medium text-muted-foreground sm:table-cell">{t("修改时间")}</TableHead>
            <TableHead className="w-24 pr-3" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {visibleFolders.map((folder) => {
            const rowId = `folder:${folder.prefix}`;
            const isFocused = focusedKey === rowId;
            return (
            <ContextMenu key={folder.prefix}>
              <ContextMenuTrigger asChild>
                <TableRow
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowId, el);
                    else rowRefs.current.delete(rowId);
                  }}
                  onClick={() => setFocusedKey(rowId)}
                  className={cn(
                    "group/row border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35",
                    isFocused && "bg-muted/45",
                  )}
                >
              <TableCell className="pl-3.5" />
              <TableCell>
                <button
                  type="button"
                  className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 text-left"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenFolder(folder.prefix);
                  }}
                >
                  <FolderIcon size={16} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm font-medium">{folder.name}</span>
                </button>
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
