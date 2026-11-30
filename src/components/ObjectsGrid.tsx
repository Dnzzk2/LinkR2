import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Link2,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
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
import { extensionOf, fileKind, formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { resolveSpacedriveIcon } from "@/lib/spacedriveIcons";
import { bumpThumbnailCacheEpoch, thumbnailUrl } from "@/lib/thumbnailCache";
import { cn } from "@/lib/utils";
import type { FileEntry, FolderEntry, UploadItem } from "@/types";
import { FolderIcon } from "./Icons";

type ObjectsGridProps = {
  connectionId: string;
  bucket: string;
  publicBaseUrl?: string;
  folders: FolderEntry[];
  files: FileEntry[];
  query: string;
  hasPrefix: boolean;
  selected: Set<string>;
  onSelectSet: (next: Set<string>) => void;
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
  onDownloadSelected?: () => void;
  onShareSelected?: () => void;
  onMoveSelected?: () => void;
  onCopySelected?: () => void;
  onDeleteSelected?: () => void;
  onClearQuery: () => void;
  uploads?: UploadItem[];
  onCancelUpload?: (id: string) => void;
  onRetryUpload?: (upload: UploadItem) => void;
  onDismissUpload?: (id: string) => void;
};

type FileActionCallbacks = {
  onDetails: (file: FileEntry) => void;
  onPreview: (file: FileEntry, list?: FileEntry[]) => void;
  onMove: (file: FileEntry) => void;
  onCopy: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onCopyLink: (file: FileEntry) => void;
  onCopyMarkdown: (file: FileEntry) => void;
  onDelete: (file: FileEntry) => void;
};

type BatchSelectionActions = {
  onDownloadSelected?: () => void;
  onShareSelected?: () => void;
  onMoveSelected?: () => void;
  onCopySelected?: () => void;
  onDeleteSelected?: () => void;
};

const MAX_THUMB_BYTES = 25 * 1024 * 1024;
const MAX_SVG_THUMB_BYTES = 512 * 1024;

/** Bump local encrypted thumbnail epoch when the vault locks. */
export function clearThumbnailCache(): void {
  bumpThumbnailCacheEpoch();
}

function useThumbnailUrl(
  connectionId: string,
  bucket: string,
  file: FileEntry,
  cardRef: RefObject<HTMLDivElement | null>,
): string | null {
  const ext = extensionOf(file.name);
  const isThumbCandidate =
    fileKind(file.name) === "image" &&
    (ext === "svg" ? file.size <= MAX_SVG_THUMB_BYTES : file.size <= MAX_THUMB_BYTES);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(false);
    if (!isThumbCandidate) return;
    const node = cardRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setVisible(true);
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(node);

    return () => observer.disconnect();
  }, [bucket, cardRef, connectionId, file.key, isThumbCandidate]);

  return isThumbCandidate && visible ? thumbnailUrl(connectionId, bucket, file) : null;
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

function extensionBadge(name: string): string {
  const ext = extensionOf(name);
  return ext ? ext.toUpperCase().slice(0, 5) : "FILE";
}

/** Sculpted frosted sky-blue macOS folder silhouette inside the 92x92 jewel stage. */
function UnifiedFolderArt() {
  return (
    <div className="relative h-[74px] w-[90px] drop-shadow-[0_4px_10px_rgba(15,23,42,0.12)] dark:drop-shadow-[0_6px_14px_rgba(0,0,0,0.42)]">
      {/* Back folder plate */}
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-back)" }}
        className="absolute inset-0 bg-gradient-to-b from-[#7cc4fa] to-[#4fa6f2] dark:from-[#4e9ce0] dark:to-[#3278be]"
      />

      {/* Crisp white peeking sheets */}
      <div
        aria-hidden="true"
        className="absolute top-[11%] left-[12%] h-[50%] w-[44%] -rotate-[4deg] rounded-[4px] bg-white/95 shadow-[0_1px_3px_rgba(15,35,70,0.12)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 group-hover/item:-rotate-[6deg] motion-reduce:transition-none"
      />
      <div
        aria-hidden="true"
        className="absolute top-[13%] right-[11%] h-[48%] w-[44%] rotate-[2deg] rounded-[4px] bg-white shadow-[0_1px_3px_rgba(15,35,70,0.14)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 group-hover/item:rotate-[4deg] motion-reduce:transition-none"
      />

      {/* Sculpted S-curve frosted front pocket */}
      <div
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="origin-bottom absolute inset-x-0 bottom-0 top-[21%] flex flex-col justify-end bg-gradient-to-b from-[#82c8fb]/90 via-[#57aef6]/95 to-[#3d96ea] px-2.5 pb-1.5 transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-7deg)] motion-reduce:group-hover/item:transform-none dark:from-[#5eaef0]/92 dark:via-[#3e8fd9]/96 dark:to-[#2b74be]"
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
            strokeWidth="1.8"
          />
        </svg>
        <div className="space-y-[2.5px]" aria-hidden="true">
          <div className="h-px bg-black/8 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
          <div className="h-px bg-black/8 shadow-[0_1px_0_rgba(255,255,255,0.22)]" />
        </div>
      </div>
    </div>
  );
}

