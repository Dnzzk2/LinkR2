import { useEffect, useMemo, useRef, useState } from "react";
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
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { api } from "@/lib/api";
import { fileKind, formatBytes, formatDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { buildPublicUrl } from "@/lib/paths";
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

type ObjectsGridProps = {
  bucket: string;
  publicBaseUrl?: string;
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

const THUMB_TTL_MS = 10 * 60 * 1000;
const THUMB_MAX_ENTRIES = 120;
const thumbCache = new Map<string, { url: string; expiresAt: number }>();
const inflightThumbs = new Map<string, Promise<string | null>>();

/** Clear cached presigned image thumbnail URLs when the vault locks. */
export function clearThumbnailCache(): void {
  thumbCache.clear();
  inflightThumbs.clear();
}

function getCachedThumbnail(cacheKey: string): string | null {
  const entry = thumbCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    thumbCache.delete(cacheKey);
    return null;
  }
  thumbCache.delete(cacheKey);
  thumbCache.set(cacheKey, entry);
  return entry.url;
}

function setCachedThumbnail(cacheKey: string, url: string): void {
  thumbCache.delete(cacheKey);
  thumbCache.set(cacheKey, { url, expiresAt: Date.now() + THUMB_TTL_MS });
  while (thumbCache.size > THUMB_MAX_ENTRIES) {
    const oldest = thumbCache.keys().next().value;
    if (!oldest) break;
    thumbCache.delete(oldest);
  }
}

function useThumbnailUrl(
  bucket: string,
  file: FileEntry,
  publicBaseUrl: string | undefined,
  cardRef: React.RefObject<HTMLDivElement | null>,
): string | null {
  const isImage = fileKind(file.name) === "image";
  const cacheKey = `${bucket}:${file.key}:${file.etag ?? `${file.lastModified}:${file.size}`}`;

  const [url, setUrl] = useState<string | null>(() => {
    if (!isImage) return null;
    if (publicBaseUrl) return buildPublicUrl(publicBaseUrl, file.key);
    return getCachedThumbnail(cacheKey);
  });

  useEffect(() => {
    if (!isImage) {
      setUrl(null);
      return;
    }
    if (publicBaseUrl) {
      setUrl(buildPublicUrl(publicBaseUrl, file.key));
      return;
    }
    const cached = getCachedThumbnail(cacheKey);
    if (cached) {
      setUrl(cached);
      return;
    }

    let cancelled = false;
    const node = cardRef.current;
    if (!node) return;

    const load = () => {
      let pending = inflightThumbs.get(cacheKey);
      if (!pending) {
        pending = api
          .presignDownload(bucket, file.key, false, { expiresIn: 900 })
          .then((result) => {
            setCachedThumbnail(cacheKey, result.url);
            return result.url;
          })
          .catch(() => null)
          .finally(() => {
            inflightThumbs.delete(cacheKey);
          });
        inflightThumbs.set(cacheKey, pending);
      }
      void pending.then((resolved) => {
        if (!cancelled && resolved) setUrl(resolved);
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [bucket, cacheKey, cardRef, file.key, isImage, publicBaseUrl]);

  return url;
}

function extensionBadge(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "FILE";
  return name.slice(dot + 1).toUpperCase().slice(0, 6);
}

function KindIconLarge({ name }: { name: string }) {
  const kind = fileKind(name);
  const size = 28;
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
  return <span className="text-muted-foreground">{icon}</span>;
}

function TactileFolderCard({
  folder,
  isFocused,
  itemRef,
  onFocusRow,
  onOpenFolder,
  onDeleteFolder,
}: {
  folder: FolderEntry;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
}) {
  const { t } = useI18n();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={itemRef}
          role="button"
          tabIndex={0}
          onClick={() => {
            onFocusRow();
            onOpenFolder(folder.prefix);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenFolder(folder.prefix);
            }
          }}
          className={cn(
            "group/folder relative flex cursor-pointer flex-col text-left outline-none select-none transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.985]",
            isFocused &&
              "rounded-[18px] ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background",
          )}
        >
          <div className="relative aspect-[1.22/1] w-full pt-2">
            {/* Back folder plate + macOS top-left tab */}
            <div
              aria-hidden="true"
              className="absolute top-[6%] left-0 h-[18%] w-[42%] rounded-t-[10px] bg-[#a7cdfa] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:bg-[#2f4e79] dark:shadow-[inset_0_1px_0_rgba(191,213,244,0.28)]"
            />
            <div
              aria-hidden="true"
              className="absolute inset-x-0 top-[14%] bottom-0 rounded-[16px] rounded-tl-[4px] bg-gradient-to-b from-[#a7cdfa] to-[#7fb2f3] shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] dark:from-[#2f4e79] dark:to-[#1d314f] dark:shadow-[inset_0_1px_0_rgba(191,213,244,0.28)]"
            />

            {/* Two peeking miniature paper sheets */}
            <div
              aria-hidden="true"
              className="absolute top-[10%] left-[10%] flex h-[58%] w-[44%] -rotate-[5deg] flex-col gap-1.5 rounded-[8px] bg-white/95 p-2.5 shadow-[0_2px_6px_rgba(15,35,70,0.12)] ring-1 ring-black/[0.04] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/folder:-translate-y-2.5 group-hover/folder:-rotate-[8deg] motion-reduce:transition-none dark:bg-[#dce8f8]/88 dark:shadow-[0_2px_8px_rgba(0,0,0,0.35)]"
            >
              <span className="h-[2.5px] w-4/5 rounded-full bg-slate-300/80 dark:bg-slate-600/40" />
              <span className="h-[2.5px] w-3/5 rounded-full bg-slate-300/70 dark:bg-slate-600/35" />
              <span className="h-[2.5px] w-2/3 rounded-full bg-slate-300/60 dark:bg-slate-600/30" />
            </div>

            <div
              aria-hidden="true"
              className="absolute top-[13%] right-[9%] flex h-[56%] w-[44%] rotate-[2deg] flex-col gap-1.5 rounded-[8px] bg-white/95 p-2.5 shadow-[0_2px_6px_rgba(15,35,70,0.12)] ring-1 ring-black/[0.04] transition-transform delay-[25ms] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/folder:-translate-y-1.5 group-hover/folder:rotate-[5deg] motion-reduce:transition-none dark:bg-[#dce8f8]/88 dark:shadow-[0_2px_8px_rgba(0,0,0,0.35)]"
            >
              <span className="h-[2.5px] w-3/4 rounded-full bg-slate-300/80 dark:bg-slate-600/40" />
              <span className="h-[2.5px] w-1/2 rounded-full bg-slate-300/70 dark:bg-slate-600/35" />
              <span className="h-[2.5px] w-4/5 rounded-full bg-slate-300/60 dark:bg-slate-600/30" />
            </div>

            {/* Front frosted acrylic pocket */}
            <div className="origin-bottom absolute inset-x-0 bottom-0 flex h-[76%] flex-col justify-between rounded-[16px] bg-gradient-to-b from-[#9dc8fa]/82 via-[#7eb3f5]/88 to-[#679fe9]/94 p-3.5 backdrop-blur-[8px] shadow-[inset_0_1.5px_0_rgba(255,255,255,0.68),inset_0_-1px_0_rgba(30,64,120,0.16),0_8px_20px_-8px_rgba(62,112,188,0.38)] transition-[transform,box-shadow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/folder:[transform:perspective(640px)_rotateX(-8deg)] group-hover/folder:shadow-[inset_0_1.5px_0_rgba(255,255,255,0.75),inset_0_-1px_0_rgba(30,64,120,0.16),0_14px_28px_-8px_rgba(62,112,188,0.48)] motion-reduce:group-hover/folder:transform-none dark:from-[#3d6396]/78 dark:via-[#2a4770]/86 dark:to-[#1d3456]/92 dark:shadow-[inset_0_1px_0_rgba(191,213,244,0.38),inset_0_-1px_0_rgba(0,0,0,0.4),0_10px_22px_-10px_rgba(0,0,0,0.55)]">
              <div className="flex items-start justify-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("操作 {name}", { name: folder.name })}
                      onClick={(event) => event.stopPropagation()}
                      className={cn(
                        "rounded-full text-white/85 transition-opacity duration-150 hover:bg-white/20 hover:text-white",
                        isFocused
                          ? "opacity-100"
                          : "opacity-0 group-hover/folder:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
                      )}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48 whitespace-nowrap">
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

              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold tracking-tight text-white drop-shadow-[0_1px_1px_rgba(15,35,70,0.22)]">
                  {folder.name}
                </p>
                <p className="mt-0.5 text-[10px] text-white/75">{t("文件夹")}</p>
                <div className="mt-2 space-y-[3px]" aria-hidden="true">
                  <div className="h-px bg-black/10 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
                  <div className="h-px bg-black/10 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-52 whitespace-nowrap">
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
}

function FileGridCard({
  bucket,
  publicBaseUrl,
  file,
  isSelected,
  isFocused,
  itemRef,
  onFocusRow,
  onToggle,
  onDetails,
  onPreview,
  onMove,
  onCopy,
  onDownload,
  onCopyLink,
  onCopyMarkdown,
  onDelete,
}: {
  bucket: string;
  publicBaseUrl?: string;
  file: FileEntry;
  isSelected: boolean;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
  onToggle: (key: string, selected: boolean) => void;
  onDetails: (file: FileEntry) => void;
  onPreview: (file: FileEntry) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onCopyLink: (file: FileEntry) => void;
  onCopyMarkdown: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
}) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const thumbUrl = useThumbnailUrl(bucket, file, publicBaseUrl, cardRef);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
  }, [thumbUrl]);

  const showImage = Boolean(thumbUrl && !imgError);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={(el) => {
            cardRef.current = el;
            itemRef(el);
          }}
          role="button"
          tabIndex={0}
          onClick={() => {
            onFocusRow();
            onPreview(file);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onPreview(file);
            }
          }}
          className={cn(
            "group/card relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-border/75 bg-card text-left outline-none transition-[border-color,box-shadow,transform] duration-200 hover:border-border hover:shadow-md active:scale-[0.99]",
            isSelected &&
              "border-[var(--brand)]/60 bg-[var(--brand-soft)]/25 ring-1 ring-[var(--brand)]/40",
            isFocused &&
              "ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background",
          )}
        >
          <div className="relative aspect-[1.22/1] w-full overflow-hidden bg-muted/35">
            {showImage ? (
              <img
                src={thumbUrl!}
                alt={file.name}
                loading="lazy"
                decoding="async"
                onLoad={() => setImgLoaded(true)}
                onError={() => setImgError(true)}
                className={cn(
                  "h-full w-full object-cover transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/card:scale-[1.04]",
                  imgLoaded ? "opacity-100" : "opacity-0",
                )}
              />
            ) : null}

            {!showImage || !imgLoaded ? (
              <div
                className={cn(
                  "flex h-full w-full items-center justify-center p-4",
                  showImage && "absolute inset-0",
                )}
              >
                <div className="relative flex h-[78%] w-[64%] flex-col items-center justify-center gap-2 rounded-xl border border-border/70 bg-background/95 shadow-xs transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/card:-translate-y-1 motion-reduce:transition-none">
                  <KindIconLarge name={file.name} />
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wide text-muted-foreground">
                    {extensionBadge(file.name)}
                  </span>
                </div>
              </div>
            ) : null}

            {/* Top-left selection checkbox */}
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "absolute top-2.5 left-2.5 z-10 flex size-6 items-center justify-center rounded-md bg-background/85 shadow-xs ring-1 ring-border/50 backdrop-blur-sm transition-opacity duration-150",
                isSelected || isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/card:opacity-100 focus-within:opacity-100",
              )}
            >
              <Checkbox
                checked={isSelected}
                onCheckedChange={(value) => onToggle(file.key, value === true)}
                aria-label={t("选择 {name}", { name: file.name })}
              />
            </div>

            {/* Top-right hover quick actions */}
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "absolute top-2.5 right-2.5 z-10 flex items-center gap-0.5 rounded-lg bg-background/88 p-0.5 shadow-xs ring-1 ring-border/60 backdrop-blur-md transition-opacity duration-150",
                isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/card:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t("分享链接")}
                title={t("分享链接")}
                onClick={() => onCopyLink(file)}
              >
                <Link2 />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t("下载")}
                title={t("下载")}
                onClick={() => onDownload(file)}
              >
                <Download />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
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
            </div>
          </div>

          <div className="border-t border-border/50 px-3 py-2.5">
            <p className="truncate text-xs font-medium text-foreground">{file.name}</p>
            <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
              <span>{formatBytes(file.size)}</span>
              <span>{formatDate(file.lastModified)}</span>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-56 whitespace-nowrap">
        <ContextMenuItem onSelect={() => onDetails(file)}>
          <Info /> {t("详情")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onPreview(file)}>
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
}

