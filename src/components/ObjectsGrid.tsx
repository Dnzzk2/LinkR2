import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  CheckCircle2,
  CircleSlash,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Link2,
  Pencil,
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
import { api } from "@/lib/api";
import {
  UPLOAD_VISIBLE_RATIO,
  shortUploadFailureReason,
} from "@/lib/errorFeedback";
import { extensionOf, fileKind, formatBytes } from "@/lib/format";
import { attachGridMarquee } from "@/lib/gridMarquee";
import { useI18n } from "@/lib/i18n";
import { resolveSpacedriveIcon } from "@/lib/spacedriveIcons";
import { thumbnailUrl } from "@/lib/thumbnailCache";
import { cn } from "@/lib/utils";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import type { FileEntry, FolderEntry, UploadItem } from "@/types";
import {
  ArchiveIcon,
  AudioIcon,
  FileIcon,
  FolderIcon,
  ImageIcon as DocumentImageIcon,
  PdfIcon,
  VideoIcon,
} from "./Icons";

const DRAG_MIME = "application/x-linkr2-keys";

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
  onMoveToFolder?: (files: FileEntry[], targetFolderPrefix: string) => Promise<void>;
  busyKeys?: Set<string>;
  onClearQuery: () => void;
  uploads?: UploadItem[];
  onVisibleUploadsChange?: (ids: string[]) => void;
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
const EAGER_THUMB_COUNT = 24;

/**
 * Decelerating wave stagger for initial grid reveal: early tiles ripple in
 * crisply (~24ms apart) and tighten smoothly so large folders finish fast.
 */
function tileEnterDelayMs(index: number): number {
  if (index <= 0) return 0;
  if (index >= 18) return 240;
  const t = index / 18;
  return Math.round((1 - (1 - t) * (1 - t)) * 240);
}