/** Clean MIT-licensed language/format badge overlaid at Spacedrive's exact top-[55%] 40% slot on generic Document.webp. */
function CodeBadgeOverlay({ name }: { name: string }) {
  const ext = extensionOf(name);
  const lower = name.toLowerCase();

  let badge: ReactNode = null;
  if (ext === "tsx" || ext === "jsx") {
    badge = (
      <svg viewBox="0 0 36 36" className="size-8" aria-hidden="true">
        <g transform="translate(18 18)" stroke="#38bdf8" strokeWidth="1.9" fill="none">
          <ellipse rx="13" ry="5.2" />
          <ellipse rx="13" ry="5.2" transform="rotate(60)" />
          <ellipse rx="13" ry="5.2" transform="rotate(120)" />
          <circle r="2.2" fill="#38bdf8" stroke="none" />
        </g>
      </svg>
    );
  } else if (ext === "rs") {
    badge = (
      <svg viewBox="0 0 36 36" className="size-8" aria-hidden="true">
        <g transform="translate(18 18)">
          <circle r="12" fill="none" stroke="#f97316" strokeWidth="2.1" strokeDasharray="3.5 2.2" />
          <text
            x="0"
            y="5"
            textAnchor="middle"
            fill="#f97316"
            fontSize="13.5"
            fontWeight="800"
            fontFamily="ui-serif, Georgia, serif"
          >
            R
          </text>
        </g>
      </svg>
    );
  } else if (ext === "css" || ext === "scss" || ext === "less") {
    badge = (
      <svg viewBox="0 0 36 36" className="size-7" aria-hidden="true">
        <g transform="translate(18 18)">
          <path
            d="M -10 -11 L 10 -11 L 8 7 L 0 12 L -8 7 Z"
            fill="none"
            stroke="#0ea5e9"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <text
            x="0"
            y="4"
            textAnchor="middle"
            fill="#0ea5e9"
            fontSize="11"
            fontWeight="800"
            fontFamily="ui-sans-serif, -apple-system, sans-serif"
          >
            3
          </text>
        </g>
      </svg>
    );
  } else if (lower === "dockerfile") {
    badge = (
      <svg viewBox="0 0 36 36" className="size-8" aria-hidden="true">
        <g transform="translate(18 19)" fill="#38bdf8">
          <rect x="-9" y="-9" width="4.5" height="3.6" rx="0.7" />
          <rect x="-3.5" y="-9" width="4.5" height="3.6" rx="0.7" />
          <rect x="2" y="-9" width="4.5" height="3.6" rx="0.7" />
          <rect x="-3.5" y="-13.5" width="4.5" height="3.6" rx="0.7" />
          <path d="M -13 -3.5 L 10 -3.5 C 12.5 -3.5 14.5 -6 16 -8 C 17 -4.5 16 1 11.5 4.5 C 7 8 -3.5 8 -9 4.5 C -12.5 2 -13.5 -1 -13 -3.5 Z" />
        </g>
      </svg>
    );
  } else if (ext === "ts" || ext === "js" || ext === "mjs" || ext === "cjs") {
    badge = (
      <span
        className={cn(
          "font-sans text-[14px] font-extrabold tracking-tight",
          ext === "ts" ? "text-blue-500" : "text-amber-500",
        )}
      >
        {ext.toUpperCase().slice(0, 2)}
      </span>
    );
  } else if (ext === "html" || ext === "htm") {
    badge = (
      <span className="font-mono text-[13px] font-bold text-orange-500">{"</>"}</span>
    );
  } else if (ext === "json") {
    badge = (
      <span className="font-mono text-[14px] font-bold text-slate-500 dark:text-slate-300">
        {"{ }"}
      </span>
    );
  } else if (ext === "toml") {
    badge = (
      <span className="font-mono text-[14px] font-bold text-orange-500">[T]</span>
    );
  } else if (fileKind(name) === "archive" || fileKind(name) === "zip") {
    badge = (
      <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider text-white shadow-xs">
        {extensionBadge(name).slice(0, 3)}
      </span>
    );
  } else if (ext === "py" || ext === "go" || ext === "swift" || ext === "sh" || ext === "md") {
    badge = (
      <span className="font-mono text-[12px] font-bold text-slate-500 dark:text-slate-300">
        {ext.toUpperCase()}
      </span>
    );
  }

  if (!badge) return null;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute top-[56%] left-1/2 -translate-x-1/2 -translate-y-1/2"
    >
      {badge}
    </span>
  );
}

