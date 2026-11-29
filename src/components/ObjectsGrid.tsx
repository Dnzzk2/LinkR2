import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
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
  Play,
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
import { extensionOf, fileKind, formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { buildPublicUrl } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { FileEntry, FolderEntry, UploadItem } from "@/types";
import { FolderIcon } from "./Icons";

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

type FileActionCallbacks = {
  onDetails: (file: FileEntry) => void;
  onPreview: (file: FileEntry) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onCopyLink: (file: FileEntry) => void;
  onCopyMarkdown: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
};

const THUMB_TTL_MS = 10 * 60 * 1000;
const THUMB_MAX_ENTRIES = 120;
const MAX_THUMB_BYTES = 25 * 1024 * 1024;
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
  cardRef: RefObject<HTMLDivElement | null>,
): string | null {
  const isThumbCandidate =
    fileKind(file.name) === "image" &&
    (file.size <= MAX_THUMB_BYTES || extensionOf(file.name) === "svg");
  const cacheKey = `${bucket}:${file.key}:${file.etag ?? `${file.lastModified}:${file.size}`}`;

  const [url, setUrl] = useState<string | null>(() => {
    if (!isThumbCandidate) return null;
    if (publicBaseUrl) return buildPublicUrl(publicBaseUrl, file.key);
    return getCachedThumbnail(cacheKey);
  });

  useEffect(() => {
    if (!isThumbCandidate) {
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
  }, [bucket, cacheKey, cardRef, file.key, isThumbCandidate, publicBaseUrl]);

  return url;
}

function extensionBadge(name: string): string {
  const ext = extensionOf(name);
  return ext ? ext.toUpperCase().slice(0, 5) : "FILE";
}

function extensionInkColor(name: string): string {
  const kind = fileKind(name);
  if (kind === "pdf") return "#e11d48";
  if (kind === "csv" || kind === "xlsx") return "#059669";
  if (kind === "archive" || kind === "zip") return "#d97706";
  if (kind === "audio") return "#7c3aed";
  if (kind === "code" || kind === "json" || kind === "html" || kind === "markdown") {
    return "#2563eb";
  }
  return "#475569";
}

/** Unified calm frosted sky-blue macOS folder silhouette (consistent across all folders). */
function UnifiedFolderArt() {
  return (
    <div className="relative h-[86%] w-[86%] drop-shadow-[0_6px_14px_rgba(15,23,42,0.14)] dark:drop-shadow-[0_8px_18px_rgba(0,0,0,0.42)]">
      {/* Back folder plate */}
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-back)" }}
        className="absolute inset-0 bg-gradient-to-b from-[#7cc4fa] to-[#4fa6f2] dark:from-[#4e9ce0] dark:to-[#3278be]"
      />

      {/* Crisp white peeking sheets */}
      <div
        aria-hidden="true"
        className="absolute top-[11%] left-[12%] h-[50%] w-[44%] -rotate-[4deg] rounded-[5px] bg-white/95 shadow-[0_1px_4px_rgba(15,35,70,0.12)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1.5 group-hover/item:-rotate-[6deg] motion-reduce:transition-none"
      />
      <div
        aria-hidden="true"
        className="absolute top-[13%] right-[11%] h-[48%] w-[44%] rotate-[2deg] rounded-[5px] bg-white shadow-[0_1px_4px_rgba(15,35,70,0.14)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 group-hover/item:rotate-[4deg] motion-reduce:transition-none"
      />

      {/* Sculpted S-curve frosted front pocket */}
      <div
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="origin-bottom absolute inset-x-0 bottom-0 top-[21%] flex flex-col justify-end bg-gradient-to-b from-[#82c8fb]/90 via-[#57aef6]/95 to-[#3d96ea] px-3 pb-2 transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-7deg)] motion-reduce:group-hover/item:transform-none dark:from-[#5eaef0]/92 dark:via-[#3e8fd9]/96 dark:to-[#2b74be]"
      >
        <svg
          viewBox="0 0 248 168"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <path
            d="M 0 18.5 Q 0 0 18.6 0 L 81.8 0 C 100.4 0 107.9 19.3 125.2 19.3 L 229.4 19.3 Q 248 19.3 248 37.8"
            fill="none"
            stroke="rgba(255,255,255,0.58)"
            strokeWidth="1.5"
          />
        </svg>
        <div className="space-y-[3px]" aria-hidden="true">
          <div className="h-px bg-black/8 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
          <div className="h-px bg-black/8 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
        </div>
      </div>
    </div>
  );
}