function UploadGridCard({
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
  const percent = Math.round(upload.progress * 100);

  return (
    <div
      className={cn(
        "loading-enter relative flex flex-col overflow-hidden rounded-2xl border border-border/75 bg-card",
        upload.status === "error" && "border-destructive/40 bg-destructive/5",
        upload.status === "done" && "border-emerald-500/40 bg-emerald-500/5",
      )}
      aria-busy={upload.status === "uploading"}
      title={upload.error}
    >
      <div className="relative flex aspect-[1.22/1] w-full flex-col items-center justify-center gap-2.5 bg-muted/25 p-4">
        {upload.status === "done" ? (
          <CheckCircle2 className="size-7 text-emerald-600 dark:text-emerald-400" />
        ) : upload.status === "error" || upload.status === "canceled" ? (
          <AlertCircle className="size-7 text-destructive" />
        ) : (
          <div className="flex flex-col items-center gap-2">
            <KindIconLarge name={upload.name} />
            <span className="text-xs font-medium text-foreground tabular-nums">
              {percent}%
            </span>
          </div>
        )}

        <div className="absolute top-2.5 right-2.5 flex items-center gap-1">
          {upload.status === "uploading" && onCancel ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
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
              size="icon-xs"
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
              size="icon-xs"
              aria-label={t("移除")}
              title={t("移除")}
              onClick={() => onDismiss(upload.id)}
            >
              <X />
            </Button>
          ) : null}
        </div>

        {upload.status === "uploading" ? (
          <div className="absolute inset-x-4 bottom-3 h-1 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-[var(--brand)] transition-[width] duration-200 ease-[var(--ease-out)]"
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : null}
      </div>

      <div className="border-t border-border/50 px-3 py-2.5">
        <p className="truncate text-xs font-medium text-foreground">{upload.name}</p>
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
          <span>
            {typeof upload.size === "number" ? formatBytes(upload.size) : "—"}
          </span>
          <span>
            {upload.status === "uploading"
              ? `${percent}%`
              : upload.status === "done"
                ? t("完成")
                : upload.status === "canceled"
                  ? t("已取消")
                  : t("失败")}
          </span>
        </div>
      </div>
    </div>
  );
}

export function ObjectsGrid({
  bucket,
  publicBaseUrl,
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
}: ObjectsGridProps) {
  const { t } = useI18n();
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

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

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
    function getGridColumnCount(): number {
      const el = gridRef.current;
      if (!el) return 1;
      const cols = window.getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean).length;
      return Math.max(1, cols);
    }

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

      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowUp"
      ) {
        event.preventDefault();
        const cols = getGridColumnCount();
        const delta =
          event.key === "ArrowRight"
            ? 1
            : event.key === "ArrowLeft"
              ? -1
              : event.key === "ArrowDown"
                ? cols
                : -cols;
        const currentIdx = focusedKey
          ? navigableItems.findIndex((item) => item.id === focusedKey)
          : -1;
        const nextIdx =
          currentIdx === -1
            ? 0
            : Math.max(0, Math.min(navigableItems.length - 1, currentIdx + delta));
        const nextItem = navigableItems[nextIdx];
        if (nextItem) {
          setFocusedKey(nextItem.id);
          itemRefs.current.get(nextItem.id)?.scrollIntoView({ block: "nearest" });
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
          onPreview(activeItem.file);
          return;
        }
        if (selected.size === 1) {
          const singleKey = [...selected][0];
          const singleFile = visibleFiles.find((file) => file.key === singleKey);
          if (singleFile) {
            event.preventDefault();
            onPreview(singleFile);
          }
        }
        return;
      }

      if (event.key === "Enter" && activeItem) {
        event.preventDefault();
        if (activeItem.kind === "folder") onOpenFolder(activeItem.folder.prefix);
        else onPreview(activeItem.file);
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

  return (
    <div className="space-y-4">
      {visibleFiles.length > 0 ? (
        <div className="flex items-center justify-between px-0.5 text-xs text-muted-foreground">
          <label className="inline-flex cursor-pointer items-center gap-2 select-none hover:text-foreground">
            <Checkbox
              checked={allSelected ? true : someSelected ? "indeterminate" : false}
              onCheckedChange={(value) =>
                onToggleAll(value === true, visibleFiles.map((file) => file.key))
              }
              aria-label={t("全选当前列出的文件")}
            />
            <span>{t("全选当前列出的文件")}</span>
          </label>
          <span className="tabular-nums">
            {visibleFolders.length > 0
              ? `${t(visibleFolders.length === 1 ? "{count} folder" : "{count} folders", { count: visibleFolders.length })} · `
              : ""}
            {t(visibleFiles.length === 1 ? "{count} file" : "{count} files", {
              count: visibleFiles.length,
            })}
          </span>
        </div>
      ) : null}

      <div
        ref={gridRef}
        className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
      >
        {visibleUploads.map((upload) => (
          <UploadGridCard
            key={`upload-${upload.id}`}
            upload={upload}
            onCancel={onCancelUpload}
            onRetry={onRetryUpload}
            onDismiss={onDismissUpload}
          />
        ))}

        {visibleFolders.map((folder) => {
          const rowId = `folder:${folder.prefix}`;
          return (
            <TactileFolderCard
              key={folder.prefix}
              folder={folder}
              isFocused={focusedKey === rowId}
              itemRef={(el) => {
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onFocusRow={() => setFocusedKey(rowId)}
              onOpenFolder={onOpenFolder}
              onDeleteFolder={onDeleteFolder}
            />
          );
        })}

        {visibleFiles.map((file) => {
          const rowId = `file:${file.key}`;
          return (
            <FileGridCard
              key={file.key}
              bucket={bucket}
              publicBaseUrl={publicBaseUrl}
              file={file}
              isSelected={selected.has(file.key)}
              isFocused={focusedKey === rowId}
              itemRef={(el) => {
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onFocusRow={() => setFocusedKey(rowId)}
              onToggle={onToggle}
              onDetails={onDetails}
              onPreview={onPreview}
              onMove={onMove}
              onCopy={onCopy}
              onDownload={onDownload}
              onCopyLink={onCopyLink}
              onCopyMarkdown={onCopyMarkdown}
              onDelete={onDelete}
            />
          );
        })}
      </div>
    </div>
  );
}