/** Minimalist image placeholder + Spacedrive 3D webp document/media icons + natural-aspect-ratio thumbnail. */
function FinderFileArt({
  file,
  thumbUrl,
  imgLoaded,
  imgError,
  imgRef,
  onLoad,
  onError,
}: {
  file: FileEntry;
  thumbUrl: string | null;
  imgLoaded: boolean;
  imgError: boolean;
  imgRef?: RefObject<HTMLImageElement | null>;
  onLoad: () => void;
  onError: () => void;
}) {
  const isImage = fileKind(file.name) === "image";
  const showImage = isImage && Boolean(thumbUrl && !imgError);
  const iconPair = isImage ? null : resolveSpacedriveIcon(file.name);

  return (
    <div className="relative flex h-[92px] w-[92px] items-center justify-center">
      {isImage ? (
        <div
          aria-hidden="true"
          className={cn(
            "flex h-[76px] w-[84px] flex-col items-center justify-center gap-1 rounded-[10px] border border-border/70 bg-muted/50 text-muted-foreground transition-opacity duration-150 dark:border-white/10 dark:bg-muted/35",
            showImage && !imgLoaded && "animate-pulse bg-muted/65",
            showImage && imgLoaded && "opacity-0",
          )}
        >
          <ImageIcon className="size-5 stroke-[1.5] text-muted-foreground/55" />
          {!showImage || imgError ? (
            <span className="text-[9.5px] font-medium tracking-[0.08em] uppercase text-muted-foreground/65">
              {extensionBadge(file.name)}
            </span>
          ) : null}
        </div>
      ) : iconPair ? (
        <>
          <img
            src={iconPair.light}
            alt=""
            draggable={false}
            className="h-[84px] w-[84px] object-contain dark:hidden"
          />
          <img
            src={iconPair.dark}
            alt=""
            draggable={false}
            className="hidden h-[84px] w-[84px] object-contain dark:block"
          />
          {iconPair.isGenericDoc ? <CodeBadgeOverlay name={file.name} /> : null}
        </>
      ) : null}

      {/* Natural-aspect-ratio image thumbnail */}
      {showImage ? (
        <img
          ref={imgRef}
          src={thumbUrl!}
          alt={file.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          className={cn(
            "absolute inset-0 m-auto max-h-full max-w-full rounded-[7px] object-contain drop-shadow-[0_2px_8px_rgba(15,23,42,0.10)] transition-opacity duration-200 dark:drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]",
            imgLoaded ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
    </div>
  );
}

function FileContextMenuItems({
  file,
  isSelected,
  selectedCount,
  actions,
  batchActions,
}: {
  file: FileEntry;
  isSelected: boolean;
  selectedCount: number;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
}) {
  const { t } = useI18n();
  if (isSelected && selectedCount > 1) {
    return (
      <ContextMenuContent className="w-56 whitespace-nowrap">
        <ContextMenuItem onSelect={() => batchActions.onDownloadSelected?.()}>
          <Download /> {t("下载 {count} 个文件", { count: selectedCount })}
          <ContextMenuShortcut>⌘⇧E</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => batchActions.onShareSelected?.()}>
          <Link2 /> {t("分享 {count} 个文件", { count: selectedCount })}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => batchActions.onMoveSelected?.()}>
          <Pencil /> {t("移动到")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => batchActions.onCopySelected?.()}>
          <Copy /> {t("复制到")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          onSelect={() => batchActions.onDeleteSelected?.()}
        >
          <Trash2 /> {t("删除 {count} 个文件", { count: selectedCount })}
          <ContextMenuShortcut>⌫</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    );
  }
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

function FolderGridTile({
  folder,
  isFocused,
  itemRef,
  onSelectFolder,
  onContextFolder,
  onOpenFolder,
  onDeleteFolder,
}: {
  folder: FolderEntry;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFolder: (detail?: number) => void;
  onContextFolder: () => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
}) {
  const { t } = useI18n();

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={itemRef}
          data-grid-item="true"
          role="button"
          tabIndex={0}
          onClick={(event) => {
            event.stopPropagation();
            onSelectFolder(event.detail);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onOpenFolder(folder.prefix);
          }}
          onContextMenu={() => onContextFolder()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenFolder(folder.prefix);
            }
          }}
          className="group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"
        >
          {/* Spacedrive-style compact 92x92 icon box with tight p-2 selection halo */}
          <div
            className={cn(
              "relative flex items-center justify-center rounded-xl p-2 transition-colors duration-150",
              isFocused
                ? "bg-muted/85 ring-1 ring-foreground/15"
                : "group-hover/item:bg-muted/45",
            )}
          >
            <div className="flex h-[92px] w-[92px] items-center justify-center">
              <UnifiedFolderArt />
            </div>
          </div>

          {/* Centered label + LinkR2 monochrome active pill */}
          <div className="mt-2 flex w-full min-w-0 flex-col items-center px-0.5">
            <span
              className={cn(
                "max-w-full truncate rounded-md px-2 py-[1px] text-[12.5px] font-medium leading-snug transition-colors",
                isFocused
                  ? "bg-foreground text-background"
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
  connectionId,
  bucket,
  file,
  isSelected,
  selectedCount,
  isFocused,
  itemRef,
  onSelectFile,
  onContextFile,
  actions,
  batchActions,
}: {
  connectionId: string;
  bucket: string;
  file: FileEntry;
  isSelected: boolean;
  selectedCount: number;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFile: (event: MouseEvent<HTMLDivElement>) => void;
  onContextFile: () => void;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbUrl = useThumbnailUrl(connectionId, bucket, file, cardRef);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    if (!thumbUrl) {
      setImgLoaded(false);
      setImgError(false);
      return;
    }
    setImgError(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [thumbUrl]);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={(el) => {
            cardRef.current = el;
            itemRef(el);
          }}
          data-grid-item="true"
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
          onContextMenu={() => onContextFile()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              actions.onPreview(file);
            }
          }}
          className="group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"
        >
          {/* Spacedrive-style compact 92x92 icon/thumb box with tight p-2 selection halo */}
          <div
            className={cn(
              "relative flex items-center justify-center rounded-xl p-2 transition-colors duration-150",
              isSelected
                ? "bg-muted/85 ring-1 ring-foreground/15"
                : isFocused
                  ? "bg-muted/45 ring-1 ring-border"
                  : "group-hover/item:bg-muted/45",
            )}
          >
            <FinderFileArt
              file={file}
              thumbUrl={thumbUrl}
              imgLoaded={imgLoaded}
              imgError={imgError}
              imgRef={imgRef}
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
            />
          </div>

          {/* Centered filename pill + quiet size */}
          <div className="mt-2 flex w-full min-w-0 flex-col items-center px-0.5">
            <span
              className={cn(
                "max-w-full truncate rounded-md px-2 py-[1px] text-[12.5px] font-medium leading-snug transition-colors",
                isSelected
                  ? "bg-foreground text-background"
                  : "text-foreground/95",
              )}
            >
              {file.name}
            </span>
            <span className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/75">
              {formatBytes(file.size)}
            </span>
          </div>
        </div>
      </ContextMenuTrigger>
      <FileContextMenuItems
        file={file}
        isSelected={isSelected}
        selectedCount={selectedCount}
        actions={actions}
        batchActions={batchActions}
      />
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
        className="text-foreground transition-[stroke-dasharray] duration-[var(--duration-sm)] ease-[var(--ease-out)]"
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
      data-grid-upload="true"
      aria-busy={upload.status === "uploading"}
      title={upload.error}
      className="relative flex flex-col items-center text-center"
    >
      <div className="absolute top-2 right-2 z-20 flex items-center gap-0.5">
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
          "relative flex aspect-[1.2/1] w-full flex-col items-center justify-center gap-1.5 rounded-[14px] bg-muted/45 ring-1 ring-border/70",
          upload.status === "error" && "bg-destructive/5 ring-destructive/40",
          upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
        )}
      >
        <UploadProgressGlyph progress={upload.progress} status={upload.status} />
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
          {statusText}
        </span>
      </div>

      <div className="mt-2 w-full min-w-0 px-0.5">
        <p className="truncate text-[12.5px] font-medium text-foreground/95">
          {upload.name}
        </p>
        <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/75">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"} · {statusText}
        </p>
      </div>
    </div>
  );
}