/** Authentic macOS Finder folded-corner crisp white paper sheet SVG. */
function FoldedPaperIcon({ name }: { name: string }) {
  const badge = extensionBadge(name);
  const ink = extensionInkColor(name);
  const fontSize = badge.length >= 5 ? 14 : badge.length === 4 ? 16 : 19;

  return (
    <svg
      viewBox="0 0 88 108"
      aria-hidden="true"
      className="h-[92%] w-auto drop-shadow-[0_5px_12px_rgba(15,23,42,0.14)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:drop-shadow-[0_8px_16px_rgba(0,0,0,0.45)]"
    >
      {/* Crisp white sheet body with true 45° dog-ear cut */}
      <path
        d="M 10 2 L 58 2 L 86 30 L 86 98 Q 86 106 78 106 L 10 106 Q 2 106 2 98 L 2 10 Q 2 2 10 2 Z"
        fill="#fafafa"
        stroke="rgba(15,23,42,0.12)"
        strokeWidth="1.2"
      />
      {/* Subtle underside shadow beneath folded flap */}
      <path d="M 58 30 L 86 30 L 86 36 L 60 30 Z" fill="rgba(15,23,42,0.08)" />
      {/* Folded dog-ear corner */}
      <path
        d="M 58 2 L 58 22 Q 58 30 66 30 L 86 30 Z"
        fill="#e5e7eb"
        stroke="rgba(15,23,42,0.08)"
        strokeWidth="1"
      />
      {/* Clean centered typographic extension mark */}
      <text
        x="44"
        y="64"
        textAnchor="middle"
        fill={ink}
        fontSize={fontSize}
        fontWeight="700"
        fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif"
        letterSpacing="0.02em"
      >
        {badge}
      </text>
      {/* Subtle whisper document lines near bottom */}
      <rect x="20" y="78" width="48" height="2.4" rx="1.2" fill="rgba(100,116,139,0.24)" />
      <rect x="28" y="85" width="32" height="2.4" rx="1.2" fill="rgba(100,116,139,0.18)" />
    </svg>
  );
}

