import { PreviewImage } from "@/components/PreviewMedia";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
  wasContextMenuJustClosed,
} from "@/components/ui/context-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { changeObjectSort, objectRows, type ObjectDisplay } from "@/lib/objectSort";
import {
  FILE_LIST_ROW,
  FOLDER_DROP_TARGET,
  FOLDER_LIST_ROW,
  FileListCells,
  FileListTable,
  FolderListCells,
  ParentFolderRow,
} from "@/components/FileList";
import { TableRow } from "@/components/ui/table";
import { LIST_ROW_HEIGHT, VIRTUAL_THRESHOLD } from "@/lib/localWindow";
import { FileListActions } from "@/components/FileListActions";
import { ObjectFileActions, ObjectFolderMenu, ObjectStatusBadge } from "@/components/objects-grid/ObjectTable";
import { parentOf } from "@/lib/paths";
import { UPLOAD_VISIBLE_RATIO } from "@/lib/errorFeedback";
import { extensionOf, fileKind, formatBytes } from "@/lib/format";
import { attachGridMarquee } from "@/lib/gridMarquee";
import { useI18n } from "@/lib/i18n";
import { BucketEmptyState } from "./BucketEmptyState";
import { FileTypeIcon } from "./FileTypeIcon";
import { thumbnailUrl } from "@/lib/thumbnailCache";
import { cn } from "@/lib/utils";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { useGridColumnFlip } from "@/hooks/useGridColumnFlip";
import { UploadGridTile } from "@/components/objects-grid/UploadGridTile";
import {
  FileContextMenuItems,
  type BatchSelectionActions,
  type FileActionCallbacks,
} from "@/components/objects-grid/FileContextMenuItems";
import type { FileEntry, FolderEntry, UploadItem } from "@/types";

const documentDark = new URL("../assets/spacedrive-icons/Document.webp", import.meta.url).href;
const documentLight = new URL("../assets/spacedrive-icons/Document_Light.webp", import.meta.url).href;
const DRAG_MIME = "application/x-linkr2-keys";

type ObjectsGridProps = {
  display: ObjectDisplay;
  onDisplayChange: (display: ObjectDisplay) => void;
  connectionId: string;
  bucket: string;
  publicBaseUrl?: string;
  folders: FolderEntry[];
  files: FileEntry[];
  query: string;
  prefix: string;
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
  onUploadClick?: () => void;
  onCreateFolderClick?: () => void;
  onDownloadSelected?: () => void;
  onShareSelected?: () => void;
  onMoveSelected?: () => void;
  onCopySelected?: () => void;
  onDeleteSelected?: () => void;
  onMoveToFolder?: (files: FileEntry[], targetFolderPrefix: string) => Promise<void>;
  busyKeys?: Set<string>;
  onClearQuery: () => void;
  uploads?: UploadItem[];
  onVisibleUploadsChange?: (ids: string[]) => void;
  onCancelUpload?: (id: string) => void;
  onRetryUpload?: (upload: UploadItem) => void;
  onDismissUpload?: (id: string) => void;
};

const MAX_THUMB_BYTES = 25 * 1024 * 1024;
const MAX_SVG_THUMB_BYTES = 512 * 1024;
const EAGER_THUMB_COUNT = 24;

/**
 * Decelerating wave stagger for initial grid reveal: early tiles ripple in
 * crisply (~12ms apart) and tighten smoothly so large folders finish fast.
 */
function tileEnterDelayMs(index: number): number {
  if (index <= 0) return 0;
  if (index >= 18) return 120;
  const t = index / 18;
  return Math.round((1 - (1 - t) * (1 - t)) * 120);
}

function useThumbnailUrl(
  connectionId: string,
  bucket: string,
  file: FileEntry,
  cardRef: RefObject<HTMLElement | null>,
  eager = false,
  enabled = true,
): string | null {
  const ext = extensionOf(file.name);
  const isThumbCandidate = enabled &&
    fileKind(file.name) === "image" &&
    (ext === "svg" ? file.size <= MAX_SVG_THUMB_BYTES : file.size <= MAX_THUMB_BYTES);
  const [visible, setVisible] = useState(eager);

  useEffect(() => {
    if (!isThumbCandidate) {
      setVisible(false);
      return;
    }
    if (eager) {
      setVisible(true);
      return;
    }
    setVisible(false);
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
  }, [bucket, cardRef, connectionId, eager, file.key, isThumbCandidate]);

  return isThumbCandidate && visible ? thumbnailUrl(connectionId, bucket, file) : null;
}

function extensionBadge(name: string): string {
  const ext = extensionOf(name);
  return ext ? ext.toUpperCase().slice(0, 5) : "FILE";
}

