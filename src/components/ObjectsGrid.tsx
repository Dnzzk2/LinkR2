import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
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
import { extensionOf, fileKind, formatBytes, formatDate } from "@/lib/format";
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
  return ext ? ext.toUpperCase().slice(0, 6) : "FILE";
}

function isVisualMediaName(name: string): boolean {
  const kind = fileKind(name);
  return kind === "image" || kind === "video";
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
  {
    back: string;
    front: string;
    glow: string;
    rim: string;
  }
> = {
  sky: {
    back: "from-[#b4d7fb] to-[#87baf3] dark:from-[#365b8c] dark:to-[#22395c]",
    front:
      "from-[#a3cefa]/74 via-[#82b6f6]/86 to-[#629be8]/94 dark:from-[#426ea6]/74 dark:via-[#2c4d7a]/86 dark:to-[#1d3559]/94",
    glow: "bg-sky-500/24 dark:bg-sky-400/12",
    rim: "rgba(255,255,255,0.72)",
  },
  media: {
    back: "from-[#a8dcfa] to-[#74bde9] dark:from-[#2d6285] dark:to-[#1e425d]",
    front:
      "from-[#98d5fa]/74 via-[#70bce9]/86 to-[#4ca1db]/94 dark:from-[#38759e]/74 dark:via-[#255578]/86 dark:to-[#183b56]/94",
    glow: "bg-cyan-500/22 dark:bg-cyan-400/12",
    rim: "rgba(255,255,255,0.72)",
  },
  video: {
    back: "from-[#b8c6f7] to-[#8a9ee6] dark:from-[#3b477d] dark:to-[#252e57]",
    front:
      "from-[#abbbf6]/74 via-[#8398e6]/86 to-[#627ad6]/94 dark:from-[#475694]/74 dark:via-[#313d6e]/86 dark:to-[#222b52]/94",
    glow: "bg-indigo-500/22 dark:bg-indigo-400/12",
    rim: "rgba(255,255,255,0.68)",
  },
  audio: {
    back: "from-[#d0befa] to-[#a98df0] dark:from-[#533f87] dark:to-[#382961]",
    front:
      "from-[#c7b3f9]/74 via-[#a68aef]/86 to-[#8a6ce0]/94 dark:from-[#654ea3]/74 dark:via-[#48367a]/86 dark:to-[#332559]/94",
    glow: "bg-violet-500/22 dark:bg-violet-400/12",
    rim: "rgba(255,255,255,0.68)",
  },
  archive: {
    back: "from-[#f6d99c] to-[#ebb660] dark:from-[#7d5e2b] dark:to-[#59411b]",
    front:
      "from-[#f5d28e]/76 via-[#eab256]/88 to-[#dc9734]/95 dark:from-[#8f6d32]/76 dark:via-[#6e5021]/88 dark:to-[#523914]/95",
    glow: "bg-amber-500/24 dark:bg-amber-400/12",
    rim: "rgba(255,250,235,0.74)",
  },
};

function FolderPeekingInserts({ personality }: { personality: FolderPersonality }) {
  if (personality === "media") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[11%] left-[14%] h-[54%] w-[40%] -rotate-[6deg] rounded-[7px] bg-white p-1.5 shadow-[0_3px_8px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.06] transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2.5 group-hover/folder:-rotate-[9deg] motion-reduce:transition-none dark:bg-slate-100"
        >
          <div className="h-[72%] w-full overflow-hidden rounded-[4px] bg-gradient-to-br from-sky-300 via-cyan-200 to-amber-200">
            <div className="mt-4 ml-1 h-4 w-7 rounded-t-full bg-sky-700/25" />
          </div>
          <div className="mt-1.5 h-[2px] w-2/3 rounded-full bg-slate-300/80" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[13%] right-[11%] h-[54%] w-[41%] rotate-[4deg] rounded-[7px] bg-white p-1.5 shadow-[0_3px_10px_rgba(15,35,70,0.16)] ring-1 ring-black/[0.06] transition-transform delay-[25ms] duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2 group-hover/folder:rotate-[7deg] motion-reduce:transition-none dark:bg-slate-100"
        >
          <div className="relative h-[72%] w-full overflow-hidden rounded-[4px] bg-gradient-to-tr from-indigo-300 via-sky-200 to-rose-200">
            <span className="absolute top-1.5 right-2 size-2 rounded-full bg-amber-200/90" />
          </div>
          <div className="mt-1.5 h-[2px] w-1/2 rounded-full bg-slate-300/80" />
        </div>
      </>
    );
  }

  if (personality === "audio") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[9%] right-[14%] flex size-[46%] items-center justify-center rounded-full bg-gradient-to-tr from-zinc-900 via-zinc-800 to-zinc-700 shadow-[0_4px_12px_rgba(15,23,42,0.28)] ring-1 ring-white/15 transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2.5 group-hover/folder:rotate-[14deg] motion-reduce:transition-none"
        >
          <span className="size-4 rounded-full bg-violet-400/90 ring-2 ring-white/80" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[14%] left-[12%] flex h-[50%] w-[44%] -rotate-[4deg] flex-col gap-1.5 rounded-[7px] bg-white/95 p-2 shadow-[0_2px_8px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.05] transition-transform delay-[20ms] duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-1.5 group-hover/folder:-rotate-[7deg] motion-reduce:transition-none"
        >
          <span className="h-[2.5px] w-3/4 rounded-full bg-violet-300/80" />
          <span className="h-[2px] w-1/2 rounded-full bg-slate-300/75" />
        </div>
      </>
    );
  }

  if (personality === "video") {
    return (
      <div
        aria-hidden="true"
        className="absolute top-[12%] right-[12%] flex h-[52%] w-[56%] rotate-[2.5deg] items-center justify-center rounded-[8px] bg-gradient-to-br from-zinc-900 to-slate-800 shadow-[0_4px_12px_rgba(15,23,42,0.26)] ring-1 ring-white/18 transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2.5 group-hover/folder:rotate-[5deg] motion-reduce:transition-none"
      >
        <span className="mb-3 flex size-5 items-center justify-center rounded-full bg-white/18 text-white">
          <Play className="size-2.5 fill-current pl-0.5" />
        </span>
      </div>
    );
  }

  if (personality === "archive") {
    return (
      <>
        <div
          aria-hidden="true"
          className="absolute top-[9%] left-[16%] h-[50%] w-[46%] -rotate-[3deg] rounded-[7px] bg-white/95 p-2 shadow-[0_2px_8px_rgba(60,35,10,0.14)] ring-1 ring-black/[0.06] transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2 group-hover/folder:-rotate-[6deg] motion-reduce:transition-none"
        >
          <span className="absolute -top-1.5 left-4 h-2 w-6 rounded-t-sm bg-violet-400" />
          <span className="mt-1 block h-[2.5px] w-4/5 rounded-full bg-stone-300/85" />
          <span className="mt-1.5 block h-[2.5px] w-3/5 rounded-full bg-stone-300/70" />
        </div>
        <div
          aria-hidden="true"
          className="absolute top-[12%] right-[11%] h-[50%] w-[46%] rotate-[2deg] rounded-[7px] bg-white/98 p-2 shadow-[0_2px_8px_rgba(60,35,10,0.16)] ring-1 ring-black/[0.06] transition-transform delay-[25ms] duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2.5 group-hover/folder:rotate-[5deg] motion-reduce:transition-none"
        >
          <span className="absolute -top-1.5 right-4 h-2 w-6 rounded-t-sm bg-sky-400" />
          <span className="mt-1 block h-[2.5px] w-3/4 rounded-full bg-stone-300/85" />
          <span className="mt-1.5 block h-[2.5px] w-1/2 rounded-full bg-stone-300/70" />
        </div>
      </>
    );
  }

  return (
    <>
      <div
        aria-hidden="true"
        className="absolute top-[10%] left-[13%] flex h-[54%] w-[44%] -rotate-[5deg] flex-col gap-1.5 rounded-[7px] bg-white/95 p-2.5 shadow-[0_2px_8px_rgba(15,35,70,0.12)] ring-1 ring-black/[0.05] transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2.5 group-hover/folder:-rotate-[8deg] motion-reduce:transition-none dark:bg-slate-100/92"
      >
        <span className="h-[2.5px] w-4/5 rounded-full bg-slate-300/85 dark:bg-slate-500/40" />
        <span className="h-[2.5px] w-3/5 rounded-full bg-slate-300/70 dark:bg-slate-500/35" />
        <span className="h-[2.5px] w-2/3 rounded-full bg-slate-300/60 dark:bg-slate-500/30" />
      </div>
      <div
        aria-hidden="true"
        className="absolute top-[13%] right-[10%] flex h-[52%] w-[44%] rotate-[2deg] flex-col gap-1.5 rounded-[7px] bg-white/98 p-2.5 shadow-[0_2px_8px_rgba(15,35,70,0.14)] ring-1 ring-black/[0.05] transition-transform delay-[25ms] duration-300 ease-[var(--ease-out-strong)] group-hover/folder:-translate-y-2 group-hover/folder:rotate-[5deg] motion-reduce:transition-none dark:bg-slate-100/94"
      >
        <span className="h-[2.5px] w-3/4 rounded-full bg-slate-300/85 dark:bg-slate-500/40" />
        <span className="h-[2.5px] w-1/2 rounded-full bg-slate-300/70 dark:bg-slate-500/35" />
        <span className="h-[2.5px] w-4/5 rounded-full bg-slate-300/60 dark:bg-slate-500/30" />
      </div>
    </>
  );
}

