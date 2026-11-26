import { useEffect } from "react";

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
  onPreview: (file: FileEntry) => void;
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
      <TableCell>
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
      <TableCell>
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

  if (folders.length + files.length === 0 && visibleUploads.length === 0) {
    return (
      <Empty className="bg-card/70">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderIcon size={20} />
          </EmptyMedia>
          <EmptyTitle>{t(hasPrefix ? "这里没有文件" : "这个桶是空的")}</EmptyTitle>
          <EmptyDescription>{t("拖入文件，或从上面的按钮上传。")}</EmptyDescription>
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

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "a") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;
      if (visibleFiles.length === 0) return;
      event.preventDefault();
      onToggleAll(true, visibleFiles.map((file) => file.key));
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onToggleAll, visibleFiles]);

  const renderFileRow = (file: FileEntry) => (
            <ContextMenu key={file.key}>
              <ContextMenuTrigger asChild>
                <TableRow
                  className="border-b border-border/40 last:border-0"
                  data-state={selected.has(file.key) ? "selected" : undefined}
                >
              <TableCell>
                <Checkbox
                  checked={selected.has(file.key)}
                  onCheckedChange={(value) => onToggle(file.key, value === true)}
                  aria-label={t("选择 {name}", { name: file.name })}
                />
              </TableCell>
              <TableCell>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 text-left"
                  onClick={() => onPreview(file)}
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
              <TableCell>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={t("操作 {name}", { name: file.name })}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56 whitespace-nowrap">
                    <DropdownMenuItem onSelect={() => onDetails(file)}>
                      <Info /> {t("详情")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onPreview(file)}>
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
              </TableCell>
                </TableRow>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-56 whitespace-nowrap">
                <ContextMenuItem onSelect={() => onDetails(file)}>
                  <Info /> {t("详情")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onPreview(file)}>
                  <Eye /> {t("预览")}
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

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card p-2">
      <Table>
        <TableHeader>
          <TableRow className="border-b border-border/50 bg-muted/20 hover:bg-muted/20">
            <TableHead className="w-10 text-xs font-medium text-muted-foreground">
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
            <TableHead className="w-12" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {visibleFolders.map((folder) => (
            <ContextMenu key={folder.prefix}>
              <ContextMenuTrigger asChild>
                <TableRow className="border-b border-border/40 last:border-0">
              <TableCell />
              <TableCell>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 text-left"
                  onClick={() => onOpenFolder(folder.prefix)}
                >
                  <FolderIcon size={16} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm">{folder.name}</span>
                </button>
              </TableCell>
              <TableCell className="text-right text-xs text-muted-foreground">—</TableCell>
              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">—</TableCell>
              <TableCell>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={t("操作 {name}", { name: folder.name })}>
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
          ))}

          {fileRows.map((row) =>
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
          )}
        </TableBody>
      </Table>
    </div>
  );
}