/** Clean, restrained file/media art aligned with LinkR2's monochrome + Finder aesthetic. */
function FinderFileArt({
  file,
  thumbUrl,
  imgLoaded,
  imgError,
  onLoad,
  onError,
}: {
  file: FileEntry;
  thumbUrl: string | null;
  imgLoaded: boolean;
  imgError: boolean;
  onLoad: () => void;
  onError: () => void;
}) {
  const kind = fileKind(file.name);
  const badge = extensionBadge(file.name);

  if (kind === "image") {
    const showImage = Boolean(thumbUrl && !imgError);
    if (!showImage) {
      return <FoldedPaperIcon name={file.name} />;
    }
    return (
      <div className="relative h-[88%] w-[90%] overflow-hidden rounded-[9px] bg-muted/40 shadow-[0_5px_14px_rgba(15,23,42,0.14)] ring-1 ring-black/[0.1] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:shadow-[0_8px_18px_rgba(0,0,0,0.45)] dark:ring-white/[0.14]">
        {!imgLoaded ? (
          <div className="absolute inset-0 animate-pulse bg-muted/70" />
        ) : null}
        <img
          src={thumbUrl!}
          alt={file.name}
          loading="lazy"
          decoding="async"
          onLoad={onLoad}
          onError={onError}
          className={cn(
            "h-full w-full object-cover transition-opacity duration-200",
            imgLoaded ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="relative flex h-[88%] w-[90%] items-center justify-center overflow-hidden rounded-[9px] bg-zinc-900 shadow-[0_5px_14px_rgba(15,23,42,0.22)] ring-1 ring-black/20 transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:ring-white/[0.14]">
        <span className="flex size-9 items-center justify-center rounded-full bg-white/16 text-white ring-1 ring-white/25">
          <Play className="size-3.5 fill-current pl-0.5" />
        </span>
        <span className="pointer-events-none absolute bottom-1.5 left-2 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[9px] font-medium tracking-wider text-white/90">
          {badge}
        </span>
      </div>
    );
  }

  return <FoldedPaperIcon name={file.name} />;
}

function FileContextMenuItems({
  file,
  actions,
}: {
  file: FileEntry;
  actions: FileActionCallbacks;
}) {
  const { t } = useI18n();
  return (
    <ContextMenuContent className="w-56 whitespace-nowrap">
      <ContextMenuItem onSelect={() => actions.onDetails(file)}>
        <Info /> {t("详情")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onPreview(file)}>
        <Eye /> {t("预览")}
        <ContextMenuShortcut>Space</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onMove(file)}>
        <Pencil /> {t("重命名 / 移动")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onCopy(file)}>
        <Copy /> {t("复制到")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onCopyLink(file)}>
        <Link2 /> {t("复制链接")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onCopyMarkdown(file)}>
        <FileText /> {t("复制 Markdown")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.onDownload(file)}>
        <Download /> {t("下载")}
        <ContextMenuShortcut>⌘⇧E</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={() => actions.onDelete(file)}>
        <Trash2 /> {t("删除")}
        <ContextMenuShortcut>⌫</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

function FileDropdownMenuItems({
  file,
  actions,
}: {
  file: FileEntry;
  actions: FileActionCallbacks;
}) {
  const { t } = useI18n();
  return (
    <DropdownMenuContent align="end" className="w-56 whitespace-nowrap">
      <DropdownMenuItem onSelect={() => actions.onDetails(file)}>
        <Info /> {t("详情")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onPreview(file)}>
        <Eye /> {t("预览")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onMove(file)}>
        <Pencil /> {t("重命名 / 移动")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onCopy(file)}>
        <Copy /> {t("复制到")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onCopyLink(file)}>
        <Link2 /> {t("分享链接")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onCopyMarkdown(file)}>
        <FileText /> {t("复制 Markdown")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.onDownload(file)}>
        <Download /> {t("下载")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => actions.onDelete(file)}>
        <Trash2 /> {t("删除")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}

function FolderGridTile({
  folder,
  isFocused,
  itemRef,
  onSelectFolder,
  onOpenFolder,
  onDeleteFolder,
}: {
  folder: FolderEntry;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFolder: () => void;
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
          onClick={(event) => {
            event.stopPropagation();
            onSelectFolder();
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onOpenFolder(folder.prefix);
          }}
          onContextMenu={() => onSelectFolder()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenFolder(folder.prefix);
            }
          }}
          className="group/item relative flex cursor-default flex-col items-center rounded-xl px-1.5 pt-2 pb-2 text-center outline-none select-none"
        >
          {/* Quiet hover ••• menu */}
          <div
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2.5 right-2.5 z-20 transition-opacity duration-150",
              isFocused
                ? "opacity-100"
                : "opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 has-[[data-state=open]]:opacity-100",
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("操作 {name}", { name: folder.name })}
                  className="size-6 rounded-full bg-background/85 text-muted-foreground shadow-xs ring-1 ring-border/60 hover:text-foreground"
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

          {/* macOS Finder icon stage with subtle selection backdrop */}
          <div
            className={cn(
              "relative mx-auto flex aspect-[1.2/1] w-full max-w-[144px] items-center justify-center rounded-xl transition-colors duration-150",
              isFocused
                ? "bg-black/[0.06] ring-1 ring-black/[0.08] dark:bg-white/[0.08] dark:ring-white/[0.14]"
                : "group-hover/item:bg-muted/45",
            )}
          >
            <UnifiedFolderArt />
          </div>

          {/* macOS Finder centered label + highlight pill when selected */}
          <div className="mt-1.5 flex w-full min-w-0 flex-col items-center px-0.5">
            <span
              className={cn(
                "max-w-full truncate rounded-[5px] px-1.5 py-[1px] text-[12.5px] font-medium leading-snug transition-colors",
                isFocused
                  ? "bg-[var(--brand)] text-white"
                  : "text-foreground/95",
              )}
            >
              {folder.name}
            </span>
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

function FileGridTile({
  bucket,
  publicBaseUrl,
  file,
  isSelected,
  isFocused,
  selectionActive,
  itemRef,
  onSelectFile,
  onToggle,
  actions,
}: {
  bucket: string;
  publicBaseUrl?: string;
  file: FileEntry;
  isSelected: boolean;
  isFocused: boolean;
  selectionActive: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFile: (event: MouseEvent<HTMLDivElement>) => void;
  onToggle: (key: string, selected: boolean) => void;
  actions: FileActionCallbacks;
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

  const active = isSelected || isFocused;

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
          onClick={(event) => {
            event.stopPropagation();
            onSelectFile(event);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            actions.onPreview(file);
          }}
          onContextMenu={(event) => {
            if (!isSelected) onSelectFile(event);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              actions.onPreview(file);
            }
          }}
          className="group/item relative flex cursor-default flex-col items-center rounded-xl px-1.5 pt-2 pb-2 text-center outline-none select-none"
        >
          {/* Checkbox: visible on hover or whenever multi-select is active */}
          <div
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2.5 left-2.5 z-20 flex size-5 items-center justify-center rounded-md bg-background/90 shadow-xs ring-1 ring-border/60 transition-opacity duration-150",
              isSelected || selectionActive
                ? "opacity-100"
                : "opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100",
            )}
          >
            <Checkbox
              checked={isSelected}
              onCheckedChange={(value) => onToggle(file.key, value === true)}
              aria-label={t("选择 {name}", { name: file.name })}
            />
          </div>

          {/* Single quiet ••• menu on hover */}
          <div
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2.5 right-2.5 z-20 transition-opacity duration-150",
              active
                ? "opacity-100"
                : "opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 has-[[data-state=open]]:opacity-100",
            )}
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6 rounded-full bg-background/85 text-muted-foreground shadow-xs ring-1 ring-border/60 hover:text-foreground"
                  aria-label={t("操作 {name}", { name: file.name })}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <FileDropdownMenuItems file={file} actions={actions} />
            </DropdownMenu>
          </div>

          {/* macOS Finder icon stage with subtle selection backdrop */}
          <div
            className={cn(
              "relative mx-auto flex aspect-[1.2/1] w-full max-w-[144px] items-center justify-center rounded-xl transition-colors duration-150",
              active
                ? "bg-black/[0.06] ring-1 ring-black/[0.08] dark:bg-white/[0.08] dark:ring-white/[0.14]"
                : "group-hover/item:bg-muted/45",
            )}
          >
            <FinderFileArt
              file={file}
              thumbUrl={thumbUrl}
              imgLoaded={imgLoaded}
              imgError={imgError}
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
            />
          </div>

          {/* macOS Finder centered filename pill + quiet size */}
          <div className="mt-1.5 flex w-full min-w-0 flex-col items-center px-0.5">
            <span
              className={cn(
                "max-w-full truncate rounded-[5px] px-1.5 py-[1px] text-[12.5px] font-medium leading-snug transition-colors",
                active
                  ? "bg-[var(--brand)] text-white"
                  : "text-foreground/95",
              )}
            >
              {file.name}
            </span>
            <span className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/70">
              {formatBytes(file.size)}
            </span>
          </div>
        </div>
      </ContextMenuTrigger>
      <FileContextMenuItems file={file} actions={actions} />
    </ContextMenu>
  );
}