function TactileFolderCard({
  folder,
  index,
  isFocused,
  itemRef,
  onFocusRow,
  onOpenFolder,
  onDeleteFolder,
}: {
  folder: FolderEntry;
  index: number;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
  onOpenFolder: (prefix: string) => void;
  onDeleteFolder: (folder: FolderEntry) => void;
}) {
  const { t } = useI18n();
  const personality = folderPersonality(folder.name);
  const palette = FOLDER_PALETTES[personality];

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={itemRef}
          role="button"
          tabIndex={0}
          style={{ "--stagger-i": index } as CSSProperties}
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
            "grid-card-enter group/folder relative flex cursor-pointer flex-col text-left outline-none select-none transition-transform duration-200 ease-[var(--ease-out-strong)] active:scale-[0.985]",
            isFocused &&
              "rounded-[20px] ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background",
          )}
        >
          <div className="relative aspect-[1.24/1] w-full">
            {/* Soft color-matched floor shadow */}
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-x-[10%] -bottom-1.5 h-5 rounded-full blur-md transition-opacity duration-300 group-hover/folder:opacity-95",
                palette.glow,
              )}
            />

            {/* Back folder silhouette clipped to organic tab curve */}
            <div
              aria-hidden="true"
              style={{ clipPath: "url(#linkr2-folder-back)" }}
              className={cn(
                "absolute inset-0 bg-gradient-to-b shadow-[inset_0_1px_0_rgba(255,255,255,0.6)]",
                palette.back,
              )}
            />

            {/* Peeking semantic contents nestled between back plate & front glass */}
            <FolderPeekingInserts personality={personality} />

            {/* Front frosted acrylic S-curve pocket */}
            <div
              style={{ clipPath: "url(#linkr2-folder-front)" }}
              className={cn(
                "origin-bottom absolute inset-x-0 bottom-0 top-[20%] flex flex-col justify-between bg-gradient-to-b px-3.5 pt-3 pb-3 backdrop-blur-[10px] transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/folder:[transform:perspective(680px)_rotateX(-8deg)] motion-reduce:group-hover/folder:transform-none",
                palette.front,
              )}
            >
              {/* Specular S-curve top rim highlight */}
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

              <div className="relative z-10 flex items-start justify-end">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("操作 {name}", { name: folder.name })}
                      onClick={(event) => event.stopPropagation()}
                      className={cn(
                        "rounded-full text-white/90 transition-opacity duration-150 hover:bg-white/22 hover:text-white",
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

              <div className="relative z-10 min-w-0">
                <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-white drop-shadow-[0_1px_1.5px_rgba(15,23,42,0.26)]">
                  {folder.name}
                </p>
                <p className="mt-0.5 text-[10.5px] font-medium text-white/80 drop-shadow-[0_1px_1px_rgba(15,23,42,0.16)]">
                  {t("文件夹")}
                </p>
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

function MediaGridCard({
  bucket,
  publicBaseUrl,
  file,
  index,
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
  index: number;
  isSelected: boolean;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
  onToggle: (key: string, selected: boolean) => void;
  actions: FileActionCallbacks;
}) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const kind = fileKind(file.name);
  const isVideo = kind === "video";
  const thumbUrl = useThumbnailUrl(bucket, file, publicBaseUrl, cardRef);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
  }, [thumbUrl]);

  const showImage = !isVideo && Boolean(thumbUrl && !imgError);
  const badge = extensionBadge(file.name);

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
          style={{ "--stagger-i": index } as CSSProperties}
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
            "grid-card-enter group/media flex cursor-pointer flex-col text-left outline-none select-none active:scale-[0.985] transition-transform duration-200 ease-[var(--ease-out-strong)]",
          )}
        >
          {/* Borderless 4:3 gallery / cinema stage */}
          <div
            className={cn(
              "relative aspect-[4/3] w-full overflow-hidden rounded-xl transition-[box-shadow,transform] duration-250 ease-[var(--ease-out-strong)]",
              isVideo
                ? "bg-gradient-to-br from-zinc-900 via-slate-900 to-zinc-800 ring-1 ring-black/15 shadow-[0_4px_14px_-4px_rgba(15,23,42,0.28)] dark:ring-white/12"
                : cn(
                    "ring-1 ring-black/[0.08] shadow-[0_2px_10px_-2px_rgba(15,23,42,0.08)] group-hover/media:shadow-[0_12px_28px_-8px_rgba(15,23,42,0.18)] dark:ring-white/[0.09] dark:shadow-[0_4px_14px_-4px_rgba(0,0,0,0.45)]",
                    mayHaveAlphaChannel(file.name)
                      ? "bg-[radial-gradient(#94a3b826_1px,transparent_0)] [background-size:10px_10px] bg-muted/40"
                      : "bg-muted/45",
                  ),
              (isSelected || isFocused) &&
                "ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background",
            )}
          >
            {isVideo ? (
              <div className="flex h-full w-full items-center justify-center">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(255,255,255,0.10),transparent_65%)]"
                />
                <span className="relative z-10 flex size-11 items-center justify-center rounded-full bg-white/15 text-white shadow-lg ring-1 ring-white/25 backdrop-blur-md transition-transform duration-300 ease-[var(--ease-out-strong)] group-hover/media:scale-110 motion-reduce:transition-none">
                  <Play className="size-4.5 fill-current pl-0.5" />
                </span>
              </div>
            ) : showImage ? (
              <>
                {!imgLoaded ? (
                  <div className="absolute inset-0 animate-pulse bg-muted/65" />
                ) : null}
                <img
                  src={thumbUrl!}
                  alt={file.name}
                  loading="lazy"
                  decoding="async"
                  onLoad={() => setImgLoaded(true)}
                  onError={() => setImgError(true)}
                  className={cn(
                    "h-full w-full object-cover transition-[opacity,transform] duration-300 ease-[var(--ease-out-strong)] group-hover/media:scale-[1.03] motion-reduce:transition-none",
                    imgLoaded ? "opacity-100" : "opacity-0",
                  )}
                />
              </>
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-muted/50">
                <span className="rounded-md bg-background/80 px-2 py-1 font-mono text-[11px] font-medium text-muted-foreground ring-1 ring-border/60">
                  {badge}
                </span>
              </div>
            )}

            {/* Hover scrim for sharp controls over bright imagery */}
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-0 bg-gradient-to-b from-black/32 via-transparent to-black/38 transition-opacity duration-200",
                isSelected || isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/media:opacity-100 group-focus-within/media:opacity-100",
              )}
            />

            {/* Top-left selection checkbox */}
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "absolute top-2.5 left-2.5 z-10 flex size-6 items-center justify-center rounded-md bg-background/88 shadow-xs ring-1 ring-black/10 backdrop-blur-md transition-opacity duration-150",
                isSelected || isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/media:opacity-100 group-focus-within/media:opacity-100",
              )}
            >
              <Checkbox
                checked={isSelected}
                onCheckedChange={(value) => onToggle(file.key, value === true)}
                aria-label={t("选择 {name}", { name: file.name })}
              />
            </div>

            {/* Top-right floating action pill */}
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "absolute top-2.5 right-2.5 z-10 flex items-center gap-0.5 rounded-lg bg-background/88 p-0.5 shadow-xs ring-1 ring-black/10 backdrop-blur-md transition-opacity duration-150",
                isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/media:opacity-100 group-focus-within/media:opacity-100 has-[[data-state=open]]:opacity-100",
              )}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground hover:text-foreground"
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
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={t("操作 {name}", { name: file.name })}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <FileDropdownMenuItems file={file} actions={actions} />
              </DropdownMenu>
            </div>

            {/* Bottom-left frosted extension badge */}
            <span
              className={cn(
                "pointer-events-none absolute bottom-2 left-2.5 z-10 rounded-md bg-black/55 px-1.5 py-0.5 font-mono text-[10px] font-medium tracking-wider text-white/95 backdrop-blur-sm transition-opacity duration-150",
                isVideo || isSelected || isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/media:opacity-100",
              )}
            >
              {badge}
            </span>
          </div>

          {/* Quiet borderless gallery caption */}
          <div className="min-w-0 px-0.5 pt-2">
            <p className="truncate text-[12.5px] font-medium leading-snug text-foreground/95">
              {file.name}
            </p>
            <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/85">
              {formatBytes(file.size)} · {formatDate(file.lastModified)}
            </p>
          </div>
        </div>
      </ContextMenuTrigger>
      <FileContextMenuItems file={file} actions={actions} />
    </ContextMenu>
  );
}