function useThumbnailUrl(
  connectionId: string,
  bucket: string,
  file: FileEntry,
  cardRef: RefObject<HTMLDivElement | null>,
  eager = false,
): string | null {
  const ext = extensionOf(file.name);
  const isThumbCandidate =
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

/** Module-level cache for lazy folder peeking previews (max 2 files per folder). */
const folderPreviewCache = new Map<string, FileEntry[]>();
const folderPreviewInflight = new Map<string, Promise<FileEntry[]>>();

function pickFolderPreviewFiles(files: FileEntry[]): FileEntry[] {
  if (files.length === 0) return [];
  // Prefer images first so photo folders show rich thumbnails, then other files.
  const images = files.filter((f) => fileKind(f.name) === "image");
  const others = files.filter((f) => fileKind(f.name) !== "image");
  return [...images, ...others].slice(0, 2);
}

function useFolderPreviewFiles(
  connectionId: string,
  bucket: string,
  prefix: string,
  tileRef: RefObject<HTMLDivElement | null>,
): FileEntry[] {
  const cacheKey = `${connectionId}:${bucket}:${prefix}`;
  const [items, setItems] = useState<FileEntry[]>(
    () => folderPreviewCache.get(cacheKey) ?? [],
  );

  useEffect(() => {
    const cached = folderPreviewCache.get(cacheKey);
    if (cached) {
      setItems(cached);
      return;
    }
    const node = tileRef.current;
    if (!node) return;
    let cancelled = false;

    const load = () => {
      let req = folderPreviewInflight.get(cacheKey);
      if (!req) {
        req = api
          .objects(bucket, prefix, undefined, connectionId)
          .then((listing) => {
            const picked = pickFolderPreviewFiles(listing.files);
            folderPreviewCache.set(cacheKey, picked);
            return picked;
          })
          .catch(() => {
            folderPreviewCache.set(cacheKey, []);
            return [];
          })
          .finally(() => {
            folderPreviewInflight.delete(cacheKey);
          });
        folderPreviewInflight.set(cacheKey, req);
      }
      void req.then((picked) => {
        if (!cancelled) setItems(picked);
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [cacheKey, bucket, prefix, connectionId, tileRef]);

  return items;
}

function FolderPeekSheet({
  connectionId,
  bucket,
  file,
  position,
}: {
  connectionId: string;
  bucket: string;
  file?: FileEntry;
  position: "left" | "right";
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbSrc = file && fileKind(file.name) === "image"
    ? thumbnailUrl(connectionId, bucket, file)
    : null;
  const [prevSrc, setPrevSrc] = useState(thumbSrc);
  if (thumbSrc !== prevSrc) {
    setPrevSrc(thumbSrc);
    setImgFailed(false);
    setImgLoaded(false);
  }

  useEffect(() => {
    const el = imgRef.current;
    if (thumbSrc && el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [thumbSrc]);

  const posClass =
    position === "left"
      ? "top-[9%] left-[11%] h-[64%] w-[47%] -rotate-[5deg] group-hover/item:-translate-y-1.5 group-hover/item:-rotate-[8deg]"
      : "top-[12%] right-[10%] h-[60%] w-[45%] rotate-[3.5deg] group-hover/item:-translate-y-1 group-hover/item:rotate-[6.5deg]";

  if (!file) {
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

  const isImage = Boolean(thumbSrc) && !imgFailed;
  const badge = extensionBadge(file.name);

  return (
    <div
      aria-hidden="true"
      className={cn(
        "absolute overflow-hidden rounded-[4px] bg-white p-[1.5px] shadow-[0_1px_4px_rgba(15,35,70,0.18)] transition-transform duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none",
        posClass,
      )}
    >
      {isImage ? (
        <img
          ref={imgRef}
          src={thumbSrc!}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgFailed(true)}
          className={cn(
            "h-full w-full rounded-[3px] object-cover transition-opacity duration-250 ease-[var(--ease-out)]",
            imgLoaded ? "opacity-100" : "opacity-0",
          )}
        />
      ) : (
        <div className="flex h-full w-full flex-col justify-between rounded-[3px] bg-gradient-to-b from-slate-50 to-slate-100/90 px-1.5 py-1 text-left">
          <span className="truncate text-[7px] font-bold tracking-tight text-slate-600">
            {badge}
          </span>
          <div className="space-y-[2px] opacity-40">
            <div className="h-[2px] w-4/5 rounded-full bg-slate-400" />
            <div className="h-[2px] w-3/5 rounded-full bg-slate-400" />
          </div>
        </div>
      )}
    </div>
  );
}

/** Sculpted frosted liquid-glass sky-blue macOS folder silhouette inside the 92x92 jewel stage. */
function UnifiedFolderArt({
  connectionId,
  bucket,
  previewFiles = [],
}: {
  connectionId: string;
  bucket: string;
  previewFiles?: FileEntry[];
}) {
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

      {/* Peeking real file thumbnails / file sheets (softly refracted behind the frosted glass pocket) */}
      <FolderPeekSheet
        connectionId={connectionId}
        bucket={bucket}
        file={previewFiles[0]}
        position="left"
      />
      {previewFiles.length !== 1 ? (
        <FolderPeekSheet
          connectionId={connectionId}
          bucket={bucket}
          file={previewFiles[1]}
          position="right"
        />
      ) : null}

      {/* Soft cast shadow directly behind the front glass lip to separate glass from inner sheets */}
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="pointer-events-none absolute inset-x-0 top-[24.5%] bottom-0 bg-gradient-to-b from-[#0d3572]/18 via-transparent to-transparent blur-[1px] dark:from-black/35"
      />

      {/* Sculpted S-curve liquid-glass front pocket */}
      <div
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className="origin-bottom absolute inset-x-0 bottom-0 top-[26%] flex flex-col justify-end overflow-hidden bg-[linear-gradient(168deg,rgba(224,244,255,0.58)_0%,rgba(128,200,255,0.44)_36%,rgba(62,155,245,0.54)_74%,rgba(40,128,234,0.68)_100%)] px-2.5 pb-1.5 backdrop-blur-[8px] backdrop-saturate-[190%] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-11deg)] motion-reduce:group-hover/item:transform-none dark:bg-[linear-gradient(168deg,rgba(168,218,255,0.34)_0%,rgba(78,154,234,0.36)_40%,rgba(38,106,192,0.52)_76%,rgba(24,80,158,0.68)_100%)]"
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
            "flex h-[76px] w-[84px] flex-col items-center justify-center gap-1 rounded-[10px] border border-border/70 bg-muted/50 text-muted-foreground transition-opacity duration-250 ease-[var(--ease-out)] dark:border-white/10 dark:bg-muted/35",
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
            "absolute inset-0 m-auto max-h-full max-w-full rounded-[7px] object-contain drop-shadow-[0_2px_8px_rgba(15,23,42,0.10)] transition-[opacity,transform] duration-300 ease-[var(--ease-out-strong)] motion-reduce:transition-opacity dark:drop-shadow-[0_4px_12px_rgba(0,0,0,0.4)]",
            imgLoaded ? "scale-100 opacity-100" : "scale-[0.96] opacity-0",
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
  connectionId,
  bucket,
  folder,
  enterDelayMs = 0,
  isFocused,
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
  connectionId: string;
  bucket: string;
  folder: FolderEntry;
  enterDelayMs?: number;
  isFocused: boolean;
  isDropTarget?: boolean;
  onDragOverFolder?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeaveFolder?: () => void;
  onDropFiles?: (event: React.DragEvent<HTMLDivElement>) => void;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFolder: (detail?: number) => void;
  onContextFolder: () => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
}) {
  const { t } = useI18n();
  const [lockedDelayMs] = useState(enterDelayMs);
  const tileRef = useRef<HTMLDivElement | null>(null);
  const previewFiles = useFolderPreviewFiles(connectionId, bucket, folder.prefix, tileRef);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={(el) => {
            tileRef.current = el;
            itemRef(el);
          }}
          data-grid-item="true"
          role="button"
          tabIndex={0}
          style={{ "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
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
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onOpenFolder(folder.prefix);
            }
          }}
          className="file-tile-enter group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"
        >
          {/* Spacedrive-style compact 92x92 icon box with tight p-2 selection halo */}
          <div
            className={cn(
              "relative flex items-center justify-center rounded-xl p-2 transition-[background-color,box-shadow,transform] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transform-none",
              isDropTarget
                ? "scale-105 bg-[var(--brand-soft)]/80 ring-2 ring-[var(--brand)]/60"
                : isFocused
                  ? "bg-muted/85 ring-1 ring-foreground/15 group-hover/item:-translate-y-0.5 group-active/item:scale-[0.97]"
                  : "group-hover/item:-translate-y-0.5 group-hover/item:bg-muted/45 group-active/item:scale-[0.97]",
            )}
          >
            <div className="flex h-[92px] w-[92px] items-center justify-center">
              <UnifiedFolderArt
                connectionId={connectionId}
                bucket={bucket}
                previewFiles={previewFiles}
              />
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
  enterDelayMs = 0,
  eagerThumb = false,
  isSelected,
  selectedCount,
  isFocused,
  isBusy,
  itemRef,
  draggable,
  onDragStartFile,
  onSelectFile,
  onContextFile,
  actions,
  batchActions,
}: {
  connectionId: string;
  bucket: string;
  file: FileEntry;
  enterDelayMs?: number;
  eagerThumb?: boolean;
  isSelected: boolean;
  selectedCount: number;
  isFocused: boolean;
  isBusy?: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  draggable?: boolean;
  onDragStartFile?: (event: React.DragEvent<HTMLDivElement>) => void;
  onSelectFile: (event: MouseEvent<HTMLDivElement>) => void;
  onContextFile: () => void;
  actions: FileActionCallbacks;
  batchActions: BatchSelectionActions;
}) {
  const [lockedDelayMs] = useState(enterDelayMs);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbUrl = useThumbnailUrl(connectionId, bucket, file, cardRef, eagerThumb);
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
        <div
          ref={(el) => {
            cardRef.current = el;
            itemRef(el);
          }}
          data-grid-item="true"
          role="button"
          tabIndex={0}
          aria-busy={isBusy || undefined}
          style={{ "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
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
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              actions.onPreview(file);
            }
          }}
          className={cn(
            "file-tile-enter group/item relative flex cursor-default flex-col items-center text-center outline-none select-none transition-opacity",
            isBusy && "pointer-events-none opacity-55",
          )}
        >
          {/* Spacedrive-style compact 92x92 icon/thumb box with tight p-2 selection halo */}
          <div
            className={cn(
              "relative flex items-center justify-center rounded-xl p-2 transition-[background-color,box-shadow,transform] duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 group-active/item:scale-[0.97] motion-reduce:transform-none",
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
  if (status === "error") {
    return <AlertCircle className="size-6 text-destructive" aria-hidden="true" />;
  }
  if (status === "canceled") {
    return <CircleSlash className="size-6 text-muted-foreground" aria-hidden="true" />;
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

function UploadKindIcon({ name }: { name: string }) {
  const kind = fileKind(name);
  const icon =
    kind === "image" ? (
      <DocumentImageIcon size={14} />
    ) : kind === "video" ? (
      <VideoIcon size={14} />
    ) : kind === "audio" ? (
      <AudioIcon size={14} />
    ) : kind === "pdf" ? (
      <PdfIcon size={14} />
    ) : kind === "archive" || kind === "zip" ? (
      <ArchiveIcon size={14} />
    ) : (
      <FileIcon size={14} />
    );
  return <span className="shrink-0 text-muted-foreground/80">{icon}</span>;
}

function UploadGridTile({
  upload,
  enterDelayMs = 0,
  onCancel,
  onRetry,
  onDismiss,
}: {
  upload: UploadItem;
  enterDelayMs?: number;
  onCancel?: (id: string) => void;
  onRetry?: (upload: UploadItem) => void;
  onDismiss?: (id: string) => void;
}) {
  const { t } = useI18n();
  const [lockedDelayMs] = useState(enterDelayMs);
  const statusText =
    upload.status === "uploading"
      ? `${Math.round(upload.progress * 100)}%`
      : upload.status === "done"
        ? t("完成")
        : upload.status === "canceled"
          ? t("已取消")
          : undefined;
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
    <div
      data-grid-upload="true"
      data-upload-id={upload.id}
      aria-busy={upload.status === "uploading"}
      title={upload.status === "uploading" && upload.detail ? upload.detail : inlineFailure}
      style={{ "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
      className="file-tile-enter relative flex flex-col items-center text-center"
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
            size="icon-xs"
            aria-label={t("移除")}
            title={t("移除")}
            onClick={() => onDismiss(upload.id)}
          >
            <X />
          </Button>
        ) : null}
      </div>

      <div className="rounded-xl p-2">
        <div
          className={cn(
            "relative flex size-[92px] flex-col items-center justify-center gap-1.5 rounded-[14px] bg-muted/45 ring-1 ring-border/70",
            upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
          )}
        >
          <UploadProgressGlyph progress={upload.progress} status={upload.status} />
          {statusText ? (
            <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
              {statusText}
            </span>
          ) : inlineFailure ? (
            <span className="line-clamp-2 max-w-[76px] text-center text-[10.5px] leading-[14px] font-medium text-muted-foreground">
              {inlineFailure}
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-2 w-full min-w-0 px-0.5">
        <div className="flex min-w-0 items-center justify-center gap-1">
          <UploadKindIcon name={upload.name} />
          <MiddleTruncate
            text={upload.name}
            className="min-w-0 text-[12.5px] font-medium text-foreground/95"
          />
        </div>
        <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/75">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"}
          {upload.status !== "error" && statusText ? ` · ${statusText}` : ""}
        </p>
        {upload.status === "uploading" && upload.detail ? (
          <p
            className="mt-0.5 truncate text-[10px] leading-[13px] text-muted-foreground/75"
            title={upload.detail}
          >
            {upload.detail}
          </p>
        ) : null}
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
  onMoveToFolder,
  busyKeys,
  onClearQuery,
  uploads = [],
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
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const gridAreaRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const latestSelectionRef = useRef({ selected, sortedFiles, onSelectSet });
  useEffect(() => {
    latestSelectionRef.current = { selected, sortedFiles, onSelectSet };
  }, [selected, sortedFiles, onSelectSet]);

  const hasGridCanvas =
    folders.length + files.length + visibleUploads.length > 0 &&
    visibleFolders.length + visibleFiles.length + visibleUploads.length > 0;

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
      ...sortedFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
    ],
    [visibleFolders, sortedFiles],
  );

  if (focusedKey && !navigableItems.some((item) => item.id === focusedKey)) {
    setFocusedKey(null);
  }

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

  function handleContextFolder(_folder: FolderEntry) {
    cancelPendingClick();
  }

  function handleOpenFolderNow(prefix: string) {
    cancelPendingClick();
    onOpenFolder(prefix);
  }

  function handlePreviewNow(file: FileEntry) {
    cancelPendingClick();
    onPreview(file, sortedFiles);
  }

  function handleContextFile(_file: FileEntry) {
    cancelPendingClick();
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
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"]',
        )
      ) {
        return;
      }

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
  }, [uploadVisibilityKey, renderLimit]);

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
      className="relative flex-1 pb-2 select-none"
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
        {visibleFolders.map((folder, index) => {
          const rowId = `folder:${folder.prefix}`;
          return (
            <FolderGridTile
              key={folder.prefix}
              connectionId={connectionId}
              bucket={bucket}
              folder={folder}
              enterDelayMs={hasMountedRef.current ? 0 : tileEnterDelayMs(index)}
              isFocused={focusedKey === rowId}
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
                    folderPreviewCache.delete(`${connectionId}:${bucket}:${folder.prefix}`);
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
              key={`upload-${row.upload.id}`}
              upload={row.upload}
              enterDelayMs={enterDelayMs}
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
              enterDelayMs={enterDelayMs}
              eagerThumb={tileIndex < EAGER_THUMB_COUNT}
              isSelected={selected.has(row.file.key)}
              selectedCount={selected.size}
              isFocused={focusedKey === `file:${row.file.key}`}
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
              onContextFile={() => handleContextFile(row.file)}
              actions={fileActions}
              batchActions={batchActions}
            />
          );
        })}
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