function UploadProgressGlyph({
  progress,
  status,
}: {
  progress: number;
  status: UploadItem["status"];
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        className="size-7 text-emerald-600 dark:text-emerald-400"
        aria-hidden="true"
      />
    );
  }
  if (status === "error" || status === "canceled") {
    return <AlertCircle className="size-7 text-destructive" aria-hidden="true" />;
  }
  const percent = Math.round(progress * 100);
  return (
    <svg viewBox="0 0 24 24" className="size-7 -rotate-90" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        className="text-muted-foreground/20"
      />
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        pathLength="100"
        strokeDasharray={`${percent} 100`}
        strokeLinecap="round"
        className="text-[var(--brand)] transition-[stroke-dasharray] duration-[var(--duration-sm)] ease-[var(--ease-out)]"
      />
    </svg>
  );
}

function UploadGridTile({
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
  const statusText =
    upload.status === "uploading"
      ? `${Math.round(upload.progress * 100)}%`
      : upload.status === "done"
        ? t("完成")
        : upload.status === "canceled"
          ? t("已取消")
          : t("失败");

  return (
    <div
      aria-busy={upload.status === "uploading"}
      title={upload.error}
      className="relative flex flex-col items-center rounded-xl px-1.5 pt-2 pb-2 text-center"
    >
      <div className="absolute top-2.5 right-2.5 z-20 flex items-center gap-0.5">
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

      <div
        className={cn(
          "relative mx-auto flex aspect-[1.2/1] w-full max-w-[144px] flex-col items-center justify-center gap-1.5 rounded-xl bg-muted/45 ring-1 ring-border/70",
          upload.status === "error" && "bg-destructive/5 ring-destructive/40",
          upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
        )}
      >
        <UploadProgressGlyph progress={upload.progress} status={upload.status} />
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
          {statusText}
        </span>
      </div>

      <div className="mt-1.5 w-full min-w-0 px-0.5">
        <p className="truncate text-[12.5px] font-medium text-foreground/95">
          {upload.name}
        </p>
        <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/70">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"} · {statusText}
        </p>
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

  const fileRows = useMemo(
    () =>
      [
        ...visibleFiles.map((file) => ({ kind: "file" as const, file })),
        ...visibleUploads.map((upload) => ({ kind: "upload" as const, upload })),
      ].sort((left, right) => {
        const leftName = left.kind === "file" ? left.file.name : left.upload.name;
        const rightName = right.kind === "file" ? right.file.name : right.upload.name;
        return leftName.localeCompare(rightName);
      }),
    [visibleFiles, visibleUploads],
  );

  const sortedFiles = useMemo(
    () =>
      fileRows
        .filter((row): row is { kind: "file"; file: FileEntry } => row.kind === "file")
        .map((row) => row.file),
    [fileRows],
  );

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const anchorFileKey = useRef<string | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const navigableItems = useMemo(
    () => [
      ...visibleFolders.map((folder) => ({
        id: `folder:${folder.prefix}`,
        kind: "folder" as const,
        folder,
      })),
      ...sortedFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
    ],
    [visibleFolders, sortedFiles],
  );

  useEffect(() => {
    if (focusedKey && !navigableItems.some((item) => item.id === focusedKey)) {
      setFocusedKey(null);
    }
  }, [focusedKey, navigableItems]);

  function clearFileSelection() {
    if (selected.size > 0) {
      onToggleAll(false, [...selected]);
    }
  }

  function handleSelectFolder(folder: FolderEntry) {
    clearFileSelection();
    anchorFileKey.current = null;
    setFocusedKey(`folder:${folder.prefix}`);
  }

  function handleSelectFile(file: FileEntry, event: MouseEvent<HTMLDivElement>) {
    const rowId = `file:${file.key}`;
    setFocusedKey(rowId);

    const isMeta = event.metaKey || event.ctrlKey;
    if (event.shiftKey && anchorFileKey.current) {
      const startIdx = sortedFiles.findIndex((f) => f.key === anchorFileKey.current);
      const endIdx = sortedFiles.findIndex((f) => f.key === file.key);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeKeys = sortedFiles.slice(lo, hi + 1).map((f) => f.key);
        if (!isMeta) {
          const rangeSet = new Set(rangeKeys);
          const toRemove = [...selected].filter((k) => !rangeSet.has(k));
          if (toRemove.length > 0) onToggleAll(false, toRemove);
        }
        onToggleAll(true, rangeKeys);
        return;
      }
    }

    if (isMeta) {
      anchorFileKey.current = file.key;
      onToggle(file.key, !selected.has(file.key));
      return;
    }

    // Standard macOS Finder single-click: select only this file.
    anchorFileKey.current = file.key;
    const toRemove = [...selected].filter((k) => k !== file.key);
    if (toRemove.length > 0) onToggleAll(false, toRemove);
    if (!selected.has(file.key)) onToggle(file.key, true);
  }

  useEffect(() => {
    function findVerticalNeighbor(
      currentId: string,
      direction: "up" | "down",
    ): string | null {
      const currentEl = itemRefs.current.get(currentId);
      if (!currentEl) return null;
      const currentRect = currentEl.getBoundingClientRect();
      const currentCenterX = currentRect.left + currentRect.width / 2;

      type Candidate = { id: string; top: number; dx: number };
      const candidates: Candidate[] = [];
      for (const item of navigableItems) {
        if (item.id === currentId) continue;
        const el = itemRefs.current.get(item.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (direction === "down" && rect.top >= currentRect.bottom - 6) {
          candidates.push({
            id: item.id,
            top: rect.top,
            dx: Math.abs(rect.left + rect.width / 2 - currentCenterX),
          });
        } else if (direction === "up" && rect.bottom <= currentRect.top + 6) {
          candidates.push({
            id: item.id,
            top: rect.bottom,
            dx: Math.abs(rect.left + rect.width / 2 - currentCenterX),
          });
        }
      }
      if (candidates.length === 0) return null;

      const targetBand =
        direction === "down"
          ? Math.min(...candidates.map((c) => c.top))
          : Math.max(...candidates.map((c) => c.top));
      const rowCandidates = candidates.filter((c) => Math.abs(c.top - targetBand) < 18);
      rowCandidates.sort((a, b) => a.dx - b.dx);
      return rowCandidates[0]?.id ?? null;
    }

    function focusItem(item: (typeof navigableItems)[number]) {
      setFocusedKey(item.id);
      if (item.kind === "file") {
        anchorFileKey.current = item.file.key;
        const toRemove = [...selected].filter((k) => k !== item.file.key);
        if (toRemove.length > 0) onToggleAll(false, toRemove);
        if (!selected.has(item.file.key)) onToggle(item.file.key, true);
      } else if (selected.size > 0) {
        onToggleAll(false, [...selected]);
      }
      itemRefs.current.get(item.id)?.scrollIntoView({ block: "nearest" });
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

      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const currentIdx = focusedKey
          ? navigableItems.findIndex((item) => item.id === focusedKey)
          : -1;
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const nextIdx =
          currentIdx < 0
            ? 0
            : Math.min(navigableItems.length - 1, Math.max(0, currentIdx + delta));
        const nextItem = navigableItems[nextIdx];
        if (nextItem) focusItem(nextItem);
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const dir = event.key === "ArrowDown" ? "down" : "up";
        if (!focusedKey) {
          const first = navigableItems[0];
          if (first) focusItem(first);
          return;
        }
        const neighborId = findVerticalNeighbor(focusedKey, dir);
        const neighbor = neighborId
          ? navigableItems.find((item) => item.id === neighborId)
          : undefined;
        if (neighbor) focusItem(neighbor);
        return;
      }

      if (event.key === "Escape") {
        if (focusedKey) setFocusedKey(null);
        if (selected.size > 0) onToggleAll(false, [...selected]);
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
        if (activeItem?.kind === "folder") {
          event.preventDefault();
          onOpenFolder(activeItem.folder.prefix);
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
    onToggle,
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
          <EmptyDescription>
            {t("拖入文件、按 ⌘V 粘贴上传，或点右上角上传。")}
          </EmptyDescription>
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

  const fileActions: FileActionCallbacks = {
    onDetails,
    onPreview,
    onMove,
    onCopy,
    onDownload,
    onCopyLink,
    onCopyMarkdown,
    onDelete,
  };

  return (
    <div
      className="min-h-[320px] space-y-3"
      onClick={() => {
        setFocusedKey(null);
        clearFileSelection();
      }}
    >
      {/* Shared normalized SVG clip-path definitions for sculpted S-curve folders */}
      <svg
        width="0"
        height="0"
        className="pointer-events-none absolute"
        aria-hidden="true"
      >
        <defs>
          <clipPath id="linkr2-folder-back" clipPathUnits="objectBoundingBox">
            <path d="M 0 0.14 Q 0 0 0.08 0 L 0.34 0 C 0.415 0 0.445 0.10 0.515 0.10 L 0.92 0.10 Q 1 0.10 1 0.22 L 1 0.88 Q 1 1 0.92 1 L 0.08 1 Q 0 1 0 0.88 Z" />
          </clipPath>
          <clipPath id="linkr2-folder-front" clipPathUnits="objectBoundingBox">
            <path d="M 0 0.11 Q 0 0 0.075 0 L 0.33 0 C 0.405 0 0.435 0.115 0.505 0.115 L 0.925 0.115 Q 1 0.115 1 0.225 L 1 0.875 Q 1 1 0.925 1 L 0.075 1 Q 0 1 0 0.875 Z" />
          </clipPath>
        </defs>
      </svg>

      {/* Subtle grid toolbar: select-all + counts */}
      <div
        className="flex items-center justify-between px-1 text-xs text-muted-foreground"
        onClick={(event) => event.stopPropagation()}
      >
        {visibleFiles.length > 0 ? (
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md py-0.5 transition-colors hover:text-foreground">
            <Checkbox
              checked={allSelected ? true : someSelected ? "indeterminate" : false}
              onCheckedChange={(value) =>
                onToggleAll(
                  value === true,
                  visibleFiles.map((file) => file.key),
                )
              }
              aria-label={t("全选")}
            />
            <span>{t("全选")}</span>
          </label>
        ) : (
          <span />
        )}
        <span className="tabular-nums">
          {visibleFolders.length > 0
            ? `${t(visibleFolders.length === 1 ? "{count} folder" : "{count} folders", {
                count: visibleFolders.length,
              })}${visibleFiles.length > 0 ? " · " : ""}`
            : ""}
          {visibleFiles.length > 0
            ? t(visibleFiles.length === 1 ? "{count} file" : "{count} files", {
                count: visibleFiles.length,
              })
            : ""}
        </span>
      </div>

      {/* Single unified macOS Finder–style grid */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {visibleFolders.map((folder) => {
          const rowId = `folder:${folder.prefix}`;
          return (
            <FolderGridTile
              key={folder.prefix}
              folder={folder}
              isFocused={focusedKey === rowId}
              itemRef={(el) => {
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onSelectFolder={() => handleSelectFolder(folder)}
              onOpenFolder={onOpenFolder}
              onDeleteFolder={onDeleteFolder}
            />
          );
        })}

        {fileRows.map((row) =>
          row.kind === "upload" ? (
            <UploadGridTile
              key={`upload-${row.upload.id}`}
              upload={row.upload}
              onCancel={onCancelUpload}
              onRetry={onRetryUpload}
              onDismiss={onDismissUpload}
            />
          ) : (
            <FileGridTile
              key={row.file.key}
              bucket={bucket}
              publicBaseUrl={publicBaseUrl}
              file={row.file}
              isSelected={selected.has(row.file.key)}
              isFocused={focusedKey === `file:${row.file.key}`}
              selectionActive={selected.size > 0}
              itemRef={(el) => {
                const rowId = `file:${row.file.key}`;
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onSelectFile={(event) => handleSelectFile(row.file, event)}
              onToggle={onToggle}
              actions={fileActions}
            />
          ),
        )}
      </div>
    </div>
  );
}