function FolderSheet({ position }: { position: "left" | "right" }) {
  const posClass =
    position === "left"
      ? "top-[9%] left-[11%] h-[64%] w-[47%] -rotate-[5deg] group-hover/item:-translate-y-1.5 group-hover/item:-rotate-[8deg]"
      : "top-[12%] right-[10%] h-[60%] w-[45%] rotate-[3.5deg] group-hover/item:-translate-y-1 group-hover/item:rotate-[6.5deg]";

  return (
    <div
      aria-hidden="true"
      className={cn(
        "absolute rounded-[5px] border border-white/80 bg-gradient-to-b from-white/95 to-sky-50/90 shadow-[0_2px_6px_rgba(15,35,70,0.14)] transition-transform duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none dark:border-white/30 dark:from-white/85 dark:to-slate-200/75",
        posClass,
      )}
    />
  );
}

/** The folder appearance is independent of the directory listing cache. */
function UnifiedFolderArt() {
  const uid = useId();
  const rimGradId = `${uid}-rim`;
  const bevelGradId = `${uid}-bevel`;
  const backRimGradId = `${uid}-back-rim`;

  return (
    <div className="relative h-[74px] w-[90px] drop-shadow-[0_7px_14px_rgba(37,99,235,0.18)] drop-shadow-[0_2px_4px_rgba(15,23,42,0.08)] dark:drop-shadow-[0_10px_18px_rgba(0,0,0,0.52)] dark:drop-shadow-[0_2px_6px_rgba(56,149,248,0.18)]">
      {/* Back folder plate with deeper cerulean gradient & top tab specular rim */}
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-back)" }}
        className="absolute inset-0 bg-gradient-to-b from-[#55b0fb] via-[#348fed] to-[#216fd4] dark:from-[#3d89d8] dark:via-[#2667b3] dark:to-[#18457f]"
      >
        {/* Subtle recessed pocket cavity shadow behind the peeking sheets */}
        <div className="pointer-events-none absolute inset-x-0 top-[22%] bottom-0 bg-gradient-to-b from-[#0b2a5b]/20 via-transparent to-[#071f47]/22 dark:from-black/32 dark:to-black/35" />
        <svg
          viewBox="0 0 248 204"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id={backRimGradId} x1="0" y1="0" x2="1" y2="0.4">
              <stop offset="0%" stopColor="rgba(255,255,255,0.68)" />
              <stop offset="48%" stopColor="rgba(255,255,255,0.34)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0.14)" />
            </linearGradient>
          </defs>
          <path
            d="M 1.5 29 Q 1.5 1.5 20 1.5 L 84 1.5 C 102.6 1.5 110.2 21.8 127.6 21.8 L 228 21.8 Q 246.5 21.8 246.5 45"
            fill="none"
            stroke={`url(#${backRimGradId})`}
            strokeWidth="2.2"
          />
        </svg>
      </div>

      <FolderSheet position="left" />
      <FolderSheet position="right" />

      {/* Soft cast shadow directly behind the front glass lip to separate glass from inner sheets */}
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="pointer-events-none absolute inset-x-0 top-[24.5%] bottom-0 bg-gradient-to-b from-[#0d3572]/18 via-transparent to-transparent blur-[1px] dark:from-black/35"
      />

      {/* Sculpted S-curve liquid-glass front pocket */}
      <div
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="origin-bottom absolute inset-x-0 bottom-0 top-[26%] flex flex-col justify-end overflow-hidden bg-[linear-gradient(168deg,rgba(224,244,255,0.58)_0%,rgba(128,200,255,0.44)_36%,rgba(62,155,245,0.54)_74%,rgba(40,128,234,0.68)_100%)] px-2.5 pb-1.5 folder-glass-front transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-11deg)] motion-reduce:group-hover/item:transform-none dark:bg-[linear-gradient(168deg,rgba(168,218,255,0.34)_0%,rgba(78,154,234,0.36)_40%,rgba(38,106,192,0.52)_76%,rgba(24,80,158,0.68)_100%)]"
      >
        {/* Diagonal liquid-glass specular sheen (brightens softly when tilted on hover) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[linear-gradient(132deg,rgba(255,255,255,0.54)_0%,rgba(255,255,255,0.18)_28%,rgba(255,255,255,0.03)_50%,rgba(255,255,255,0)_64%)] opacity-90 transition-opacity duration-200 group-hover/item:opacity-100 dark:bg-[linear-gradient(132deg,rgba(255,255,255,0.28)_0%,rgba(255,255,255,0.08)_28%,rgba(255,255,255,0.01)_52%,rgba(255,255,255,0)_64%)]"
        />

        {/* Bottom caustic light-transmission glow (light pooling inside the glass slab edge) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_78%_48%_at_50%_104%,rgba(204,240,255,0.54)_0%,rgba(147,212,255,0.18)_48%,transparent_76%)] dark:bg-[radial-gradient(ellipse_78%_48%_at_50%_104%,rgba(134,205,255,0.3)_0%,rgba(96,170,245,0.1)_48%,transparent_76%)]"
        />

        {/* Full-perimeter refractive glass rim + chamfered inner thickness lip */}
        <svg
          viewBox="0 0 248 168"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id={rimGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(255,255,255,0.95)" />
              <stop offset="32%" stopColor="rgba(255,255,255,0.44)" />
              <stop offset="76%" stopColor="rgba(218,242,255,0.26)" />
              <stop offset="100%" stopColor="rgba(218,244,255,0.72)" />
            </linearGradient>
            <linearGradient id={bevelGradId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="rgba(255,255,255,0)" />
              <stop offset="16%" stopColor="rgba(255,255,255,0.36)" />
              <stop offset="68%" stopColor="rgba(255,255,255,0.22)" />
              <stop offset="100%" stopColor="rgba(255,255,255,0)" />
            </linearGradient>
          </defs>
          <path
            d="M 1.5 19.5 Q 1.5 1.5 19.6 1.5 L 81.8 1.5 C 100.4 1.5 107.9 20.8 125.2 20.8 L 228.4 20.8 Q 246.5 20.8 246.5 38.8 L 246.5 146.5 Q 246.5 166.5 228.4 166.5 L 19.6 166.5 Q 1.5 166.5 1.5 146.5 Z"
            fill="none"
            stroke={`url(#${rimGradId})`}
            strokeWidth="2.4"
          />
          <path
            d="M 4 21 Q 4 5.7 20 5.7 L 81.5 5.7 C 99.2 5.7 106.8 25 124.8 25 L 228 25 Q 244 25 244 40"
            fill="none"
            stroke={`url(#${bevelGradId})`}
            strokeWidth="2"
          />
        </svg>

        {/* Subtle micro-etched glass grooves */}
        <div className="relative space-y-[2.5px] opacity-75" aria-hidden="true">
          <div className="h-px bg-[#0c3a75]/[0.08] shadow-[0_1px_0_rgba(255,255,255,0.36)] dark:bg-black/20 dark:shadow-[0_1px_0_rgba(255,255,255,0.18)]" />
          <div className="h-px bg-[#0c3a75]/[0.08] shadow-[0_1px_0_rgba(255,255,255,0.36)] dark:bg-black/20 dark:shadow-[0_1px_0_rgba(255,255,255,0.18)]" />
        </div>
      </div>
    </div>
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

  return (
    <div className="relative flex h-[92px] w-[92px] items-center justify-center">
      {isImage ? (
        <div
          aria-hidden="true"
          className={cn(
            "flex h-[76px] w-[84px] flex-col items-center justify-center gap-1 rounded-[10px] border border-border/70 bg-muted/50 text-muted-foreground transition-opacity duration-250 ease-[var(--ease-out)] dark:border-white/10 dark:bg-muted/35",
            showImage && !imgLoaded && "animate-pulse bg-muted/65",
            showImage && imgLoaded && "opacity-0",
          )}
        >
          <FileTypeIcon name={file.name} size={22} className="opacity-80" />
          {!showImage || imgError ? (
            <span className="text-[9.5px] font-medium tracking-[0.08em] uppercase text-muted-foreground/65">
              {extensionBadge(file.name)}
            </span>
          ) : null}
        </div>
      ) : (
        <>
          <img
            src={documentLight}
            alt=""
            draggable={false}
            className="h-[84px] w-[84px] object-contain dark:hidden"
          />
          <img
            src={documentDark}
            alt=""
            draggable={false}
            className="hidden h-[84px] w-[84px] object-contain dark:block"
          />
          <span className="pointer-events-none absolute top-[56%] left-1/2 flex -translate-x-1/2 -translate-y-1/2">
            <FileTypeIcon name={file.name} size={30} />
          </span>
        </>
      )}

      {/* Natural-aspect-ratio image thumbnail */}
      {showImage ? (
        <PreviewImage
          ref={imgRef}
          data-preview-key={file.key}
          src={thumbUrl!}
          alt={file.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          className={cn(
            "absolute inset-0 m-auto max-h-full max-w-full rounded-[7px] object-contain drop-shadow-[0_2px_8px_rgba(15,23,42,0.10)] transition-[opacity,transform] duration-300 ease-[var(--ease-out-strong)] motion-reduce:transition-opacity dark:drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]",
            imgLoaded ? "scale-100 opacity-100" : "scale-[0.96] opacity-0",
          )}
        />
      ) : null}
    </div>
  );
}

function FolderGridTile({
  list,
  rowHeight,
  folder,
  enterDelayMs = 0,
  isFocused,
  tabStop,
  onFocusItem,
  itemRef,
  isDropTarget,
  onDragOverFolder,
  onDragLeaveFolder,
  onDropFiles,
  onSelectFolder,
  onContextFolder,
  onOpenFolder,
  onDeleteFolder,
}: {
  folder: FolderEntry;
  list: boolean;
  rowHeight?: number;
  enterDelayMs?: number;
  isFocused: boolean;
  tabStop: boolean;
  onFocusItem: () => void;
  isDropTarget?: boolean;
  onDragOverFolder?: (event: React.DragEvent<HTMLElement>) => void;
  onDragLeaveFolder?: () => void;
  onDropFiles?: (event: React.DragEvent<HTMLElement>) => void;
  itemRef: (el: HTMLElement | null) => void;
  onSelectFolder: (detail?: number) => void;
  onContextFolder: () => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
}) {
  const [lockedDelayMs] = useState(enterDelayMs);
  const Tile = list ? TableRow : "div";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Tile
          ref={itemRef}
          data-grid-item="true"
          role={list ? undefined : "option"}
          aria-label={list ? undefined : folder.name}
          aria-selected={isFocused}
          tabIndex={tabStop ? 0 : -1}
          onFocus={(event) => {
            if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) onFocusItem();
          }}
          style={list ? { height: rowHeight } : { "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
          onDragOver={onDragOverFolder}
          onDragLeave={onDragLeaveFolder}
          onDrop={onDropFiles}
          onClick={(event) => {
            event.stopPropagation();
            onSelectFolder(event.detail);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onOpenFolder(folder.prefix);
          }}
          onContextMenu={() => onContextFolder()}
          className={list
            ? cn(FOLDER_LIST_ROW, isFocused && "bg-muted/45", isDropTarget && FOLDER_DROP_TARGET)
            : "file-tile-enter group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"}
        >
          {list ? (
            <FolderListCells name={folder.name}>
              <FileListActions name={folder.name} tabStop={tabStop}>
                <ObjectFolderMenu dropdown folder={folder} onOpenFolder={onOpenFolder} onDeleteFolder={onDeleteFolder} />
              </FileListActions>
            </FolderListCells>
          ) : (
            <>
              <div
                className={cn(
                  "relative flex items-center justify-center rounded-xl p-2 transition-[background-color,box-shadow,transform] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transform-none",
                  isDropTarget
                    ? "scale-105 bg-[var(--brand-soft)]/80 ring-2 ring-[var(--brand)]/60"
                    : isFocused
                      ? "bg-[var(--brand-soft)]/70 ring-1 ring-[var(--brand)]/20 group-hover/item:-translate-y-0.5 group-active/item:scale-[0.97]"
                      : "group-hover/item:-translate-y-0.5 group-hover/item:bg-muted/45 group-active/item:scale-[0.97]",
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
                    "max-w-full truncate rounded-md px-2 py-[1px] text-[12.5px] font-medium leading-4 transition-colors",
                    isFocused
                      ? "bg-foreground text-background"
                      : "text-foreground/95",
                  )}
                >
                  {folder.name}
                </span>
              </div>
            </>
          )}
        </Tile>
      </ContextMenuTrigger>

      <ObjectFolderMenu folder={folder} onOpenFolder={onOpenFolder} onDeleteFolder={onDeleteFolder} />
    </ContextMenu>
  );
}

function FileGridTile({
  list,
  rowHeight,
  connectionId,
  bucket,
  file,
  enterDelayMs = 0,
  eagerThumb = false,
  isSelected,
  selectedCount,
  isFocused,
  tabStop,
  onFocusItem,
  isBusy,
  itemRef,
  draggable,
  onDragStartFile,
  onSelectFile,
  onToggleFile,
  onContextFile,
  actions,
  batchActions,
}: {
  connectionId: string;
  bucket: string;
  file: FileEntry;
  list: boolean;
  rowHeight?: number;
  enterDelayMs?: number;
  eagerThumb?: boolean;
  isSelected: boolean;
  selectedCount: number;
  isFocused: boolean;
  tabStop: boolean;
  onFocusItem: () => void;
  isBusy?: boolean;
  itemRef: (el: HTMLElement | null) => void;
  draggable?: boolean;
  onDragStartFile?: (event: React.DragEvent<HTMLElement>) => void;
  onSelectFile: (event: MouseEvent<HTMLElement>) => void;
  onToggleFile: (next: boolean) => void;
  onContextFile: () => void;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
}) {
  const [lockedDelayMs] = useState(enterDelayMs);
  const Tile = list ? TableRow : "div";
  const cardRef = useRef<HTMLElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbUrl = useThumbnailUrl(connectionId, bucket, file, cardRef, eagerThumb, !list);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [prevThumbUrl, setPrevThumbUrl] = useState(thumbUrl);
  if (thumbUrl !== prevThumbUrl) {
    setPrevThumbUrl(thumbUrl);
    setImgLoaded(false);
    setImgError(false);
  }

  useEffect(() => {
    const el = imgRef.current;
    if (thumbUrl && el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [thumbUrl]);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Tile
          ref={(el: HTMLElement | null) => {
            cardRef.current = el;
            itemRef(el);
          }}
          data-grid-item="true"
          role={list ? undefined : "option"}
          aria-label={list ? undefined : file.name}
          aria-selected={isSelected}
          data-state={list && isSelected ? "selected" : undefined}
          tabIndex={tabStop ? 0 : -1}
          onFocus={(event) => {
            if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) onFocusItem();
          }}
          aria-busy={isBusy || undefined}
          aria-disabled={isBusy || undefined}
          style={list ? { height: rowHeight } : { "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
          draggable={draggable && !isBusy}
          onDragStart={onDragStartFile}
          onClick={(event) => {
            if (isBusy) return;
            event.stopPropagation();
            onSelectFile(event);
          }}
          onDoubleClick={(event) => {
            if (isBusy) return;
            event.stopPropagation();
            actions.onPreview(file);
          }}
          onContextMenu={() => onContextFile()}
          className={cn(
            list
              ? cn(FILE_LIST_ROW, isFocused && !isSelected && "bg-muted/45")
              : "file-tile-enter group/item relative flex cursor-default flex-col items-center text-center outline-none select-none transition-opacity",
            isBusy && "pointer-events-none opacity-55",
          )}
        >
          {list ? (
            <FileListCells
              file={file}
              focused={isFocused}
              renderStatus={(className) => <ObjectStatusBadge className={className} />}
              tabStop={tabStop}
              selected={isSelected}
              onToggle={onToggleFile}
              disabled={isBusy}
            >
              {!isBusy && (
                <ObjectFileActions
                  file={file} tabStop={tabStop} isSelected={isSelected} selectedCount={selectedCount}
                  actions={actions} batchActions={batchActions}
                />
              )}
            </FileListCells>
          ) : (
            <>
              <div
                className={cn(
                  "relative flex items-center justify-center rounded-xl p-2 transition-[background-color,box-shadow,transform] duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 group-active/item:scale-[0.97] motion-reduce:transform-none",
                  isSelected
                    ? "bg-[var(--brand-soft)]/70 ring-1 ring-[var(--brand)]/20"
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
                <MiddleTruncate
                  text={file.name}
                  className={cn(
                    "max-w-full rounded-md px-2 py-[1px] text-[12.5px] font-medium leading-4 transition-colors",
                    isSelected
                      ? "bg-foreground text-background"
                      : "text-foreground/95",
                  )}
                />
                <span className="mt-0.5 truncate text-xs leading-4 tabular-nums text-muted-foreground">
                  {formatBytes(file.size)}
                </span>
              </div>
            </>
          )}
        </Tile>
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

/** Tiles rendered before the sentinel pulls in the next batch. */
const GRID_BATCH = 180;

const NO_UPLOADS: UploadItem[] = [];

export function ObjectsGrid({
  display,
  onDisplayChange,
  connectionId,
  bucket,
  publicBaseUrl: _publicBaseUrl,
  folders,
  files,
  query,
  prefix,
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
  onDownloadSelected,
  onShareSelected,
  onMoveSelected,
  onCopySelected,
  onDeleteSelected,
  onUploadClick,
  onCreateFolderClick,
  onMoveToFolder,
  busyKeys,
  onClearQuery,
  uploads = NO_UPLOADS,
  onVisibleUploadsChange,
  onCancelUpload,
  onRetryUpload,
  onDismissUpload,
}: ObjectsGridProps) {
  const { t } = useI18n();
  const [dropFolderPrefix, setDropFolderPrefix] = useState<string | null>(null);
  // Stagger only during the initial directory reveal; tiles mounted later
  // (after clearing a filter, loading more pages, or starting an upload) appear immediately.
  const hasMountedRef = useRef(false);
  useEffect(() => {
    hasMountedRef.current = true;
  }, []);
  const list = display.layout === "list";
  const { visibleFolders, visibleUploads, fileRows, sortedFiles } = useMemo(
    () => objectRows(folders, files, uploads, query, display),
    [folders, files, uploads, query, display],
  );

  const itemCount = visibleFolders.length + fileRows.length;
  const rowHeight = list && itemCount > VIRTUAL_THRESHOLD ? LIST_ROW_HEIGHT : undefined;
  const selectableFiles = useMemo(
    () => busyKeys?.size ? sortedFiles.filter(file => !busyKeys.has(file.key)) : sortedFiles,
    [sortedFiles, busyKeys],
  );
  const selectableKeys = useMemo(() => selectableFiles.map(file => file.key), [selectableFiles]);
  const allChecked = list && selectableKeys.length > 0 && selectableKeys.every(key => selected.has(key));
  const someChecked = list && !allChecked && selectableKeys.some(key => selected.has(key));

  // Both views share the same incremental rendering and keyboard order.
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
  const latestFocusedKeyRef = useRef<string | null>(focusedKey);
  latestFocusedKeyRef.current = focusedKey;
  const lastPlainSelectRef = useRef<{
    key: string;
    at: number;
    prevSelected: Set<string>;
    prevFocused: string | null;
  } | null>(null);
  const [marqueePortalHost, setMarqueePortalHost] = useState<HTMLElement | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const anchorFileKey = useRef<string | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const gridAreaRef = useRef<HTMLDivElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const latestSelectionRef = useRef({ selected, sortedFiles: selectableFiles, onSelectSet });
  useEffect(() => {
    latestSelectionRef.current = { selected, sortedFiles: selectableFiles, onSelectSet };
  }, [selected, selectableFiles, onSelectSet]);

  const hasGridCanvas =
    folders.length + files.length + visibleUploads.length > 0 &&
    visibleFolders.length + sortedFiles.length + visibleUploads.length > 0;

  const gridResetKey = `${connectionId}\0${bucket}\0${visibleFolders.length}\0${sortedFiles.length}\0${visibleUploads.length}\0${query}`;
  useGridColumnFlip(gridContainerRef, itemRefs, !list && hasGridCanvas && visibleFolders.length + fileRows.length <= 80, gridResetKey);

  function cancelPendingClick() {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }

  function scheduleClearSuppressClick() {
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressNextClickRef.current = false;
    }, 60);
  }

  useEffect(() => {
    return () => {
      cancelPendingClick();
      if (suppressClickTimerRef.current !== null) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  const navigableItems = useMemo(
    () => [
      ...visibleFolders.map((folder) => ({
        id: `folder:${folder.prefix}`,
        kind: "folder" as const,
        folder,
      })),
      ...selectableFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
    ],
    [visibleFolders, selectableFiles],
  );

  if (focusedKey && !navigableItems.some((item) => item.id === focusedKey)) {
    setFocusedKey(null);
  }

  const tabStop = focusedKey ?? navigableItems[0]?.id;
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    if (id !== focusedKey) return;
    const el = itemRefs.current.get(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  });

  function clearFileSelection() {
    if (selected.size > 0) {
      onSelectSet(new Set());
    }
  }

  function handleSelectFolder(folder: FolderEntry, detail = 1) {
    if (detail > 1 || wasContextMenuJustClosed()) {
      cancelPendingClick();
      return;
    }
    cancelPendingClick();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      lastPlainSelectRef.current = null;
      const rowId = `folder:${folder.prefix}`;
      clearFileSelection();
      anchorFileKey.current = null;
      setFocusedKey((current) => (current === rowId ? null : rowId));
    }, 220);
  }

  function handleContextFolder(_folder: FolderEntry) {
    cancelPendingClick();
  }

  function handleOpenFolderNow(prefix: string) {
    cancelPendingClick();
    lastPlainSelectRef.current = null;
    onOpenFolder(prefix);
  }

  function handlePreviewNow(file: FileEntry) {
    cancelPendingClick();
    const snapshot = lastPlainSelectRef.current;
    if (
      snapshot &&
      snapshot.key === file.key &&
      Date.now() - snapshot.at <= 500
    ) {
      lastPlainSelectRef.current = null;
      onSelectSet(new Set(snapshot.prevSelected));
      setFocusedKey(snapshot.prevFocused);
    }
    onPreview(file, sortedFiles);
  }

  function handleContextFile(_file: FileEntry) {
    cancelPendingClick();
  }

  function handleSelectFile(file: FileEntry, event: MouseEvent<HTMLElement>) {
    if (event.detail > 1 || wasContextMenuJustClosed()) {
      cancelPendingClick();
      return;
    }
    const rowId = `file:${file.key}`;
    const isMod = event.metaKey || event.ctrlKey;
    const isShift = event.shiftKey;

    if (isShift) {
      cancelPendingClick();
      lastPlainSelectRef.current = null;
      const anchorKey =
        anchorFileKey.current ??
        selectableKeys.find(key => selected.has(key)) ??
        file.key;
      const startIdx = selectableKeys.indexOf(anchorKey);
      const endIdx = selectableKeys.indexOf(file.key);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeKeys = selectableKeys.slice(lo, hi + 1);
        const next = isMod ? new Set([...selected, ...rangeKeys]) : new Set(rangeKeys);
        anchorFileKey.current = anchorKey;
        setFocusedKey(rowId);
        onSelectSet(next);
        return;
      }
    }

    if (isMod) {
      cancelPendingClick();
      lastPlainSelectRef.current = null;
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
      const prevSelected = new Set(latestSelectionRef.current.selected);
      const prevFocused = latestFocusedKeyRef.current;
      if (prevSelected.has(file.key) && prevSelected.size === 1) {
        lastPlainSelectRef.current = null;
        onSelectSet(new Set());
        anchorFileKey.current = null;
        setFocusedKey(null);
      } else {
        lastPlainSelectRef.current = {
          key: file.key,
          at: Date.now(),
          prevSelected,
          prevFocused,
        };
        onSelectSet(new Set([file.key]));
        anchorFileKey.current = file.key;
        setFocusedKey(rowId);
      }
    }, 220);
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

    return attachGridMarquee(scrollContainer, {
      latestSelectionRef,
      itemRefs,
      anchorFileKey,
      suppressNextClickRef,
      cancelPendingClick,
      scheduleClearSuppressClick,
      setFocusedKey,
      setMarqueeBox,
    });
  }, [hasGridCanvas]);

  const gridKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    function findVerticalNeighbor(
      currentId: string,
      direction: "up" | "down",
    ): string | null {
      if (list) {
        const index = navigableItems.findIndex(item => item.id === currentId);
        return navigableItems[index + (direction === "down" ? 1 : -1)]?.id ?? null;
      }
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
      cancelPendingClick();
      lastPlainSelectRef.current = null;
      pendingFocus.current = item.id;
      setFocusedKey(item.id);
      if (item.kind === "file" && !itemRefs.current.has(item.id)) {
        const row = fileRows.findIndex((entry) => entry.kind === "file" && entry.file.key === item.file.key);
        setRenderLimit((limit) => Math.max(limit, row + 1));
      }

      if (item.kind === "file") {
        if (shiftKey) {
          const anchor = anchorFileKey.current ?? item.file.key;
          const startIdx = selectableKeys.indexOf(anchor);
          const endIdx = selectableKeys.indexOf(item.file.key);
          if (startIdx >= 0 && endIdx >= 0) {
            const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
            anchorFileKey.current = anchor;
            onSelectSet(new Set(selectableKeys.slice(lo, hi + 1)));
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
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("button, a, input, textarea, select, [contenteditable='true'], [role=tab], [role=checkbox]")) return;
      if (
        document.querySelector(
          '[data-stage-preview="true"], [data-slot="dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"]',
        )
      ) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        if (selectableKeys.length === 0) return;
        event.preventDefault();
        cancelPendingClick();
        lastPlainSelectRef.current = null;
        onSelectSet(new Set(selectableKeys));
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
          const singleFile = selectableFiles.find((file) => file.key === singleKey);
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

      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        navigateToItem(navigableItems[event.key === "Home" ? 0 : navigableItems.length - 1], event.shiftKey);
        return;
      }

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
          const singleFile = selectableFiles.find((file) => file.key === singleKey);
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

    gridKeyDownRef.current = handleKeyDown;
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => gridKeyDownRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const onVisibleUploadsChangeRef = useRef(onVisibleUploadsChange);
  onVisibleUploadsChangeRef.current = onVisibleUploadsChange;
  const uploadVisibilityKey = visibleUploads
    .map((upload) => upload.id)
    .join("\u0000");

  useEffect(() => {
    const area = gridAreaRef.current;
    if (!area) return;
    const scroller = area.closest<HTMLElement>(".app-scroll");
    const elements = Array.from(
      area.querySelectorAll<HTMLElement>("[data-upload-id]"),
    );
    if (!scroller || elements.length === 0) {
      onVisibleUploadsChangeRef.current?.([]);
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      onVisibleUploadsChangeRef.current?.(
        elements
          .map((element) => element.getAttribute("data-upload-id"))
          .filter((id): id is string => Boolean(id)),
      );
      return;
    }
    const visible = new Set<string>();
    const publish = () => {
      onVisibleUploadsChangeRef.current?.([...visible]);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.getAttribute("data-upload-id");
          if (!id) continue;
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        publish();
      },
      { root: scroller, threshold: UPLOAD_VISIBLE_RATIO },
    );
    for (const element of elements) observer.observe(element);
    return () => {
      observer.disconnect();
      onVisibleUploadsChangeRef.current?.([]);
    };
  }, [uploadVisibilityKey, renderLimit, display]);

  if (folders.length + files.length === 0 && visibleUploads.length === 0) {
    return (
      <BucketEmptyState
        hasPrefix={Boolean(prefix)}
        onUploadClick={onUploadClick}
        onCreateFolderClick={onCreateFolderClick}
      />
    );
  }

  if (visibleFolders.length + sortedFiles.length === 0 && visibleUploads.length === 0) {
    return (
      <Empty className="data-empty-in bg-card/70">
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

  const rows = (
    <>
      {visibleFolders.map((folder, index) => {
        const rowId = `folder:${folder.prefix}`;
        return (
          <FolderGridTile
            list={list}
            rowHeight={rowHeight}
            key={folder.prefix}
            folder={folder}
            enterDelayMs={hasMountedRef.current ? 0 : tileEnterDelayMs(index)}
            isFocused={focusedKey === rowId}
            tabStop={tabStop === rowId}
            onFocusItem={() => setFocusedKey(rowId)}
            isDropTarget={dropFolderPrefix === folder.prefix}
            onDragOverFolder={(event) => {
              if (!onMoveToFolder) return;
              if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              if (dropFolderPrefix !== folder.prefix) setDropFolderPrefix(folder.prefix);
            }}
            onDragLeaveFolder={() => {
              if (dropFolderPrefix === folder.prefix) setDropFolderPrefix(null);
            }}
            onDropFiles={(event) => {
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
                if (targets.length > 0) {
                  void onMoveToFolder(targets, folder.prefix);
                }
              } catch {
                // Ignore malformed drag payload
              }
            }}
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

      {fileRows.slice(0, renderLimit).map((row, rowIndex) => {
        const tileIndex = visibleFolders.length + rowIndex;
        const enterDelayMs = hasMountedRef.current ? 0 : tileEnterDelayMs(tileIndex);
        return row.kind === "upload" ? (
          <UploadGridTile
            list={list}
            rowHeight={rowHeight}
            key={`upload-${row.upload.id}`}
            upload={row.upload}
            enterDelayMs={enterDelayMs}
            onCancel={onCancelUpload}
            onRetry={onRetryUpload}
            onDismiss={onDismissUpload}
          />
        ) : (
          <FileGridTile
            list={list}
            rowHeight={rowHeight}
            key={row.file.key}
            connectionId={connectionId}
            bucket={bucket}
            file={row.file}
            enterDelayMs={enterDelayMs}
            eagerThumb={tileIndex < EAGER_THUMB_COUNT}
            isSelected={selected.has(row.file.key)}
            selectedCount={selected.size}
            isFocused={focusedKey === `file:${row.file.key}`}
            tabStop={tabStop === `file:${row.file.key}`}
            onFocusItem={() => setFocusedKey(`file:${row.file.key}`)}
            isBusy={Boolean(busyKeys?.has(row.file.key))}
            draggable={Boolean(onMoveToFolder)}
            onDragStartFile={(event) => {
              if (!onMoveToFolder || busyKeys?.has(row.file.key)) return;
              const rawKeys = selected.has(row.file.key) ? [...selected] : [row.file.key];
              const keys = rawKeys.filter((k) => !busyKeys?.has(k));
              if (keys.length === 0) {
                event.preventDefault();
                return;
              }
              event.dataTransfer.setData(DRAG_MIME, JSON.stringify(keys));
              event.dataTransfer.effectAllowed = "move";
            }}
            itemRef={(el) => {
              const rowId = `file:${row.file.key}`;
              if (el) itemRefs.current.set(rowId, el);
              else itemRefs.current.delete(rowId);
            }}
            onSelectFile={(event) => handleSelectFile(row.file, event)}
            onToggleFile={next => {
              cancelPendingClick();
              lastPlainSelectRef.current = null;
              anchorFileKey.current = next ? row.file.key : null;
              setFocusedKey(next ? `file:${row.file.key}` : null);
              onToggle(row.file.key, next);
            }}
            onContextFile={() => handleContextFile(row.file)}
            actions={fileActions}
            batchActions={batchActions}
          />
        );
      })}
    </>
  );

  return (
    <div
      ref={gridAreaRef}
      className="relative min-w-0 flex-1 pb-2 select-none"
      onClick={(event) => {
        if (suppressNextClickRef.current) {
          suppressNextClickRef.current = false;
          return;
        }
        if (wasContextMenuJustClosed()) return;
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(
            '[data-grid-item="true"], tr, button, a, input, [role="menu"], [role="menuitem"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"]',
          )
        ) {
          return;
        }
        cancelPendingClick();
        lastPlainSelectRef.current = null;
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

      {list ? (
        <FileListTable
          label={bucket}
          rowCount={itemCount + (prefix ? 2 : 1)}
          sort={display}
          onSort={field => onDisplayChange(changeObjectSort(display, field))}
          checked={allChecked || (someChecked ? "indeterminate" : false)}
          disabled={!selectableKeys.length}
          onToggleAll={next => {
            cancelPendingClick();
            lastPlainSelectRef.current = null;
            anchorFileKey.current = null;
            setFocusedKey(null);
            onToggleAll(next, selectableKeys);
          }}
        >
          {prefix ? (
            <ParentFolderRow onOpen={() => handleOpenFolderNow(parentOf(prefix.replace(/\/$/, "")))} />
          ) : null}
          {rows}
        </FileListTable>
      ) : (
        <div
          ref={gridContainerRef}
          role="listbox"
          aria-label={bucket}
          aria-multiselectable="true"
          className="relative -mx-2 grid grid-cols-[repeat(auto-fill,116px)] justify-start gap-x-4 gap-y-5"
        >
          {rows}
        </div>
      )}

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
              className="pointer-events-none absolute z-30 rounded-[4px] selection-marquee"
            />,
            marqueePortalHost,
          )
        : null}
    </div>
  );
}
