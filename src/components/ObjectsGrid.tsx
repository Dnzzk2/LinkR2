import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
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

function docPillSpec(name: string): { label: string; from: string; to: string } | null {
  const kind = fileKind(name);
  const ext = extensionOf(name);
  if (kind === "pdf") return { label: "PDF", from: "#f87171", to: "#dc2626" };
  if (kind === "docx" || ext === "doc") return { label: "DOC", from: "#60a5fa", to: "#2563eb" };
  if (kind === "xlsx") return { label: "XLS", from: "#4ade80", to: "#16a34a" };
  if (kind === "csv") return { label: "CSV", from: "#4ade80", to: "#16a34a" };
  if (kind === "archive" || kind === "zip") {
    return {
      label: ext === "zip" ? "ZIP" : extensionBadge(name).slice(0, 3),
      from: "#fbbf24",
      to: "#d97706",
    };
  }
  return null;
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

/** Spacedrive-style 3D shaded cinema clapperboard icon for video files. */
function SpacedriveVideoIcon() {
  return (
    <svg
      viewBox="0 0 104 104"
      aria-hidden="true"
      className="h-[82px] w-[82px] drop-shadow-[0_5px_12px_rgba(15,23,42,0.18)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:drop-shadow-[0_8px_16px_rgba(0,0,0,0.48)]"
    >
      <defs>
        <linearGradient id="sd-clap-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b4052" />
          <stop offset="55%" stopColor="#252936" />
          <stop offset="100%" stopColor="#181b24" />
        </linearGradient>
        <linearGradient id="sd-clap-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#464c61" />
          <stop offset="100%" stopColor="#262a38" />
        </linearGradient>
      </defs>
      {/* Top angled clapper bar */}
      <g transform="rotate(-11 18 32)">
        <rect x="12" y="18" width="80" height="14" rx="4" fill="url(#sd-clap-top)" />
        <polygon points="22,18 33,18 26,32 15,32" fill="#f4f4f5" />
        <polygon points="44,18 55,18 48,32 37,32" fill="#f4f4f5" />
        <polygon points="66,18 77,18 70,32 59,32" fill="#f4f4f5" />
        <rect
          x="12.6"
          y="18.6"
          width="78.8"
          height="12.8"
          rx="3.4"
          fill="none"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth="1"
        />
      </g>
      {/* Clapperboard slate body */}
      <rect x="12" y="36" width="80" height="52" rx="10" fill="url(#sd-clap-body)" />
      <rect x="12" y="36" width="80" height="11" rx="2" fill="rgba(255,255,255,0.06)" />
      <polygon points="22,36 33,36 40,47 29,47" fill="#e4e4e7" opacity="0.88" />
      <polygon points="46,36 57,36 64,47 53,47" fill="#e4e4e7" opacity="0.88" />
      <polygon points="70,36 81,36 88,47 77,47" fill="#e4e4e7" opacity="0.88" />
      <rect
        x="12.6"
        y="36.6"
        width="78.8"
        height="50.8"
        rx="9.4"
        fill="none"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="1"
      />
    </svg>
  );
}

/** Spacedrive-style glossy 3D vinyl disc with translucent center play glyph. */
function SpacedriveAudioIcon() {
  return (
    <svg
      viewBox="0 0 104 104"
      aria-hidden="true"
      className="h-[80px] w-[80px] drop-shadow-[0_5px_12px_rgba(15,23,42,0.18)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:drop-shadow-[0_8px_16px_rgba(0,0,0,0.48)]"
    >
      <defs>
        <radialGradient id="sd-vinyl-base" cx="38%" cy="32%" r="70%">
          <stop offset="0%" stopColor="#3c4254" />
          <stop offset="55%" stopColor="#222633" />
          <stop offset="100%" stopColor="#141720" />
        </radialGradient>
        <linearGradient id="sd-vinyl-sheen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="rgba(255,255,255,0.24)" />
          <stop offset="48%" stopColor="rgba(255,255,255,0.02)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0.14)" />
        </linearGradient>
      </defs>
      <circle cx="52" cy="52" r="42" fill="url(#sd-vinyl-base)" />
      <circle cx="52" cy="52" r="41.4" fill="url(#sd-vinyl-sheen)" stroke="rgba(255,255,255,0.14)" strokeWidth="1.2" />
      <circle cx="52" cy="52" r="34" fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="0.9" />
      <circle cx="52" cy="52" r="28" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="0.9" />
      <circle cx="52" cy="52" r="22" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="0.9" />
      <circle cx="52" cy="52" r="17" fill="#2d3244" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
      <polygon points="48.5,44.5 61.5,52 48.5,59.5" fill="rgba(255,255,255,0.82)" />
    </svg>
  );
}

/** Spacedrive-style viewfinder framed mountain + stars placeholder for images before load/fallback. */
function SpacedriveImagePlaceholder() {
  return (
    <svg
      viewBox="0 0 112 88"
      aria-hidden="true"
      className="h-[68px] w-auto drop-shadow-[0_3px_8px_rgba(15,23,42,0.1)] dark:drop-shadow-[0_6px_12px_rgba(0,0,0,0.42)]"
    >
      <rect
        x="10"
        y="10"
        width="92"
        height="68"
        rx="12"
        className="fill-slate-100 stroke-black/10 dark:fill-[#252938] dark:stroke-white/10"
        strokeWidth="1.5"
      />
      <path
        d="M 10 26 L 10 18 Q 10 10 18 10 L 26 10 M 86 10 L 94 10 Q 102 10 102 18 L 102 26 M 102 62 L 102 70 Q 102 78 94 78 L 86 78 M 26 78 L 18 78 Q 10 78 10 70 L 10 62"
        fill="none"
        className="stroke-slate-400/80 dark:stroke-slate-500/70"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path
        d="M 14 70 Q 34 40 52 54 T 98 62 L 98 70 Q 98 74 94 74 L 18 74 Q 14 74 14 70 Z"
        className="fill-slate-300/80 dark:fill-[#343b50]"
      />
      <path
        d="M 74 24 L 76 30 L 82 32 L 76 34 L 74 40 L 72 34 L 66 32 L 72 30 Z"
        className="fill-slate-400/75 dark:fill-slate-500/75"
      />
      <path
        d="M 86 38 L 87.3 41.5 L 91 42.8 L 87.3 44.1 L 86 47.6 L 84.7 44.1 L 81 42.8 L 84.7 41.5 Z"
        className="fill-slate-400/65 dark:fill-slate-500/65"
      />
    </svg>
  );
}

/** Spacedrive-style shaded 3D folded-corner document icon inside the compact 92x92 stage. */
function SpacedriveDocIcon({ name }: { name: string }) {
  const ext = extensionOf(name);
  const lower = name.toLowerCase();
  const pill = docPillSpec(name);
  const pillGradId = pill ? `sd-pill-${pill.label.toLowerCase()}` : undefined;

  let emblem: ReactNode = null;
  if (!pill) {
    if (ext === "tsx" || ext === "jsx") {
      emblem = (
        <g transform="translate(45 55)" stroke="#38bdf8" strokeWidth="2.1" fill="none">
          <ellipse rx="14" ry="5.6" />
          <ellipse rx="14" ry="5.6" transform="rotate(60)" />
          <ellipse rx="14" ry="5.6" transform="rotate(120)" />
          <circle r="2.4" fill="#38bdf8" stroke="none" />
        </g>
      );
    } else if (ext === "rs") {
      emblem = (
        <g transform="translate(45 55)">
          <circle r="13" fill="none" stroke="#f97316" strokeWidth="2.2" strokeDasharray="4 2.5" />
          <text
            x="0"
            y="5"
            textAnchor="middle"
            fill="#f97316"
            fontSize="14"
            fontWeight="800"
            fontFamily="ui-serif, Georgia, serif"
          >
            R
          </text>
        </g>
      );
    } else if (ext === "toml") {
      emblem = (
        <text
          x="45"
          y="61"
          textAnchor="middle"
          fill="#f97316"
          fontSize="17"
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          [T]
        </text>
      );
    } else if (ext === "css" || ext === "scss" || ext === "less") {
      emblem = (
        <g transform="translate(45 56)">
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
            fontSize="11.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, -apple-system, sans-serif"
          >
            3
          </text>
        </g>
      );
    } else if (lower === "dockerfile") {
      emblem = (
        <g transform="translate(45 57)" fill="#38bdf8">
          <rect x="-10" y="-10" width="5" height="4" rx="0.8" />
          <rect x="-4" y="-10" width="5" height="4" rx="0.8" />
          <rect x="2" y="-10" width="5" height="4" rx="0.8" />
          <rect x="-4" y="-15" width="5" height="4" rx="0.8" />
          <path d="M -14 -4 L 11 -4 C 14 -4 16 -7 18 -9 C 19 -5 18 1 13 5 C 8 9 -4 9 -10 5 C -14 2 -15 -1 -14 -4 Z" />
        </g>
      );
    } else if (ext === "ts" || ext === "js" || ext === "mjs" || ext === "cjs") {
      const color = ext === "ts" ? "#3b82f6" : "#eab308";
      emblem = (
        <text
          x="45"
          y="62"
          textAnchor="middle"
          fill={color}
          fontSize="16"
          fontWeight="800"
          fontFamily="ui-sans-serif, -apple-system, sans-serif"
        >
          {ext.toUpperCase().slice(0, 2)}
        </text>
      );
    } else if (ext === "html" || ext === "htm") {
      emblem = (
        <text
          x="45"
          y="61"
          textAnchor="middle"
          fill="#f97316"
          fontSize="14.5"
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {"</>"}
        </text>
      );
    } else if (ext === "json") {
      emblem = (
        <text
          x="45"
          y="61"
          textAnchor="middle"
          className="fill-slate-500 dark:fill-slate-400"
          fontSize="16"
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {"{ }"}
        </text>
      );
    } else if (ext === "py" || ext === "go" || ext === "swift" || ext === "sh") {
      emblem = (
        <text
          x="45"
          y="61"
          textAnchor="middle"
          className="fill-slate-500 dark:fill-slate-400"
          fontSize="13.5"
          fontWeight="700"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        >
          {ext.toUpperCase()}
        </text>
      );
    }
  }

  return (
    <svg
      viewBox="0 0 100 108"
      aria-hidden="true"
      className="h-[82px] w-auto drop-shadow-[0_4px_10px_rgba(15,23,42,0.1)] transition-transform duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none dark:drop-shadow-[0_8px_16px_rgba(0,0,0,0.48)]"
    >
      <defs>
        <linearGradient id="sd-doc-light" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#f5f6f9" />
          <stop offset="100%" stopColor="#e8ebf2" />
        </linearGradient>
        <linearGradient id="sd-doc-dark" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34394a" />
          <stop offset="60%" stopColor="#262a37" />
          <stop offset="100%" stopColor="#1d202b" />
        </linearGradient>
        <linearGradient id="sd-fold-shadow" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(15,23,42,0.14)" />
          <stop offset="100%" stopColor="rgba(15,23,42,0)" />
        </linearGradient>
        {pill && pillGradId ? (
          <linearGradient id={pillGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pill.from} />
            <stop offset="100%" stopColor={pill.to} />
          </linearGradient>
        ) : null}
      </defs>

      {/* Shaded 3D document sheet (light + dark layers) */}
      <path
        d="M 14 4 L 58 4 L 84 30 L 84 96 Q 84 104 76 104 L 14 104 Q 6 104 6 96 L 6 12 Q 6 4 14 4 Z"
        fill="url(#sd-doc-light)"
        stroke="rgba(15,23,42,0.11)"
        strokeWidth="1.2"
        className="dark:hidden"
      />
      <path
        d="M 14 4 L 58 4 L 84 30 L 84 96 Q 84 104 76 104 L 14 104 Q 6 104 6 96 L 6 12 Q 6 4 14 4 Z"
        fill="url(#sd-doc-dark)"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth="1.2"
        className="hidden dark:block"
      />

      {/* Soft cast shadow directly beneath folded corner */}
      <path d="M 58 30 L 84 30 L 84 40 L 62 30 Z" fill="url(#sd-fold-shadow)" />

      {/* Folded dog-ear flap with beveled shading */}
      <path
        d="M 58 4 L 58 22 Q 58 30 66 30 L 84 30 Z"
        className="fill-[#e5e8f0] stroke-black/[0.08] dark:fill-[#43495e] dark:stroke-white/[0.08]"
        strokeWidth="1"
      />

      {emblem}

      {/* Glossy beveled lower-right badge pill (PDF / DOC / XLS / CSV / ZIP) */}
      {pill && pillGradId ? (
        <g>
          <rect
            x="50"
            y="66"
            width="44"
            height="20"
            rx="6"
            fill={`url(#${pillGradId})`}
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="0.9"
            className="drop-shadow-[0_3px_6px_rgba(0,0,0,0.22)]"
          />
          <text
            x="72"
            y="80"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="11"
            fontWeight="800"
            fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif"
            letterSpacing="0.04em"
          >
            {pill.label}
          </text>
        </g>
      ) : null}
    </svg>
  );
}

/** Spacedrive-style 92x92 Thumb: instant icon fallback + natural-aspect-ratio image thumbnail. */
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

  if (kind === "image") {
    const showImage = Boolean(thumbUrl && !imgError);
    return (
      <div className="relative flex h-[92px] w-[92px] items-center justify-center">
        <div
          className={cn(
            "transition-opacity duration-150",
            showImage && imgLoaded && "opacity-0",
          )}
        >
          <SpacedriveImagePlaceholder />
        </div>
        {showImage ? (
          <img
            src={thumbUrl!}
            alt={file.name}
            loading="lazy"
            decoding="async"
            onLoad={onLoad}
            onError={onError}
            className={cn(
              "absolute inset-0 m-auto max-h-full max-w-full rounded-[7px] border border-border/60 bg-muted/20 object-contain transition-[opacity,transform] duration-200 ease-[var(--ease-out-strong)] group-hover/item:-translate-y-0.5 motion-reduce:transition-none",
              imgLoaded ? "opacity-100" : "opacity-0",
            )}
          />
        ) : null}
      </div>
    );
  }

  if (kind === "video") {
    return (
      <div className="flex h-[92px] w-[92px] items-center justify-center">
        <SpacedriveVideoIcon />
      </div>
    );
  }

  if (kind === "audio") {
    return (
      <div className="flex h-[92px] w-[92px] items-center justify-center">
        <SpacedriveAudioIcon />
      </div>
    );
  }

  return (
    <div className="flex h-[92px] w-[92px] items-center justify-center">
      <SpacedriveDocIcon name={file.name} />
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
    <DropdownMenuContent
      align="start"
      side="bottom"
      sideOffset={6}
      className="w-56 whitespace-nowrap"
    >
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
          className="group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"
        >
          {/* Hover-only ••• menu */}
          <div
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="absolute top-2 right-2 z-20 opacity-0 transition-opacity duration-150 group-hover/item:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("操作 {name}", { name: folder.name })}
                  className="size-6 rounded-full bg-background/90 text-muted-foreground shadow-xs ring-1 ring-border/70 hover:text-foreground"
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="bottom"
                sideOffset={6}
                className="w-48 whitespace-nowrap"
              >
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
  bucket,
  publicBaseUrl,
  file,
  isSelected,
  isFocused,
  itemRef,
  onSelectFile,
  actions,
}: {
  bucket: string;
  publicBaseUrl?: string;
  file: FileEntry;
  isSelected: boolean;
  isFocused: boolean;
  itemRef: (el: HTMLDivElement | null) => void;
  onSelectFile: (event: MouseEvent<HTMLDivElement>) => void;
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
          className="group/item relative flex cursor-default flex-col items-center text-center outline-none select-none"
        >
          {/* Hover-only ••• menu (never cluttered across all selected items) */}
          <div
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="absolute top-2 right-2 z-20 opacity-0 transition-opacity duration-150 group-hover/item:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6 rounded-full bg-background/90 text-muted-foreground shadow-xs ring-1 ring-border/70 hover:text-foreground"
                  aria-label={t("操作 {name}", { name: file.name })}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <FileDropdownMenuItems file={file} actions={actions} />
            </DropdownMenu>
          </div>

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
    const rowId = `folder:${folder.prefix}`;
    clearFileSelection();
    anchorFileKey.current = null;
    setFocusedKey((current) => (current === rowId ? null : rowId));
  }

  function handleSelectFile(file: FileEntry, event: MouseEvent<HTMLDivElement>) {
    const rowId = `file:${file.key}`;

    if (event.shiftKey && anchorFileKey.current) {
      const startIdx = sortedFiles.findIndex((f) => f.key === anchorFileKey.current);
      const endIdx = sortedFiles.findIndex((f) => f.key === file.key);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeKeys = sortedFiles.slice(lo, hi + 1).map((f) => f.key);
        setFocusedKey(rowId);
        onToggleAll(true, rangeKeys);
        return;
      }
    }

    // Single-click toggles selection cleanly; clicking again immediately deselects.
    const nextSelected = !selected.has(file.key);
    onToggle(file.key, nextSelected);
    anchorFileKey.current = nextSelected ? file.key : null;
    setFocusedKey(nextSelected ? rowId : null);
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
      className="min-h-[320px]"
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

      {/* Spacedrive-style auto-fill jewel grid aligned cleanly with PageHeader */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-x-3 gap-y-5">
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
              itemRef={(el) => {
                const rowId = `file:${row.file.key}`;
                if (el) itemRefs.current.set(rowId, el);
                else itemRefs.current.delete(rowId);
              }}
              onSelectFile={(event) => handleSelectFile(row.file, event)}
              actions={fileActions}
            />
          ),
        )}
      </div>
    </div>
  );
}
