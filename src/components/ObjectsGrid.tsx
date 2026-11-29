import {
  useEffect,
  useMemo,
  useRef,
  useState,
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

function mayHaveAlphaChannel(name: string): boolean {
  return ["png", "svg", "webp", "gif", "ico", "avif"].includes(extensionOf(name));
}

type FolderPersonality = "sky" | "media" | "video" | "audio" | "archive";

function folderPersonality(name: string): FolderPersonality {
  const lower = name.toLowerCase();
  if (/(photo|image|img|pic|avatar|asset|media|gallery|screenshot|照片|图片|素材)/.test(lower)) {
    return "media";
  }
  if (/(video|movie|clip|film|record|视频)/.test(lower)) {
    return "video";
  }
  if (/(music|audio|sound|podcast|song|音频|音乐)/.test(lower)) {
    return "audio";
  }
  if (/(backup|archive|dist|build|release|bundle|zip|export|备份|归档)/.test(lower)) {
    return "archive";
  }
  return "sky";
}

const FOLDER_PALETTES: Record<
  FolderPersonality,
  { back: string; front: string; glow: string; rim: string }
> = {
  sky: {
    back: "from-[#b4d7fb] to-[#87baf3] dark:from-[#365b8c] dark:to-[#22395c]",
    front:
      "from-[#a6d1fb]/86 via-[#7fb4f6]/92 to-[#5e98e8]/96 dark:from-[#4674ae]/86 dark:via-[#2e5180]/92 dark:to-[#1e375c]/96",
    glow: "bg-sky-500/20 dark:bg-sky-400/12",
    rim: "rgba(255,255,255,0.72)",
  },
  media: {
    back: "from-[#a8dcfa] to-[#74bde9] dark:from-[#2d6285] dark:to-[#1e425d]",
    front:
      "from-[#9ad7fa]/86 via-[#6ebce9]/92 to-[#4aa0da]/96 dark:from-[#3b7aa3]/86 dark:via-[#26587b]/92 dark:to-[#193d59]/96",
    glow: "bg-cyan-500/20 dark:bg-cyan-400/12",
    rim: "rgba(255,255,255,0.72)",
  },
  video: {
    back: "from-[#b8c6f7] to-[#8a9ee6] dark:from-[#3b477d] dark:to-[#252e57]",
    front:
      "from-[#adbcf6]/86 via-[#8499e6]/92 to-[#627ad6]/96 dark:from-[#4b5b9b]/86 dark:via-[#334073]/92 dark:to-[#232d54]/96",
    glow: "bg-indigo-500/20 dark:bg-indigo-400/12",
    rim: "rgba(255,255,255,0.68)",
  },
  audio: {
    back: "from-[#d0befa] to-[#a98df0] dark:from-[#533f87] dark:to-[#382961]",
    front:
      "from-[#c9b5f9]/86 via-[#a68aef]/92 to-[#896be0]/96 dark:from-[#6951a8]/86 dark:via-[#4b387e]/92 dark:to-[#35275c]/96",
    glow: "bg-violet-500/20 dark:bg-violet-400/12",
    rim: "rgba(255,255,255,0.68)",
  },
  archive: {
    back: "from-[#f6d99c] to-[#ebb660] dark:from-[#7d5e2b] dark:to-[#59411b]",
    front:
      "from-[#f5d390]/88 via-[#eab256]/93 to-[#dc9734]/97 dark:from-[#947134]/88 dark:via-[#715222]/93 dark:to-[#543b15]/97",
    glow: "bg-amber-500/22 dark:bg-amber-400/12",
    rim: "rgba(255,250,235,0.74)",
  },
};

function FolderPeekingInserts({ personality }: { personality: FolderPersonality }) {
  if (personality === "media") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[10%] left-[14%] h-[54%] w-[40%] -rotate-[6deg] rounded-[6px] bg-white p-1 shadow-[0_2px_6px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.06] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-2 group-hover/item:-rotate-[9deg] motion-reduce:transition-none dark:bg-slate-100"
        >
          <div className="h-[72%] w-full overflow-hidden rounded-[3px] bg-gradient-to-br from-sky-300 via-cyan-200 to-amber-200" />
          <div className="mt-1 h-[2px] w-2/3 rounded-full bg-slate-300/80" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[12%] right-[11%] h-[54%] w-[41%] rotate-[4deg] rounded-[6px] bg-white p-1 shadow-[0_2px_8px_rgba(15,35,70,0.16)] ring-1 ring-black/[0.06] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1.5 group-hover/item:rotate-[7deg] motion-reduce:transition-none dark:bg-slate-100"
        >
          <div className="relative h-[72%] w-full overflow-hidden rounded-[3px] bg-gradient-to-tr from-indigo-300 via-sky-200 to-rose-200">
            <span className="absolute top-1 right-1.5 size-1.5 rounded-full bg-amber-200/90" />
          </div>
          <div className="mt-1 h-[2px] w-1/2 rounded-full bg-slate-300/80" />
        </div>
      </>
    );
  }

  if (personality === "audio") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[8%] right-[14%] flex size-[46%] items-center justify-center rounded-full bg-gradient-to-tr from-zinc-900 via-zinc-800 to-zinc-700 shadow-[0_3px_10px_rgba(15,23,42,0.28)] ring-1 ring-white/15 transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-2 group-hover/item:rotate-[14deg] motion-reduce:transition-none"
        >
          <span className="size-3.5 rounded-full bg-violet-400/90 ring-2 ring-white/80" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[13%] left-[12%] flex h-[50%] w-[44%] -rotate-[4deg] flex-col gap-1.5 rounded-[6px] bg-white/95 p-2 shadow-[0_2px_6px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.05] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1.5 group-hover/item:-rotate-[7deg] motion-reduce:transition-none"
        >
          <span className="h-[2px] w-3/4 rounded-full bg-violet-300/80" />
          <span className="h-[2px] w-1/2 rounded-full bg-slate-300/75" />
        </div>
      </>
    );
  }

  if (personality === "video") {
    return (
      <div
        aria-hidden="true"
        className="absolute top-[11%] right-[12%] flex h-[52%] w-[56%] rotate-[2.5deg] items-center justify-center rounded-[7px] bg-gradient-to-br from-zinc-900 to-slate-800 shadow-[0_3px_10px_rgba(15,23,42,0.26)] ring-1 ring-white/18 transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-2 group-hover/item:rotate-[5deg] motion-reduce:transition-none"
      >
        <span className="mb-2 flex size-4.5 items-center justify-center rounded-full bg-white/18 text-white">
          <Play className="size-2 fill-current pl-0.5" />
        </span>
      </div>
    );
  }

  if (personality === "archive") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[9%] left-[15%] h-[50%] w-[46%] -rotate-[3deg] rounded-[6px] bg-white/95 p-2 shadow-[0_2px_6px_rgba(60,35,10,0.14)] ring-1 ring-black/[0.06] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1.5 group-hover/item:-rotate-[6deg] motion-reduce:transition-none"
        >
          <span className="absolute -top-1.5 left-3.5 h-1.5 w-5 rounded-t-sm bg-violet-400" />
          <span className="mt-0.5 block h-[2px] w-4/5 rounded-full bg-stone-300/85" />
          <span className="mt-1 block h-[2px] w-3/5 rounded-full bg-stone-300/70" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[12%] right-[11%] h-[50%] w-[46%] rotate-[2deg] rounded-[6px] bg-white/98 p-2 shadow-[0_2px_6px_rgba(60,35,10,0.16)] ring-1 ring-black/[0.06] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-2 group-hover/item:rotate-[5deg] motion-reduce:transition-none"
        >
          <span className="absolute -top-1.5 right-3.5 h-1.5 w-5 rounded-t-sm bg-sky-400" />
          <span className="mt-0.5 block h-[2px] w-3/4 rounded-full bg-stone-300/85" />
          <span className="mt-1 block h-[2px] w-1/2 rounded-full bg-stone-300/70" />
        </div>
      </>
    );
  }

  return (
    <>
      <div
        aria-hidden="true"
        className="absolute top-[10%] left-[13%] flex h-[54%] w-[44%] -rotate-[5deg] flex-col gap-1.5 rounded-[6px] bg-white/95 p-2 shadow-[0_2px_6px_rgba(15,35,70,0.12)] ring-1 ring-black/[0.05] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-2 group-hover/item:-rotate-[8deg] motion-reduce:transition-none dark:bg-slate-100/92"
      >
        <span className="h-[2px] w-4/5 rounded-full bg-slate-300/85 dark:bg-slate-500/40" />
        <span className="h-[2px] w-3/5 rounded-full bg-slate-300/70 dark:bg-slate-500/35" />
      </div>
      <div
        aria-hidden="true"
        className="absolute top-[13%] right-[10%] flex h-[52%] w-[44%] rotate-[2deg] flex-col gap-1.5 rounded-[6px] bg-white/98 p-2 shadow-[0_2px_6px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.05] transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1.5 group-hover/item:rotate-[5deg] motion-reduce:transition-none dark:bg-slate-100/94"
      >
        <span className="h-[2px] w-3/4 rounded-full bg-slate-300/85 dark:bg-slate-500/40" />
        <span className="h-[2px] w-1/2 rounded-full bg-slate-300/70 dark:bg-slate-500/35" />
      </div>
    </>
  );
}