/** Tiles rendered before the sentinel pulls in the next batch. */
const GRID_BATCH = 180;

export function ObjectsGrid({
  connectionId,
  bucket,
  publicBaseUrl: _publicBaseUrl,
  folders,
  files,
  query,
  hasPrefix,
  selected,
  onSelectSet,
  onToggle: _onToggle,
  onToggleAll: _onToggleAll,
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
  onDownloadSelected,
  onShareSelected,
  onMoveSelected,
  onCopySelected,
  onDeleteSelected,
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

  // The grid cannot be windowed by index: image tiles take their natural
  // aspect ratio, so row heights vary. Instead the first paint is capped and a
  // sentinel pulls in the rest as the user scrolls. Navigating to another
  // folder remounts this component (see FileBrowserView's keyed container),
  // which resets the cap.
  const [renderLimit, setRenderLimit] = useState(GRID_BATCH);
  const batchSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = batchSentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRenderLimit((current) => (current >= fileRows.length ? current : current + GRID_BATCH));
        }
      },
      { rootMargin: "800px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [fileRows.length, renderLimit]);

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [marqueePortalHost, setMarqueePortalHost] = useState<HTMLElement | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const anchorFileKey = useRef<string | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const gridAreaRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const latestSelectionRef = useRef({ selected, sortedFiles, onSelectSet });
  latestSelectionRef.current = { selected, sortedFiles, onSelectSet };

  const hasGridCanvas =
    folders.length + files.length + visibleUploads.length > 0 &&
    visibleFolders.length + visibleFiles.length + visibleUploads.length > 0;

  function cancelPendingClick() {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }

  useEffect(() => cancelPendingClick, []);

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
      onSelectSet(new Set());
    }
  }

  function handleSelectFolder(folder: FolderEntry, detail = 1) {
    if (detail > 1) return;
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      const rowId = `folder:${folder.prefix}`;
      clearFileSelection();
      anchorFileKey.current = null;
      setFocusedKey((current) => (current === rowId ? null : rowId));
    }, 180);
  }

  function handleContextFolder(folder: FolderEntry) {
    cancelPendingClick();
    clearFileSelection();
    anchorFileKey.current = null;
    setFocusedKey(`folder:${folder.prefix}`);
  }

  function handleOpenFolderNow(prefix: string) {
    cancelPendingClick();
    onOpenFolder(prefix);
  }

  function handlePreviewNow(file: FileEntry) {
    cancelPendingClick();
    onPreview(file, sortedFiles);
  }

  function handleContextFile(file: FileEntry) {
    cancelPendingClick();
    setFocusedKey(`file:${file.key}`);
    anchorFileKey.current = file.key;
    if (!selected.has(file.key)) {
      onSelectSet(new Set([file.key]));
    }
  }

  function handleSelectFile(file: FileEntry, event: MouseEvent<HTMLDivElement>) {
    if (event.detail > 1) return;
    const rowId = `file:${file.key}`;
    const isMod = event.metaKey || event.ctrlKey;
    const isShift = event.shiftKey;

    if (isShift) {
      cancelPendingClick();
      const anchorKey =
        anchorFileKey.current ??
        sortedFiles.find((candidate) => selected.has(candidate.key))?.key ??
        file.key;
      const startIdx = sortedFiles.findIndex((f) => f.key === anchorKey);
      const endIdx = sortedFiles.findIndex((f) => f.key === file.key);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeKeys = sortedFiles.slice(lo, hi + 1).map((f) => f.key);
        const next = isMod ? new Set([...selected, ...rangeKeys]) : new Set(rangeKeys);
        anchorFileKey.current = anchorKey;
        setFocusedKey(rowId);
        onSelectSet(next);
        return;
      }
    }

    if (isMod) {
      cancelPendingClick();
      const next = new Set(selected);
      if (next.has(file.key)) next.delete(file.key);
      else next.add(file.key);
      anchorFileKey.current = next.has(file.key) ? file.key : null;
      setFocusedKey(next.has(file.key) ? rowId : null);
      onSelectSet(next);
      return;
    }

    // Defer plain single-click briefly so double-click opens cleanly without SelectionBar flash.
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      if (selected.has(file.key) && selected.size === 1) {
        onSelectSet(new Set());
        anchorFileKey.current = null;
        setFocusedKey(null);
      } else {
        onSelectSet(new Set([file.key]));
        anchorFileKey.current = file.key;
        setFocusedKey(rowId);
      }
    }, 180);
  }

  useEffect(() => {
    if (!hasGridCanvas) {
      setMarqueePortalHost(null);
      setMarqueeBox(null);
      document.documentElement.classList.remove("is-marquee-selecting");
      return;
    }

    const scrollContainer =
      (gridAreaRef.current?.closest(".app-scroll") as HTMLElement | null) ?? null;
    if (!scrollContainer) return;
    setMarqueePortalHost(scrollContainer);

    let cleanupDrag: (() => void) | null = null;

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const scRect = scrollContainer.getBoundingClientRect();
      if (
        event.clientX >= scRect.left + scrollContainer.clientWidth ||
        event.clientY >= scRect.top + scrollContainer.clientHeight
      ) {
        return;
      }
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="popover-content"]',
        )
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          '[data-grid-item="true"], [data-grid-upload="true"], button, a, input, textarea, select, label, [role="button"], [role="tab"], [role="tablist"], [role="menuitem"], [role="checkbox"], [data-selection-bar="true"]',
        )
      ) {
        return;
      }

      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT")
      ) {
        activeEl.blur();
      }
      window.getSelection()?.removeAllRanges();
      cancelPendingClick();

      const startX = event.clientX - scRect.left + scrollContainer.scrollLeft;
      const startY = event.clientY - scRect.top + scrollContainer.scrollTop;
      const initialSelected = new Set(latestSelectionRef.current.selected);
      const mode: "toggle" | "add" | "replace" =
        event.metaKey || event.ctrlKey ? "toggle" : event.shiftKey ? "add" : "replace";

      let active = false;
      let lastClientX = event.clientX;
      let lastClientY = event.clientY;
      let lastEmitted = new Set(initialSelected);
      let rafId: number | null = null;

      const updateMarquee = () => {
        const rect = scrollContainer.getBoundingClientRect();
        const rawCurX = lastClientX - rect.left + scrollContainer.scrollLeft;
        const rawCurY = lastClientY - rect.top + scrollContainer.scrollTop;
        if (!active && Math.hypot(rawCurX - startX, rawCurY - startY) < 4) return;

        if (!active) {
          active = true;
          setFocusedKey(null);
          document.documentElement.classList.add("is-marquee-selecting");
          window.getSelection()?.removeAllRanges();
        }

        const maxX = Math.max(0, scrollContainer.clientWidth - 1);
        const maxY = Math.max(0, scrollContainer.scrollHeight - 1);
        const curX = Math.max(0, Math.min(maxX, rawCurX));
        const curY = Math.max(0, Math.min(maxY, rawCurY));
        const left = Math.min(startX, curX);
        const top = Math.min(startY, curY);
        const right = Math.max(startX, curX);
        const bottom = Math.max(startY, curY);
        setMarqueeBox({
          left,
          top,
          width: right - left,
          height: bottom - top,
        });

        const viewLeft = rect.left + left - scrollContainer.scrollLeft;
        const viewTop = rect.top + top - scrollContainer.scrollTop;
        const viewRight = rect.left + right - scrollContainer.scrollLeft;
        const viewBottom = rect.top + bottom - scrollContainer.scrollTop;

        const { sortedFiles: liveFiles, onSelectSet: emitSelection } =
          latestSelectionRef.current;
        const hits: string[] = [];
        for (const file of liveFiles) {
          const el = itemRefs.current.get(`file:${file.key}`);
          if (!el) continue;
          const tile = el.getBoundingClientRect();
          if (
            tile.right >= viewLeft &&
            tile.left <= viewRight &&
            tile.bottom >= viewTop &&
            tile.top <= viewBottom
          ) {
            hits.push(file.key);
          }
        }

        let nextSelected: Set<string>;
        if (mode === "replace") {
          nextSelected = new Set(hits);
        } else if (mode === "add") {
          nextSelected = new Set(initialSelected);
          for (const key of hits) nextSelected.add(key);
        } else {
          nextSelected = new Set(initialSelected);
          for (const key of hits) {
            if (initialSelected.has(key)) nextSelected.delete(key);
            else nextSelected.add(key);
          }
        }

        if (!sameSet(lastEmitted, nextSelected)) {
          lastEmitted = nextSelected;
          emitSelection(nextSelected);
        }
        anchorFileKey.current = hits.length > 0 ? hits[hits.length - 1] : null;
      };

      const tickScroll = () => {
        if (active) {
          const rect = scrollContainer.getBoundingClientRect();
          const edge = 48;
          let delta = 0;
          if (lastClientY < rect.top + edge) {
            delta = -Math.ceil(((rect.top + edge - lastClientY) / edge) * 14);
          } else if (lastClientY > rect.bottom - edge) {
            delta = Math.ceil(((lastClientY - (rect.bottom - edge)) / edge) * 14);
          }
          if (delta !== 0) {
            const prevTop = scrollContainer.scrollTop;
            scrollContainer.scrollTop += delta;
            if (scrollContainer.scrollTop !== prevTop) {
              updateMarquee();
            }
          }
        }
        rafId = window.requestAnimationFrame(tickScroll);
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        lastClientX = moveEvent.clientX;
        lastClientY = moveEvent.clientY;
        updateMarquee();
        if (active && rafId === null) {
          rafId = window.requestAnimationFrame(tickScroll);
        }
      };

      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerEnd);
        window.removeEventListener("keydown", onEscapeCancel);
        scrollContainer.removeEventListener("scroll", updateMarquee);
        document.documentElement.classList.remove("is-marquee-selecting");
        setMarqueeBox(null);
        if (cleanupDrag === cleanup) cleanupDrag = null;
      };

      const onPointerEnd = () => {
        if (active) {
          suppressNextClickRef.current = true;
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 60);
        } else if (mode === "replace") {
          setFocusedKey(null);
          anchorFileKey.current = null;
          if (latestSelectionRef.current.selected.size > 0) {
            latestSelectionRef.current.onSelectSet(new Set());
          }
        }
        cleanup();
      };

      const onEscapeCancel = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape" || !active) return;
        keyEvent.preventDefault();
        latestSelectionRef.current.onSelectSet(initialSelected);
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 60);
        cleanup();
      };

      cleanupDrag = cleanup;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerEnd);
      window.addEventListener("pointercancel", onPointerEnd);
      window.addEventListener("keydown", onEscapeCancel);
      scrollContainer.addEventListener("scroll", updateMarquee, { passive: true });
    };

    scrollContainer.addEventListener("pointerdown", handlePointerDown);
    return () => {
      scrollContainer.removeEventListener("pointerdown", handlePointerDown);
      cleanupDrag?.();
    };
  }, [hasGridCanvas]);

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

    function navigateToItem(item: (typeof navigableItems)[number], shiftKey: boolean) {
      setFocusedKey(item.id);
      itemRefs.current.get(item.id)?.scrollIntoView({ block: "nearest" });

      if (item.kind === "file") {
        if (shiftKey) {
          const anchor = anchorFileKey.current ?? item.file.key;
          const startIdx = sortedFiles.findIndex((f) => f.key === anchor);
          const endIdx = sortedFiles.findIndex((f) => f.key === item.file.key);
          if (startIdx >= 0 && endIdx >= 0) {
            const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
            anchorFileKey.current = anchor;
            onSelectSet(new Set(sortedFiles.slice(lo, hi + 1).map((f) => f.key)));
            return;
          }
        }
        anchorFileKey.current = item.file.key;
        onSelectSet(new Set([item.file.key]));
      } else if (!shiftKey) {
        anchorFileKey.current = null;
        if (selected.size > 0) onSelectSet(new Set());
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        if (sortedFiles.length === 0) return;
        event.preventDefault();
        onSelectSet(new Set(sortedFiles.map((file) => file.key)));
        return;
      }

      const activeItem = focusedKey
        ? navigableItems.find((item) => item.id === focusedKey)
        : undefined;

      if (
        (event.key === "Backspace" || event.key === "Delete") &&
        (event.metaKey || (!event.ctrlKey && !event.altKey))
      ) {
        if (selected.size > 1 && onDeleteSelected) {
          event.preventDefault();
          onDeleteSelected();
          return;
        }
        if (selected.size === 1) {
          const singleKey = [...selected][0];
          const singleFile = sortedFiles.find((file) => file.key === singleKey);
          if (singleFile) {
            event.preventDefault();
            onDelete(singleFile);
            return;
          }
        }
        if (activeItem) {
          event.preventDefault();
          if (activeItem.kind === "folder") onDeleteFolder(activeItem.folder);
          else onDelete(activeItem.file);
        }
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
        if (nextItem) navigateToItem(nextItem, event.shiftKey);
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const dir = event.key === "ArrowDown" ? "down" : "up";
        if (!focusedKey) {
          const first = navigableItems[0];
          if (first) navigateToItem(first, event.shiftKey);
          return;
        }
        const neighborId = findVerticalNeighbor(focusedKey, dir);
        const neighbor = neighborId
          ? navigableItems.find((item) => item.id === neighborId)
          : undefined;
        if (neighbor) navigateToItem(neighbor, event.shiftKey);
        return;
      }

      if (event.key === "Escape") {
        if (focusedKey) setFocusedKey(null);
        if (selected.size > 0) onSelectSet(new Set());
        return;
      }

      if (event.key === " ") {
        if (activeItem?.kind === "file") {
          event.preventDefault();
          onPreview(activeItem.file, sortedFiles);
          return;
        }
        if (activeItem?.kind === "folder") {
          event.preventDefault();
          onOpenFolder(activeItem.folder.prefix);
          return;
        }
        if (selected.size === 1) {
          const singleKey = [...selected][0];
          const singleFile = sortedFiles.find((file) => file.key === singleKey);
          if (singleFile) {
            event.preventDefault();
            onPreview(singleFile, sortedFiles);
          }
        }
        return;
      }

      if (event.key === "Enter" && activeItem) {
        event.preventDefault();
        if (activeItem.kind === "folder") onOpenFolder(activeItem.folder.prefix);
        else onPreview(activeItem.file, sortedFiles);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    focusedKey,
    navigableItems,
    onDelete,
    onDeleteFolder,
    onDeleteSelected,
    onOpenFolder,
    onPreview,
    onSelectSet,
    selected,
    sortedFiles,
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

  const fileActions: FileActionCallbacks = {
    onDetails,
    onPreview: handlePreviewNow,
    onMove,
    onCopy,
    onDownload,
    onCopyLink,
    onCopyMarkdown,
    onDelete,
  };

  const batchActions: BatchSelectionActions = {
    onDownloadSelected,
    onShareSelected,
    onMoveSelected,
    onCopySelected,
    onDeleteSelected,
  };

  return (
    <div
      ref={gridAreaRef}
      className="relative min-h-[max(380px,calc(100dvh-210px))] pb-8 select-none"
      onClick={() => {
        if (suppressNextClickRef.current) {
          suppressNextClickRef.current = false;
          return;
        }
        cancelPendingClick();
        setFocusedKey(null);
        anchorFileKey.current = null;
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

      {/* Spacedrive-style jewel grid: -mx-2 aligns column 1 icon left edge strictly with PageHeader */}
      <div className="-mx-2 grid grid-cols-[repeat(auto-fill,108px)] justify-between gap-x-4 gap-y-5">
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
              onSelectFolder={(detail) => handleSelectFolder(folder, detail)}
              onContextFolder={() => handleContextFolder(folder)}
              onOpenFolder={handleOpenFolderNow}
              onDeleteFolder={onDeleteFolder}
            />
          );
        })}

        {fileRows.slice(0, renderLimit).map((row) =>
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
              connectionId={connectionId}
              bucket={bucket}
              file={row.file}
              isSelected={selected.has(row.file.key)}
              selectedCount={selected.size}
              isFocused={focusedKey === `file:${row.file.key}`}
              itemRef={(el) => {
                const rowId = `file:${row.file.key}`;
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onSelectFile={(event) => handleSelectFile(row.file, event)}
              onContextFile={() => handleContextFile(row.file)}
              actions={fileActions}
              batchActions={batchActions}
            />
          ),
        )}
      </div>

      {renderLimit < fileRows.length ? (
        <div ref={batchSentinelRef} aria-hidden="true" className="h-px w-full" />
      ) : null}

      {marqueeBox && marqueePortalHost
        ? createPortal(
            <div
              aria-hidden="true"
              style={{
                left: `${marqueeBox.left}px`,
                top: `${marqueeBox.top}px`,
                width: `${marqueeBox.width}px`,
                height: `${marqueeBox.height}px`,
              }}
              className="pointer-events-none absolute z-30 rounded-[4px] border border-[#007AFF]/70 bg-[#007AFF]/[0.12] dark:border-[#3898FF]/75 dark:bg-[#3898FF]/[0.18]"
            />,
            marqueePortalHost,
          )
        : null}
    </div>
  );
}