/** Custom 38x44px tactile miniature physical artifact for document/code/archive/audio files. */
function FileTypeArt({ name }: { name: string }) {
  const kind = fileKind(name);
  const badge = extensionBadge(name).slice(0, 4);

  if (kind === "pdf") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-[44px] w-[38px] shrink-0 flex-col overflow-hidden rounded-[6px] bg-white shadow-[0_2px_6px_rgba(15,23,42,0.10)] ring-1 ring-black/[0.08] dark:bg-zinc-900 dark:ring-white/12"
      >
        <div className="flex h-[15px] items-center bg-rose-500 px-1.5">
          <span className="font-mono text-[8.5px] font-bold tracking-wider text-white">
            PDF
          </span>
        </div>
        <div className="flex flex-1 flex-col justify-center gap-[3px] px-1.5">
          <span className="h-[2px] w-full rounded-full bg-zinc-200 dark:bg-zinc-700" />
          <span className="h-[2px] w-4/5 rounded-full bg-zinc-200 dark:bg-zinc-700" />
          <span className="h-[2px] w-3/5 rounded-full bg-zinc-200 dark:bg-zinc-700" />
        </div>
      </div>
    );
  }

  if (kind === "code" || kind === "json" || kind === "html") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-[44px] w-[38px] shrink-0 flex-col justify-between overflow-hidden rounded-[6px] bg-zinc-900 p-1.5 shadow-[0_2px_6px_rgba(15,23,42,0.16)] ring-1 ring-black/20 dark:bg-zinc-950 dark:ring-white/12"
      >
        <div className="flex flex-col gap-[3px]">
          <span className="h-[2px] w-4/5 rounded-full bg-sky-400/90" />
          <span className="ml-1.5 h-[2px] w-3/5 rounded-full bg-amber-300/85" />
          <span className="h-[2px] w-2/3 rounded-full bg-emerald-400/85" />
        </div>
        <span className="font-mono text-[8px] font-semibold tracking-wider text-zinc-300">
          {badge}
        </span>
      </div>
    );
  }

  if (kind === "csv" || kind === "xlsx") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-[44px] w-[38px] shrink-0 flex-col overflow-hidden rounded-[6px] bg-white shadow-[0_2px_6px_rgba(15,23,42,0.10)] ring-1 ring-black/[0.08] dark:bg-zinc-900 dark:ring-white/12"
      >
        <div className="flex h-[14px] items-center bg-emerald-600 px-1.5">
          <span className="font-mono text-[8px] font-bold tracking-wider text-white">
            {badge}
          </span>
        </div>
        <div className="grid flex-1 grid-cols-2 gap-[2px] p-1.5">
          <span className="rounded-[1px] bg-emerald-500/20" />
          <span className="rounded-[1px] bg-zinc-200 dark:bg-zinc-700" />
          <span className="rounded-[1px] bg-zinc-200 dark:bg-zinc-700" />
          <span className="rounded-[1px] bg-emerald-500/20" />
          <span className="rounded-[1px] bg-zinc-200 dark:bg-zinc-700" />
          <span className="rounded-[1px] bg-zinc-200 dark:bg-zinc-700" />
        </div>
      </div>
    );
  }

  if (kind === "archive") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-[44px] w-[38px] shrink-0 flex-col items-center justify-end overflow-hidden rounded-[6px] bg-gradient-to-b from-amber-100 to-amber-200 pb-1.5 shadow-[0_2px_6px_rgba(120,75,15,0.14)] ring-1 ring-amber-900/15 dark:from-amber-900/60 dark:to-amber-950/80 dark:ring-amber-400/20"
      >
        <div className="absolute top-0 bottom-4 left-1/2 w-[3px] -translate-x-1/2 border-x border-dashed border-amber-700/45 dark:border-amber-300/40" />
        <div className="absolute top-[13px] left-1/2 h-[6px] w-[7px] -translate-x-1/2 rounded-[1.5px] bg-amber-700/75 dark:bg-amber-300/75" />
        <span className="relative z-10 rounded-[3px] bg-amber-900/12 px-1 font-mono text-[8px] font-bold tracking-wider text-amber-950 dark:bg-amber-400/15 dark:text-amber-200">
          {badge}
        </span>
      </div>
    );
  }

  if (kind === "audio") {
    return (
      <div
        aria-hidden="true"
        className="relative flex h-[44px] w-[38px] shrink-0 items-center"
      >
        {/* Peeking vinyl disc */}
        <span className="absolute right-0 size-[28px] rounded-full bg-gradient-to-tr from-zinc-950 via-zinc-800 to-zinc-700 ring-1 ring-black/20">
          <span className="absolute top-1/2 left-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-violet-400" />
        </span>
        {/* Compact album cover */}
        <div className="relative z-10 flex size-[32px] items-end rounded-[6px] bg-gradient-to-br from-violet-500 to-fuchsia-600 p-1 shadow-xs ring-1 ring-black/10">
          <span className="font-mono text-[7.5px] font-bold tracking-wider text-white/95">
            {badge}
          </span>
        </div>
      </div>
    );
  }

  const isEditorial = kind === "markdown" || kind === "text" || kind === "docx";
  return (
    <div
      aria-hidden="true"
      className="relative flex h-[44px] w-[38px] shrink-0 flex-col justify-between overflow-hidden rounded-[6px] bg-white p-1.5 shadow-[0_2px_6px_rgba(15,23,42,0.09)] ring-1 ring-black/[0.08] dark:bg-zinc-900 dark:ring-white/12"
    >
      {/* Top-right dog-ear fold */}
      <span className="absolute top-0 right-0 size-2.5 border-b border-l border-black/10 bg-zinc-100 dark:border-white/10 dark:bg-zinc-800" />
      <div className="mt-0.5 flex flex-col gap-[3px] pr-1.5">
        <span
          className={cn(
            "h-[2.5px] w-4/5 rounded-full",
            isEditorial
              ? "bg-blue-500/80 dark:bg-blue-400/80"
              : "bg-zinc-400/70 dark:bg-zinc-500",
          )}
        />
        <span className="h-[2px] w-full rounded-full bg-zinc-200 dark:bg-zinc-700" />
        <span className="h-[2px] w-2/3 rounded-full bg-zinc-200 dark:bg-zinc-700" />
      </div>
      <span className="font-mono text-[7.5px] font-semibold tracking-wider text-muted-foreground">
        {badge}
      </span>
    </div>
  );
}