function TactileFolderArt({ name }: { name: string }) {
  const personality = folderPersonality(name);
  const palette = FOLDER_PALETTES[personality];

  return (
    <div className="relative h-full w-full">
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-[12%] -bottom-1 h-4 rounded-full blur-md",
          palette.glow,
        )}
      />
      <div
        aria-hidden="true"
        style={{ clipPath: "url(#linkr2-folder-back)" }}
        className={cn(
          "absolute inset-0 bg-gradient-to-b shadow-[inset_0_1px_0_rgba(255,255,255,0.6)]",
          palette.back,
        )}
      />
      <FolderPeekingInserts personality={personality} />
      <div
        style={{ clipPath: "url(#linkr2-folder-front)" }}
        className={cn(
          "origin-bottom absolute inset-x-0 bottom-0 top-[20%] flex flex-col justify-end bg-gradient-to-b px-3 pb-2.5 transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:[transform:perspective(680px)_rotateX(-8deg)] motion-reduce:group-hover/item:transform-none",
          palette.front,
        )}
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
            stroke={palette.rim}
            strokeWidth="1.6"
          />
        </svg>
        <div className="space-y-[3px]" aria-hidden="true">
          <div className="h-px bg-black/10 shadow-[0_1px_0_rgba(255,255,255,0.24)]" />
          <div className="h-px bg-black/10 shadow-[0_1px_0_rgba(255,255,255,0.24)]" />
        </div>
      </div>
    </div>
  );
}