function DocumentGridCard({
  file,
  index,
  isSelected,
  isFocused,
  itemRef,
  onFocusRow,
  onToggle,
  actions,
}: {
  file: FileEntry;
  index: number;
  isSelected: boolean;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onFocusRow: () => void;
  onToggle: (key: string, selected: boolean) => void;
  actions: FileActionCallbacks;
}) {
  const { t } = useI18n();
  const badge = extensionBadge(file.name);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={itemRef}
          role="button"
          tabIndex={0}
          style={{ "--stagger-i": index } as CSSProperties}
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
            "grid-card-enter group/doc relative flex cursor-pointer items-center gap-3 rounded-xl border border-border/65 bg-card/90 px-3 py-2.5 text-left outline-none select-none transition-[border-color,background-color,box-shadow,transform] duration-200 ease-[var(--ease-out-strong)] hover:border-border hover:bg-card hover:shadow-[0_4px_14px_-4px_rgba(15,23,42,0.10)] active:scale-[0.99] dark:hover:shadow-[0_4px_14px_-4px_rgba(0,0,0,0.4)]",
            isSelected &&
              "border-[var(--brand)]/65 bg-[var(--brand-soft)]/25 ring-1 ring-[var(--brand)]/35",
            isFocused &&
              "ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background",
          )}
        >
          {/* Left sculpted tactile file art + hover/selected checkbox badge */}
          <div className="relative shrink-0">
            <FileTypeArt name={file.name} />
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "absolute -top-1.5 -left-1.5 z-10 flex size-5 items-center justify-center rounded-md bg-background/95 shadow-xs ring-1 ring-border/70 transition-opacity duration-150",
                isSelected || isFocused
                  ? "opacity-100"
                  : "opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100",
              )}
            >
              <Checkbox
                checked={isSelected}
                onCheckedChange={(value) => onToggle(file.key, value === true)}
                aria-label={t("选择 {name}", { name: file.name })}
              />
            </div>
          </div>

          {/* File name & quiet metadata */}
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium leading-snug text-foreground/95">
              {file.name}
            </p>
            <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground">
              {badge} · {formatBytes(file.size)} · {formatDate(file.lastModified)}
            </p>
          </div>

          {/* Hover quick actions */}
          <div
            onClick={(event) => event.stopPropagation()}
            className={cn(
              "flex shrink-0 items-center gap-0.5 transition-opacity duration-150",
              isFocused
                ? "opacity-100"
                : "opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100 has-[[data-state=open]]:opacity-100",
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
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
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={t("操作 {name}", { name: file.name })}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <FileDropdownMenuItems file={file} actions={actions} />
            </DropdownMenu>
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
  size = "md",
}: {
  progress: number;
  status: UploadItem["status"];
  size?: "sm" | "md";
}) {
  const dim = size === "sm" ? "size-5" : "size-7";
  if (status === "done") {
    return (
      <CheckCircle2
        className={cn(dim, "text-emerald-600 dark:text-emerald-400")}
        aria-hidden="true"
      />
    );
  }
  if (status === "error" || status === "canceled") {
    return <AlertCircle className={cn(dim, "text-destructive")} aria-hidden="true" />;
  }
  const percent = Math.round(progress * 100);
  return (
    <svg viewBox="0 0 24 24" className={cn(dim, "-rotate-90")} aria-hidden="true">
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

function UploadActionButtons({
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
    <>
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
    </>
  );
}

function MediaUploadCard({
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
      className="loading-enter flex flex-col"
    >
      <div
        className={cn(
          "relative flex aspect-[4/3] w-full flex-col items-center justify-center gap-1.5 overflow-hidden rounded-xl bg-muted/45 ring-1 ring-border/70",
          upload.status === "error" && "bg-destructive/5 ring-destructive/40",
          upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
        )}
      >
        <div className="absolute top-2 right-2 flex items-center gap-0.5">
          <UploadActionButtons
            upload={upload}
            onCancel={onCancel}
            onRetry={onRetry}
            onDismiss={onDismiss}
          />
        </div>
        <UploadProgressGlyph progress={upload.progress} status={upload.status} />
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
          {statusText}
        </span>
      </div>
      <div className="min-w-0 px-0.5 pt-2">
        <p className="truncate text-[12.5px] font-medium text-foreground/95">
          {upload.name}
        </p>
        <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground/85">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"} · {statusText}
        </p>
      </div>
    </div>
  );
}

function DocumentUploadCard({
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
      className={cn(
        "loading-enter flex items-center gap-3 rounded-xl border border-border/70 bg-card/90 px-3 py-2.5",
        upload.status === "error" && "border-destructive/45 bg-destructive/5",
        upload.status === "done" && "border-emerald-500/40 bg-emerald-500/5",
      )}
    >
      <div className="flex h-[44px] w-[38px] shrink-0 items-center justify-center rounded-[6px] bg-muted/50 ring-1 ring-border/50">
        <UploadProgressGlyph
          progress={upload.progress}
          status={upload.status}
          size="sm"
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-foreground/95">
          {upload.name}
        </p>
        <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"} · {statusText}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <UploadActionButtons
          upload={upload}
          onCancel={onCancel}
          onRetry={onRetry}
          onDismiss={onDismiss}
        />
      </div>
    </div>
  );
}

function SectionHeading({ label, count }: { label: string; count: number }) {
  return (
    <div className="mb-3 flex items-center gap-2 px-0.5">
      <h2 className="text-[11px] font-semibold tracking-wider text-muted-foreground/85 uppercase">
        {label}
      </h2>
      <span className="text-[11px] tabular-nums text-muted-foreground/65">
        {count}
      </span>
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

  const mediaFiles = visibleFiles.filter((file) => isVisualMediaName(file.name));
  const docFiles = visibleFiles.filter((file) => !isVisualMediaName(file.name));

  const mediaRows = [
    ...mediaFiles.map((file) => ({ kind: "file" as const, file })),
    ...visibleUploads
      .filter((upload) => isVisualMediaName(upload.name))
      .map((upload) => ({ kind: "upload" as const, upload })),
  ].sort((left, right) => {
    const leftName = left.kind === "file" ? left.file.name : left.upload.name;
    const rightName = right.kind === "file" ? right.file.name : right.upload.name;
    return leftName.localeCompare(rightName);
  });

  const docRows = [
    ...docFiles.map((file) => ({ kind: "file" as const, file })),
    ...visibleUploads
      .filter((upload) => !isVisualMediaName(upload.name))
      .map((upload) => ({ kind: "upload" as const, upload })),
  ].sort((left, right) => {
    const leftName = left.kind === "file" ? left.file.name : left.upload.name;
    const rightName = right.kind === "file" ? right.file.name : right.upload.name;
    return leftName.localeCompare(rightName);
  });

  const sortedMediaFiles = useMemo(
    () =>
      mediaRows
        .filter((row): row is { kind: "file"; file: FileEntry } => row.kind === "file")
        .map((row) => row.file),
    [mediaRows],
  );
  const sortedDocFiles = useMemo(
    () =>
      docRows
        .filter((row): row is { kind: "file"; file: FileEntry } => row.kind === "file")
        .map((row) => row.file),
    [docRows],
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
      ...sortedMediaFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
      ...sortedDocFiles.map((file) => ({
        id: `file:${file.key}`,
        kind: "file" as const,
        file,
      })),
    ],
    [visibleFolders, sortedMediaFiles, sortedDocFiles],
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

      // Pick the closest row vertically, then closest horizontal center in that row.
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

  const sectionCount =
    (visibleFolders.length > 0 ? 1 : 0) +
    (mediaRows.length > 0 ? 1 : 0) +
    (docRows.length > 0 ? 1 : 0);
  const showSectionHeaders = sectionCount >= 2;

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
    <div className="space-y-6">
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
      <div className="flex items-center justify-between px-0.5 text-xs text-muted-foreground">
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

      {/* Section 1: Sculpted Frosted-Glass Folders */}
      {visibleFolders.length > 0 ? (
        <section>
          {showSectionHeaders ? (
            <SectionHeading label={t("文件夹")} count={visibleFolders.length} />
          ) : null}
          <div className="grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {visibleFolders.map((folder, index) => {
              const rowId = `folder:${folder.prefix}`;
              return (
                <TactileFolderCard
                  key={folder.prefix}
                  folder={folder}
                  index={index}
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
          </div>
        </section>
      ) : null}

      {/* Section 2: Borderless Visual Media Gallery (Images & Videos) */}
      {mediaRows.length > 0 ? (
        <section>
          {showSectionHeaders ? (
            <SectionHeading label={t("图片与媒体")} count={mediaRows.length} />
          ) : null}
          <div className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {mediaRows.map((row, index) =>
              row.kind === "upload" ? (
                <MediaUploadCard
                  key={`upload-${row.upload.id}`}
                  upload={row.upload}
                  onCancel={onCancelUpload}
                  onRetry={onRetryUpload}
                  onDismiss={onDismissUpload}
                />
              ) : (
                <MediaGridCard
                  key={row.file.key}
                  bucket={bucket}
                  publicBaseUrl={publicBaseUrl}
                  file={row.file}
                  index={index}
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
        </section>
      ) : null}

      {/* Section 3: Compact Horizontal Tactile Document & File Tiles */}
      {docRows.length > 0 ? (
        <section>
          {showSectionHeaders ? (
            <SectionHeading label={t("文件")} count={docRows.length} />
          ) : null}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {docRows.map((row, index) =>
              row.kind === "upload" ? (
                <DocumentUploadCard
                  key={`upload-${row.upload.id}`}
                  upload={row.upload}
                  onCancel={onCancelUpload}
                  onRetry={onRetryUpload}
                  onDismiss={onDismissUpload}
                />
              ) : (
                <DocumentGridCard
                  key={row.file.key}
                  file={row.file}
                  index={index}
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
        </section>
      ) : null}
    </div>
  );
}