/** Tactile frosted-glass photo/video/document art echoing the folder's exact material language. */
function TactileFileArt({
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
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[12%] -bottom-1 h-4 rounded-full bg-sky-500/14 blur-md dark:bg-sky-400/10"
        />
        <div className="relative h-full w-full rounded-[13px] bg-gradient-to-b from-white/95 via-white/80 to-slate-200/75 p-[4px] shadow-[0_6px_18px_-6px_rgba(15,23,42,0.22),inset_0_1px_0_rgba(255,255,255,0.9)] ring-1 ring-black/[0.08] dark:from-white/18 dark:via-white/10 dark:to-white/6 dark:shadow-[0_8px_20px_-8px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.22)] dark:ring-white/14">
          <div
            className={cn(
              "relative h-full w-full overflow-hidden rounded-[9px]",
              mayHaveAlphaChannel(file.name)
                ? "bg-[radial-gradient(#94a3b82b_1px,transparent_0)] [background-size:9px_9px] bg-muted/50"
                : "bg-muted/50",
            )}
          >
            {showImage ? (
              <>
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
              </>
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <span className="rounded-md bg-background/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
                  {badge}
                </span>
              </div>
            )}
            <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[9px] font-medium tracking-wider text-white/95 opacity-0 transition-opacity duration-150 group-hover/item:opacity-100">
              {badge}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[12%] -bottom-1 h-4 rounded-full bg-indigo-500/20 blur-md dark:bg-indigo-400/12"
        />
        <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[13px] bg-gradient-to-b from-slate-800 via-slate-900 to-zinc-950 shadow-[0_8px_20px_-8px_rgba(15,23,42,0.45),inset_0_1px_0_rgba(255,255,255,0.22)] ring-1 ring-white/14">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_32%,rgba(129,140,248,0.22),transparent_65%)]"
          />
          <span className="relative z-10 flex size-10 items-center justify-center rounded-full bg-white/16 text-white shadow-md ring-1 ring-white/25 transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:scale-110 motion-reduce:transition-none">
            <Play className="size-4 fill-current pl-0.5" />
          </span>
          <span className="pointer-events-none absolute bottom-1.5 left-2 rounded bg-white/14 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wider text-white/90">
            {badge}
          </span>
        </div>
      </div>
    );
  }

  if (kind === "audio") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[16%] -bottom-1 h-4 rounded-full bg-violet-500/22 blur-md dark:bg-violet-400/14"
        />
        <div className="relative flex h-[88%] w-[82%] items-center">
          {/* Peeking vinyl disc echoing the music folder */}
          <span className="absolute right-0 flex aspect-square h-[82%] items-center justify-center rounded-full bg-gradient-to-tr from-zinc-950 via-zinc-800 to-zinc-700 shadow-md ring-1 ring-white/15 transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/item:translate-x-1 group-hover/item:rotate-[16deg] motion-reduce:transition-none">
            <span className="size-4 rounded-full bg-violet-400 ring-2 ring-white/80" />
          </span>
          {/* Frosted violet album sleeve */}
          <div className="relative z-10 flex aspect-square h-[92%] flex-col justify-between overflow-hidden rounded-[12px] bg-gradient-to-b from-[#c7b3f9] via-[#9e7fee] to-[#7c5cd6] p-2.5 shadow-[0_6px_16px_-6px_rgba(109,40,217,0.4),inset_0_1px_0_rgba(255,255,255,0.65)] ring-1 ring-black/10 dark:from-[#6d54b0] dark:via-[#4e3a87] dark:to-[#372763] dark:ring-white/15">
            <div className="flex items-end gap-[3px] opacity-85" aria-hidden="true">
              <span className="h-2 w-[3px] rounded-full bg-white/85" />
              <span className="h-3.5 w-[3px] rounded-full bg-white/95" />
              <span className="h-2.5 w-[3px] rounded-full bg-white/80" />
              <span className="h-4 w-[3px] rounded-full bg-white/95" />
            </div>
            <span className="font-mono text-[10px] font-bold tracking-wider text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.2)]">
              {badge}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (kind === "archive" || kind === "zip") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[18%] -bottom-1 h-4 rounded-full bg-amber-500/22 blur-md dark:bg-amber-400/14"
        />
        <div className="relative flex h-[92%] w-[74%] flex-col items-center justify-end overflow-hidden rounded-[12px] bg-gradient-to-b from-[#f6d696] via-[#eab35a] to-[#d99330] pb-2.5 shadow-[0_6px_16px_-6px_rgba(180,83,9,0.34),inset_0_1px_0_rgba(255,250,235,0.72)] ring-1 ring-amber-900/15 dark:from-[#8f6c32] dark:via-[#6e4f20] dark:to-[#503814] dark:ring-amber-300/20">
          <div className="absolute top-0 bottom-8 left-1/2 w-[5px] -translate-x-1/2 border-x border-dashed border-amber-950/35 dark:border-amber-200/35" />
          <div className="absolute top-[26%] left-1/2 h-[11px] w-[12px] -translate-x-1/2 rounded-[3px] bg-white/85 shadow-xs ring-1 ring-amber-900/20" />
          <span className="relative z-10 rounded-md bg-amber-950/18 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.18)]">
            {badge}
          </span>
        </div>
      </div>
    );
  }

  if (kind === "code" || kind === "json" || kind === "html") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[18%] -bottom-1 h-4 rounded-full bg-sky-500/18 blur-md dark:bg-sky-300/14"
        />
        <div className="relative flex h-[92%] w-[72%] flex-col justify-between overflow-hidden rounded-[12px] bg-gradient-to-b from-white to-slate-100/95 p-2.5 shadow-[0_8px_18px_-6px_rgba(15,23,42,0.2),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-black/[0.08] dark:from-[#f8fafc] dark:to-[#e6edf6] dark:shadow-[0_10px_22px_-8px_rgba(0,0,0,0.5)] dark:ring-white/30">
          <span
            aria-hidden="true"
            className="absolute top-0 right-0 size-4 rounded-bl-[6px] border-b border-l border-slate-300/70 bg-slate-200/80"
          />
          <div className="mt-1 flex flex-col gap-1.5 pr-3" aria-hidden="true">
            <span className="h-[3px] w-4/5 rounded-full bg-sky-500" />
            <span className="ml-2 h-[3px] w-3/5 rounded-full bg-amber-500/90" />
            <span className="ml-2 h-[3px] w-2/3 rounded-full bg-emerald-500/90" />
            <span className="h-[3px] w-1/2 rounded-full bg-slate-300" />
          </div>
          <span className="self-start rounded-md bg-slate-900/8 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider text-slate-700">
            {badge}
          </span>
        </div>
      </div>
    );
  }

  if (kind === "pdf") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[18%] -bottom-1 h-4 rounded-full bg-rose-500/20 blur-md dark:bg-rose-400/14"
        />
        <div className="relative flex h-[92%] w-[72%] flex-col overflow-hidden rounded-[12px] bg-gradient-to-b from-white to-rose-50/85 shadow-[0_8px_18px_-6px_rgba(225,29,72,0.22),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-black/[0.08] dark:from-[#fffafa] dark:to-[#f6e8ec] dark:shadow-[0_10px_22px_-8px_rgba(0,0,0,0.5)] dark:ring-white/30">
          <div className="flex h-[26px] items-center justify-between bg-gradient-to-r from-rose-500 to-rose-400 px-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
            <span className="font-mono text-[10px] font-bold tracking-wider text-white">
              PDF
            </span>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-1.5 px-2.5" aria-hidden="true">
            <span className="h-[3px] w-full rounded-full bg-slate-300/90" />
            <span className="h-[3px] w-4/5 rounded-full bg-slate-300/75" />
            <span className="h-[3px] w-3/5 rounded-full bg-slate-200" />
          </div>
        </div>
      </div>
    );
  }

  if (kind === "csv" || kind === "xlsx") {
    return (
      <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-[18%] -bottom-1 h-4 rounded-full bg-emerald-500/20 blur-md dark:bg-emerald-400/14"
        />
        <div className="relative flex h-[92%] w-[72%] flex-col overflow-hidden rounded-[12px] bg-gradient-to-b from-white to-emerald-50/80 shadow-[0_8px_18px_-6px_rgba(16,185,129,0.22),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-black/[0.08] dark:from-[#f8fcfa] dark:to-[#e5f2ec] dark:shadow-[0_10px_22px_-8px_rgba(0,0,0,0.5)] dark:ring-white/30">
          <div className="flex h-[24px] items-center bg-gradient-to-r from-emerald-600 to-emerald-500 px-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]">
            <span className="font-mono text-[9.5px] font-bold tracking-wider text-white">
              {badge}
            </span>
          </div>
          <div className="grid flex-1 grid-cols-2 gap-1 p-2.5" aria-hidden="true">
            <span className="rounded-[2px] bg-emerald-500/25" />
            <span className="rounded-[2px] bg-slate-200/95" />
            <span className="rounded-[2px] bg-slate-200/95" />
            <span className="rounded-[2px] bg-emerald-500/25" />
            <span className="rounded-[2px] bg-slate-200/85" />
            <span className="rounded-[2px] bg-slate-200/85" />
          </div>
        </div>
      </div>
    );
  }

  const isEditorial = kind === "markdown" || kind === "text" || kind === "docx";
  return (
    <div className="relative flex h-full w-full items-center justify-center transition-transform duration-250 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-1 motion-reduce:transition-none">
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-[18%] -bottom-1 h-4 rounded-full blur-md",
          isEditorial
            ? "bg-sky-500/18 dark:bg-sky-300/14"
            : "bg-slate-400/18 dark:bg-slate-300/12",
        )}
      />
      <div className="relative flex h-[92%] w-[72%] flex-col justify-between overflow-hidden rounded-[12px] bg-gradient-to-b from-white to-slate-100/95 p-2.5 shadow-[0_8px_18px_-6px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-black/[0.08] dark:from-[#f8fafc] dark:to-[#e7edf5] dark:shadow-[0_10px_22px_-8px_rgba(0,0,0,0.5)] dark:ring-white/30">
        <span
          aria-hidden="true"
          className="absolute top-0 right-0 size-4 rounded-bl-[6px] border-b border-l border-slate-300/70 bg-slate-200/80"
        />
        <div className="mt-1 flex flex-col gap-1.5 pr-3" aria-hidden="true">
          <span
            className={cn(
              "h-[3.5px] w-4/5 rounded-full",
              isEditorial ? "bg-sky-500/90" : "bg-slate-400/85",
            )}
          />
          <span className="h-[2.5px] w-full rounded-full bg-slate-300/90" />
          <span className="h-[2.5px] w-3/4 rounded-full bg-slate-300/75" />
          <span className="h-[2.5px] w-2/3 rounded-full bg-slate-200" />
        </div>
        <span className="self-start rounded-md bg-slate-900/8 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider text-slate-700">
          {badge}
        </span>
      </div>
    </div>
  );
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
            "group/item relative flex cursor-pointer flex-col items-center rounded-2xl px-2.5 pt-3 pb-2.5 text-center outline-none select-none transition-colors duration-150 hover:bg-muted/45 active:scale-[0.985]",
            isFocused && "bg-[var(--brand)]/[0.09] ring-1 ring-[var(--brand)]/55",
          )}
        >
          {/* Hover menu */}
          <div
            onClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2 right-2 z-20 transition-opacity duration-150",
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
                  className="rounded-full bg-background/85 text-muted-foreground shadow-xs ring-1 ring-border/60 hover:text-foreground"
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

          <div className="relative mx-auto flex aspect-[1.22/1] w-full max-w-[156px] items-center justify-center">
            <TactileFolderArt name={folder.name} />
          </div>

          <div className="mt-2.5 w-full min-w-0 px-0.5">
            <p className="truncate text-[12.5px] font-medium leading-snug text-foreground/95">
              {folder.name}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground/75">
              {t("文件夹")}
            </p>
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
  itemRef,
  onFocusRow,
  onToggle,
  actions,
}: {
  bucket: string;
  publicBaseUrl?: string;
  file: FileEntry;
  isSelected: boolean;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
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
            actions.onPreview(file);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              actions.onPreview(file);
            }
          }}
          className={cn(
            "group/item relative flex cursor-pointer flex-col items-center rounded-2xl px-2.5 pt-3 pb-2.5 text-center outline-none select-none transition-colors duration-150 hover:bg-muted/45 active:scale-[0.985]",
            (isSelected || isFocused) &&
              "bg-[var(--brand)]/[0.09] ring-1 ring-[var(--brand)]/55",
          )}
        >
          {/* Top-left selection checkbox */}
          <div
            onClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2 left-2 z-20 flex size-6 items-center justify-center rounded-md bg-background/88 shadow-xs ring-1 ring-border/60 transition-opacity duration-150",
              isSelected || isFocused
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

          {/* Top-right floating menu */}
          <div
            onClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-2 right-2 z-20 flex items-center gap-0.5 rounded-full bg-background/88 p-0.5 shadow-xs ring-1 ring-border/60 transition-opacity duration-150",
              isFocused
                ? "opacity-100"
                : "opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 has-[[data-state=open]]:opacity-100",
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full text-muted-foreground hover:text-foreground"
              aria-label={t("分享链接")}
              title={t("分享链接")}
              onClick={() => actions.onCopyLink(file)}
            >
              <Link2 />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={t("操作 {name}", { name: file.name })}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <FileDropdownMenuItems file={file} actions={actions} />
            </DropdownMenu>
          </div>

          <div className="relative mx-auto flex aspect-[1.22/1] w-full max-w-[156px] items-center justify-center">
            <TactileFileArt
              file={file}
              thumbUrl={thumbUrl}
              imgLoaded={imgLoaded}
              imgError={imgError}
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgError(true)}
            />
          </div>

          <div className="mt-2.5 w-full min-w-0 px-0.5">
            <p className="truncate text-[12.5px] font-medium leading-snug text-foreground/95">
              {file.name}
            </p>
            <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/75">
              {formatBytes(file.size)}
            </p>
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
      className="relative flex flex-col items-center rounded-2xl px-2.5 pt-3 pb-2.5 text-center"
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
          "relative mx-auto flex aspect-[1.22/1] w-full max-w-[156px] flex-col items-center justify-center gap-1.5 rounded-[13px] bg-muted/45 ring-1 ring-border/70",
          upload.status === "error" && "bg-destructive/5 ring-destructive/40",
          upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
        )}
      >
        <UploadProgressGlyph progress={upload.progress} status={upload.status} />
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
          {statusText}
        </span>
      </div>

      <div className="mt-2.5 w-full min-w-0 px-0.5">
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
        if (nextItem) {
          setFocusedKey(nextItem.id);
          itemRefs.current.get(nextItem.id)?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const dir = event.key === "ArrowDown" ? "down" : "up";
        if (!focusedKey) {
          const first = navigableItems[0];
          if (first) {
            setFocusedKey(first.id);
            itemRefs.current.get(first.id)?.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        const neighborId = findVerticalNeighbor(focusedKey, dir);
        if (neighborId) {
          setFocusedKey(neighborId);
          itemRefs.current.get(neighborId)?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if (event.key === "Escape") {
        if (focusedKey) {
          setFocusedKey(null);
          return;
        }
        if (selected.size > 0) {
          onToggleAll(false, visibleFiles.map((file) => file.key));
        }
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
    <div className="space-y-3">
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
      <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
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

      {/* Single unified macOS Finder–style tactile icon grid */}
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
              onFocusRow={() => setFocusedKey(rowId)}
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
              itemRef={(el) => {
                const rowId = `file:${row.file.key}`;
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onFocusRow={() => setFocusedKey(`file:${row.file.key}`)}
              onToggle={onToggle}
              actions={fileActions}
            />
          ),
        )}
      </div>
    </div>
  );
}
