import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  Activity,
  AlertCircle,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Gauge,
  Globe2,
  Languages,
  LayoutDashboard,
  LoaderCircle,
  Lock,
  Moon,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { Brand } from "./components/Brand";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { Onboarding } from "./components/Onboarding";
import { OverviewPage } from "./components/OverviewPage";
import { CommandPalette, type PalettePage } from "./components/CommandPalette";
import { DetailsDialog } from "./components/DetailsDialog";
import { GlobalSearchResults, type GlobalSearchState } from "./components/GlobalSearchResults";
import { Dialog } from "./components/Dialog";
import { BucketIcon } from "./components/Icons";
import { KeyDialog } from "./components/KeyDialog";
import { ObjectsTable } from "./components/ObjectsTable";
import { SelectionBar } from "./components/SelectionBar";
import { PageHeader } from "./components/PageHeader";
import { BucketDialog } from "./components/BucketDialog";
import { BatchTransferDialog, type BatchTransferResult } from "./components/BatchTransferDialog";
import { ShareDialog } from "./components/ShareDialog";
import { AsyncButton } from "./components/AsyncButton";
import { FileListSkeleton } from "./components/FileListSkeleton";
import { useDelayedFlag } from "./lib/useDelayedFlag";
import { settleSpinner } from "./lib/timing";
import { maskAccount } from "./lib/format";
const COMMAND_KEYS = /Mac|iPhone|iPad/i.test(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
)
  ? ["⌘", "K"]
  : ["Ctrl", "K"];

const PreviewDialog = lazy(() =>
  import("./components/PreviewDialog").then((module) => ({ default: module.PreviewDialog })),
);

const supportsViewTransition =
  typeof document !== "undefined" && "startViewTransition" in document;
const prefersReducedMotion =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
import { UsageCenter, type RoutingStrategy } from "./components/UsageCenter";
import { PreferencesPanel, DEFAULT_QUOTA_POLICY } from "./components/PreferencesPanel";
import { UsageDialog } from "./components/UsageDialog";
import { VaultGate } from "./components/VaultGate";
import { api, setActiveConnection } from "./lib/api";
import { formatBytes, messageOf } from "./lib/format";
import { combineAccountUsage } from "./lib/usage";
import { clearPreviewCache } from "./lib/previewCache";
import { countResumable, isMultipartFile, uploadFile } from "./lib/upload";
import { useI18n } from "./lib/i18n";
import type {
  BucketInfo,
  ConnectionInfo,
  FileEntry,
  FolderEntry,
  Listing,
  QuotaPolicy,
  UploadItem,
  Usage,
  VaultStatus,
} from "./types";

const SEARCH_MAX_PAGES = 30;
const SEARCH_CACHE_TTL = 60_000;

type ConnectionHealth = "unknown" | "testing" | "ok" | "error";
type ToastTone = "success" | "error" | "info" | "warning";

function inferToastTone(text: string): ToastTone {
  if (/(失败|无法|错误|failed|unable|error|couldn't)/i.test(text)) return "error";
  if (/(跳过|最多|先输入|没有余量|不是空的|skipped|up to|no bucket|already uploading)/i.test(text)) {
    return "warning";
  }
  if (/(^已|连接正常|已复制|已保存|^Deleted|^Renamed|^Created|^Moved|^Copied|^Connection OK|^Share link|^Refreshed|^Uploaded)/i.test(text)) {
    return "success";
  }
  return "info";
}
const LOCATION_KEY = "linkr2:location";
const ONBOARDING_KEY = "linkr2:onboarding-v1";

function readSavedLocation(): {
  connectionId: string;
  bucket: string;
  prefix: string;
  view: "objects" | "usage" | "preferences";
} | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCATION_KEY) ?? "null") as
      | {
          connectionId?: unknown;
          bucket?: unknown;
          prefix?: unknown;
          view?: unknown;
        }
      | null;
    if (
      parsed &&
      typeof parsed.connectionId === "string" &&
      typeof parsed.bucket === "string" &&
      typeof parsed.prefix === "string"
    ) {
      return {
        connectionId: parsed.connectionId,
        bucket: parsed.bucket,
        prefix: parsed.prefix,
        view:
          parsed.view === "usage" || parsed.view === "preferences"
            ? parsed.view
            : "objects",
      };
    }
  } catch {
    // Ignore malformed local state.
  }
  return null;
}

function useLastValue<T>(value: T | null): T | null {
  const ref = useRef<T | null>(null);
  if (value !== null) ref.current = value;
  return value ?? ref.current;
}

type UploadCandidate = { file: File; path: string };
type UploadConflictPolicy = "overwrite" | "skip" | "rename";

type PendingUpload = {
  candidates: UploadCandidate[];
  emptyDirs: string[];
  target: { connection: ConnectionInfo; bucket: string };
  targetPrefix: string;
  existing: Map<string, Set<string>>;
  conflicts: string[];
};

type FsEntry = {
  isFile: boolean;
  isDirectory: boolean;
  fullPath: string;
  file?: (success: (file: File) => void, error?: (error: DOMException) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: FsEntry[]) => void,
      error?: (error: DOMException) => void,
    ) => void;
  };
};

function normalizeDroppedPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+/g, "/");
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash + 1) : "";
}

function baseOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function folderAncestors(path: string): string[] {
  const result: string[] = [];
  let current = parentOf(path);
  while (current) {
    result.push(current);
    const trimmed = current.replace(/\/+$/, "");
    const next = parentOf(trimmed);
    if (!next || next === current) break;
    current = next;
  }
  return result;
}

async function readDirectory(entry: FsEntry): Promise<FsEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const all: FsEntry[] = [];
  while (true) {
    const batch = await new Promise<FsEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function collectDroppedEntries(
  entries: FsEntry[],
): Promise<{ candidates: UploadCandidate[]; emptyDirs: string[] }> {
  const candidates: UploadCandidate[] = [];
  const emptyDirs: string[] = [];

  async function walk(entry: FsEntry): Promise<void> {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File>((resolve, reject) => {
        entry.file?.(resolve, reject);
      });
      const path = normalizeDroppedPath(entry.fullPath) || file.name;
      candidates.push({ file, path });
      return;
    }

    if (entry.isDirectory) {
      const path = normalizeDroppedPath(entry.fullPath).replace(/\/+$/, "");
      const children = await readDirectory(entry);
      if (children.length === 0) {
        if (path) emptyDirs.push(`${path}/`);
        return;
      }
      for (const child of children) await walk(child);
    }
  }

  for (const entry of entries) await walk(entry);
  return { candidates, emptyDirs };
}


type ArchiveJob = {
  count: number;
  bytes: number;
  status: "running" | "error";
  error?: string;
};

function ArchiveJobNotice({
  job,
  onCancel,
  onDismiss,
}: {
  job: ArchiveJob;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="fixed right-4 bottom-20 z-[60] w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-3 text-sm shadow-lg">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          {job.status === "running" ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <AlertCircle className="size-4 text-destructive" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {job.status === "running"
              ? t("正在打包 {count} 个文件", { count: job.count })
              : t("打包失败")}
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {job.status === "running"
              ? t("已接收 {size}", { size: formatBytes(job.bytes) })
              : job.error}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={job.status === "running" ? t("取消打包") : t("关闭")}
          onClick={job.status === "running" ? onCancel : onDismiss}
        >
          <X />
        </Button>
      </div>
    </div>
  );
}


export default function App() {
  const { locale, t, toggleLocale } = useI18n();
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [activeConnectionId, setActiveConnectionId] = useState("");
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<ConnectionInfo | null>(null);
  const [pendingConnectionDelete, setPendingConnectionDelete] =
    useState<ConnectionInfo | null>(null);
  const lastPendingConnectionDelete = useLastValue(pendingConnectionDelete);
  const [connectionDeleting, setConnectionDeleting] = useState(false);
  const [expandedConnections, setExpandedConnections] = useState<Set<string>>(new Set());
  const [bucketsByConnection, setBucketsByConnection] = useState<Record<string, BucketInfo[]>>({});
  const [commandOpen, setCommandOpen] = useState(false);
  const initialBucketExpanded = useRef(false);
  const [view, setView] = useState<"objects" | "usage" | "preferences">("objects");
  const [preferences, setPreferences] = useState<QuotaPolicy>(DEFAULT_QUOTA_POLICY);
  const [usageSettings, setUsageSettings] = useState<ConnectionInfo | null>(null);
  const [usageByConnection, setUsageByConnection] = useState<Record<string, Usage>>({});
  const [usageErrors, setUsageErrors] = useState<Record<string, string>>({});
  const [usageLoading, setUsageLoading] = useState(false);
  const [routingStrategy, setRoutingStrategy] = useState<RoutingStrategy>(() =>
    localStorage.getItem("linkr2:routing") === "headroom" ? "headroom" : "manual",
  );
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("linkr2:theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const themeTimer = useRef<number | null>(null);
  const [connectionHealth, setConnectionHealth] = useState<
    Record<string, ConnectionHealth>
  >({});
  const [connectionErrors, setConnectionErrors] = useState<Record<string, string>>({});
  const [loadingBuckets, setLoadingBuckets] = useState<Set<string>>(new Set());
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [buckets, setBuckets] = useState<BucketInfo[]>([]);
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [loadId, setLoadId] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [query, setQuery] = useState("");

  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const lastPendingUpload = useLastValue(pendingUpload);
  const [resumableCount, setResumableCount] = useState(() => countResumable());
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [detailsFile, setDetailsFile] = useState<FileEntry | null>(null);
  const [globalSearch, setGlobalSearch] = useState<GlobalSearchState | null>(null);
  const [searchSelected, setSearchSelected] = useState<Set<string>>(new Set());
  const [shareTargets, setShareTargets] = useState<FileEntry[] | null>(null);
  const [moveBucket, setMoveBucket] = useState("");
  const [copyBucket, setCopyBucket] = useState("");
  const [bucketCreateFor, setBucketCreateFor] = useState<ConnectionInfo | null>(null);
  const [batchTransfer, setBatchTransfer] = useState<{
    mode: "move" | "copy";
    files: FileEntry[];
  } | null>(null);
  const [pendingBucketDelete, setPendingBucketDelete] = useState<{
    connection: ConnectionInfo;
    name: string;
  } | null>(null);
  const [bucketDeleteInput, setBucketDeleteInput] = useState("");
  const [bucketDeleting, setBucketDeleting] = useState(false);
  const [searchMaxPages, setSearchMaxPages] = useState(() => {
    const stored = Number(localStorage.getItem("linkr2:search-max-pages"));
    return [10, 30, 100].includes(stored) ? stored : SEARCH_MAX_PAGES;
  });
  const [globalSearchConfirm, setGlobalSearchConfirm] = useState(false);
  const [locking, setLocking] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);
  const [archiveJob, setArchiveJob] = useState<ArchiveJob | null>(null);
  const showFileSkeleton = useDelayedFlag(
    (!listing || listing.prefix !== prefix) && loading,
    300,
    500,
  );
  const globalSearchAbort = useRef<AbortController | null>(null);
  const searchCache = useRef(new Map<string, { state: GlobalSearchState; at: number }>());
  const [pendingDelete, setPendingDelete] = useState<FileEntry | null>(null);
  const lastPendingDelete = useLastValue(pendingDelete);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderOpen, setFolderOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<FileEntry | null>(null);
  const [copyTarget, setCopyTarget] = useState<FileEntry | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchKeys, setBatchKeys] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [pendingFolderDelete, setPendingFolderDelete] = useState<FolderEntry | null>(null);
  const lastPendingFolderDelete = useLastValue(pendingFolderDelete);
  const [folderDeleting, setFolderDeleting] = useState(false);
  const [folderDeleteError, setFolderDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setFolderDeleteError(null);
  }, [pendingFolderDelete]);

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const activeKeys = useRef<Set<string>>(new Set());
  const listingCache = useRef(
    new Map<string, { listing: Listing; fetchedAt: number }>(),
  );
  const uploadRefreshTimer = useRef<number | null>(null);
  const forceListingRefresh = useRef(false);
  const manualRefresh = useRef(false);
  const archiveController = useRef<AbortController | null>(null);
  const suppressLocationSave = useRef(false);

  const activateConnection = useCallback(async (
    connection: ConnectionInfo,
    selectBucket = true,
    initialBucket?: string,
    initialPrefix?: string,
  ) => {
    suppressLocationSave.current = true;
    setConnectionHealth((current) => ({ ...current, [connection.id]: "testing" }));
    setActiveConnectionId(connection.id);
    setActiveConnection(connection.id);
    setUsageSettings(null);
    setBuckets([]);
    setPrefix("");
    setQuery("");
    setBucket("");
    setListing(null);
    setSelected(new Set());
    setPreview(null);
    setPendingDelete(null);
    setPendingFolderDelete(null);

    try {
      // A pinned connection can only reach one bucket, and its token often
      // lacks ListBuckets permission, so never ask the API for a list.
      const buckets = connection.bucket
        ? [{ name: connection.bucket }]
        : (await api.buckets(connection.id)).buckets;
      setBuckets(buckets);
      setBucketsByConnection((current) => ({ ...current, [connection.id]: buckets }));
      if (selectBucket) {
        const nextBucket =
          initialBucket && buckets.some((item) => item.name === initialBucket)
            ? initialBucket
            : "";
        setBucket(nextBucket);
        setPrefix(nextBucket ? (initialPrefix ?? "") : "");
        if (nextBucket) {
          setExpandedConnections((current) => new Set(current).add(connection.id));
        }
      }
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      setConnectionErrors((current) => {
        if (!(connection.id in current)) return current;
        const next = { ...current };
        delete next[connection.id];
        return next;
      });
    } catch (cause) {
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      setConnectionErrors((current) => ({
        ...current,
        [connection.id]: messageOf(cause),
      }));
      throw cause;
    } finally {
      suppressLocationSave.current = false;
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);

    try {
      const auth = await api.authStatus();
      const status = auth.vault ?? {
        initialized: auth.required,
        unlocked: auth.authenticated,
      };
      setVault(auth.authenticated ? status : { ...status, unlocked: false });
      setResumableCount(countResumable());

      if (!status.initialized || !auth.authenticated) {
        setConnections([]);
        setBuckets([]);
        setBucket("");
        setListing(null);
        return;
      }

      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      setConnectionHealth({});
      if (result.connections.length === 0) {
        if (!localStorage.getItem(ONBOARDING_KEY)) setOnboardingActive(true);
        setBuckets([]);
        setBucket("");
        setListing(null);
        return;
      }

      const saved = readSavedLocation();
      const initial =
        result.connections.find((item) => item.id === saved?.connectionId) ??
        result.connections[0];
      try {
        await activateConnection(
          initial,
          true,
          saved?.bucket,
          saved?.prefix ?? "",
        );
        if (saved?.view) setView(saved.view);
      } catch {
        // activateConnection records the failure inline; startup stays quiet.
      }
    } catch (cause) {
      setBootError(messageOf(cause));
    } finally {
      setBooting(false);
    }
  }, [activateConnection]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import("./components/PreviewDialog");
    }, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="context-menu-content"]')) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
        return;
      }

      if (event.key === "Escape" && selected.size > 0) {
        event.preventDefault();
        setSelected(new Set());
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && selected.size > 0) {
        event.preventDefault();
        setBatchDeleteOpen(true);
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "e" &&
        selected.size > 0
      ) {
        event.preventDefault();
        downloadSelected();
        return;
      }
      if (event.key === "/" && view === "objects" && bucket) {
        event.preventDefault();
        searchInput.current?.focus();
      }
    }

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [activeConnectionId, bucket, listing, prefix, selected, view]);

  useEffect(() => {
    globalSearchAbort.current?.abort();
    globalSearchAbort.current = null;
    setGlobalSearch(null);
    setGlobalSearchConfirm(false);
  }, [activeConnectionId, bucket, prefix]);

  useEffect(() => {
    if (!activeConnectionId || suppressLocationSave.current) return;
    localStorage.setItem(
      LOCATION_KEY,
      JSON.stringify({
        connectionId: activeConnectionId,
        bucket,
        prefix,
        view,
      }),
    );
  }, [activeConnectionId, bucket, prefix, view]);

  const syncConnectionUsage = useCallback(
    async (connection: ConnectionInfo, force = false) => {
      const targetBucket =
        connection.bucket || (connection.id === activeConnectionId ? bucket : "");
      if (!targetBucket) throw new Error(t("先选择一个桶。"));
      const result = await api.usage(connection.id, targetBucket, force);
      return result.usage;
    },
    [activeConnectionId, bucket, t],
  );

  const syncAllUsage = useCallback(
    async (force = false) => {
      if (connections.length === 0) return;
      setUsageLoading(true);
      setUsageErrors({});
      const results = await Promise.all(
        connections.map(async (connection) => {
          try {
            return {
              id: connection.id,
              usage: await syncConnectionUsage(connection, force),
              error: null,
            };
          } catch (cause) {
            return { id: connection.id, usage: null, error: messageOf(cause) };
          }
        }),
      );

      const nextUsages: Record<string, Usage> = {};
      const nextErrors: Record<string, string> = {};
      for (const result of results) {
        if (result.usage) nextUsages[result.id] = result.usage;
        if (result.error) nextErrors[result.id] = result.error;
      }
      setUsageByConnection(nextUsages);
      setUsageErrors(nextErrors);
      setUsageLoading(false);
      return nextUsages;
    },
    [connections, syncConnectionUsage],
  );

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    localStorage.setItem("linkr2:theme", theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (themeTimer.current !== null) window.clearTimeout(themeTimer.current);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("linkr2:routing", routingStrategy);
  }, [routingStrategy]);

  useEffect(() => {
    const title = usageSettings
      ? "用量与额度"
      : connectionOpen
        ? editingConnection
          ? "编辑连接"
          : "添加连接"
        : preview
          ? "预览"
          : view === "usage"
            ? "用量与监控"
            : view === "preferences"
              ? "偏好设置"
              : bucket
                ? prefix
                  ? `${bucket} / ${prefix.replace(/\/+$/, "").split("/").pop()}`
                  : bucket
                : "概览";
    const running = uploads.filter((item) => item.status === "uploading").length;
    document.title = `${running > 0 ? `↑${running} · ` : ""}${t(title)} - LinkR2`;
  }, [usageSettings, connectionOpen, editingConnection, preview, view, bucket, prefix, uploads, t]);

  useEffect(() => {
    if (view === "usage" && connections.length > 0) {
      void syncAllUsage();
    }
    // Only re-run when entering the panel or the connection set changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, connections.length]);

  const refresh = useCallback(
    (manual = false) => {
      listingCache.current.clear();
      forceListingRefresh.current = true;
      if (manual) manualRefresh.current = true;
      setRefreshKey((value) => value + 1);
    },
    [t],
  );

  const scheduleUploadRefresh = useCallback(() => {
    if (uploadRefreshTimer.current !== null) {
      window.clearTimeout(uploadRefreshTimer.current);
    }
    uploadRefreshTimer.current = window.setTimeout(() => {
      uploadRefreshTimer.current = null;
      refresh();
    }, 400);
  }, [refresh]);

  /**
   * Apply a successful mutation to the current listing instead of re-listing the
   * whole prefix, so deletes/renames/copies cost no extra Class A requests.
   */
  const patchListing = useCallback(
    (mutate: (listing: Listing) => Listing) => {
      searchCache.current.clear();
      const cacheKey = `${activeConnectionId}:${bucket}:${prefix}`;
      setListing((current) => {
        if (!current) return current;
        const next = mutate(current);
        if (next === current) return current;
        listingCache.current.set(cacheKey, { listing: next, fetchedAt: Date.now() });
        return next;
      });
    },
    [activeConnectionId, bucket, prefix],
  );

  const patchSearchResults = useCallback(
    (mutate: (results: FileEntry[]) => FileEntry[]) => {
      setGlobalSearch((current) =>
        current ? { ...current, results: mutate(current.results) } : current,
      );
    },
    [],
  );

  const fileEntryFor = useCallback((key: string, size: number): FileEntry => {
    return {
      key,
      name: key.slice(key.lastIndexOf("/") + 1),
      size,
      lastModified: new Date().toISOString(),
    };
  }, []);

  const commitListing = useCallback((data: Listing) => {
    const update = () => {
      flushSync(() => {
        setListing(data);
        setLoadId((value) => value + 1);
        setLoading(false);
      });
    };
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => unknown;
    };
    if (supportsViewTransition && !prefersReducedMotion) {
      try {
        doc.startViewTransition?.(update);
        return;
      } catch {
        // Fall through to the direct update.
      }
    }
    update();
  }, []);

  function toggleTheme() {
    const root = document.documentElement;
    root.classList.add("theme-changing");
    if (themeTimer.current !== null) window.clearTimeout(themeTimer.current);
    setTheme((value) => (value === "dark" ? "light" : "dark"));
    themeTimer.current = window.setTimeout(() => {
      root.classList.remove("theme-changing");
      themeTimer.current = null;
    }, 220);
  }

  const notify = useCallback(
    (
      text: string,
      tone: "success" | "error" | "info" | "warning" = inferToastTone(text),
    ) => {
      if (tone === "success") toast.success(text);
      else if (tone === "error") toast.error(text);
      else if (tone === "warning") toast.warning(text);
      else toast.info(text);
    },
    [],
  );

  useEffect(() => {
    if (!bucket) {
      setListing(null);
      return;
    }

    let cancelled = false;
    const cacheKey = `${activeConnectionId}:${bucket}:${prefix}`;
    const cached = listingCache.current.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 30_000) {
      setListing(cached.listing);
      setLoadId((value) => value + 1);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setError(null);
    const force = forceListingRefresh.current;
    forceListingRefresh.current = false;

    api
      .objects(bucket, prefix, undefined, activeConnectionId, force)
      .then((data) => {
        if (!cancelled) {
          listingCache.current.set(cacheKey, {
            listing: data,
            fetchedAt: Date.now(),
          });
          commitListing(data);
          if (manualRefresh.current) {
            manualRefresh.current = false;
            toast.success(t("已刷新"));
          }
        }
      })
      .catch((cause: unknown) => {
        manualRefresh.current = false;
        if (!cancelled) {
          setError(messageOf(cause));
          setListing(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [bucket, prefix, refreshKey, activeConnectionId, commitListing]);

  useEffect(() => {
    if (!listing) return;
    setUploads((current) =>
      current.filter(
        (upload) =>
          !(
            upload.status === "done" &&
            upload.bucket === bucket &&
            upload.prefix === listing.prefix
          ),
      ),
    );
  }, [listing, bucket]);

  const chooseUploadTarget = useCallback(
    async (
      totalBytes: number,
    ): Promise<{ connection: ConnectionInfo; bucket: string } | null> => {
      const active = connections.find((item) => item.id === activeConnectionId) ?? null;

      if (routingStrategy === "manual" || connections.length < 2) {
        const targetBucket = active?.bucket || bucket;
        return active && targetBucket ? { connection: active, bucket: targetBucket } : null;
      }

      let usages = usageByConnection;
      if (Object.keys(usages).length === 0) {
        usages = (await syncAllUsage()) ?? {};
      }

      const groups = new Map<string, ConnectionInfo[]>();
      for (const connection of connections) {
        const group = groups.get(connection.accountKey) ?? [];
        group.push(connection);
        groups.set(connection.accountKey, group);
      }

      const candidates: Array<{
        connection: ConnectionInfo;
        bucket: string;
        worst: number;
      }> = [];

      for (const group of groups.values()) {
        const usage = combineAccountUsage(
          group,
          usages,
          activeConnectionId,
          bucket,
        );
        if (!usage) continue;

        const targetConnection =
          group.find(
            (connection) =>
              connection.id === activeConnectionId &&
              (connection.bucket || bucket) &&
              connectionHealth[connection.id] !== "error",
          ) ??
          group.find(
            (connection) =>
              connection.bucket && connectionHealth[connection.id] !== "error",
          ) ??
          group.find((connection) => connection.bucket);
        if (!targetConnection) continue;

        const targetBucket =
          targetConnection.bucket ||
          (targetConnection.id === activeConnectionId ? bucket : "");
        if (!targetBucket) continue;

        const quota = targetConnection.quota;
        const storageLimit = quota.storageGB * 1_000_000_000;
        if (storageLimit > 0 && usage.storageBytes + totalBytes > storageLimit) {
          continue;
        }
        if (quota.classA > 0 && usage.classA !== null && usage.classA >= quota.classA) {
          continue;
        }
        if (quota.classB > 0 && usage.classB !== null && usage.classB >= quota.classB) {
          continue;
        }

        const ratios = [
          storageLimit > 0 ? (usage.storageBytes / storageLimit) * 100 : 0,
          quota.classA > 0 && usage.classA !== null
            ? (usage.classA / quota.classA) * 100
            : 0,
          quota.classB > 0 && usage.classB !== null
            ? (usage.classB / quota.classB) * 100
            : 0,
        ];
        candidates.push({
          connection: targetConnection,
          bucket: targetBucket,
          worst: Math.max(...ratios),
        });
      }

      candidates.sort((left, right) => left.worst - right.worst);
      const target = candidates[0];
      return target ? { connection: target.connection, bucket: target.bucket } : null;
    },
    [
      activeConnectionId,
      bucket,
      connectionHealth,
      connections,
      routingStrategy,
      syncAllUsage,
      usageByConnection,
    ],
  );

  function logActivity(input: {
    type: import("./types").ActivityType;
    status?: "success" | "failed";
    connectionId: string;
    bucket: string;
    key?: string;
    size?: number;
    count?: number;
    error?: string;
  }) {
    void api.activity.record(input).catch(() => {
      // Activity history must never block the primary operation.
    });
  }

  const performUpload = useCallback(
    async (pending: PendingUpload, policy: UploadConflictPolicy) => {
      const { target, targetPrefix } = pending;
      const targetBucket = target.bucket;
      const resolved: UploadCandidate[] = [];

      for (const candidate of pending.candidates) {
        const dir = parentOf(candidate.path);
        const name = baseOf(candidate.path);
        const existing = pending.existing.get(dir) ?? new Set<string>();
        pending.existing.set(dir, existing);
        const conflict = existing.has(name);

        if (conflict && policy === "skip") continue;

        let nextName = name;
        if (conflict && policy === "rename") {
          const dot = name.lastIndexOf(".");
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const extension = dot > 0 ? name.slice(dot) : "";
          let index = 1;
          do {
            nextName = `${stem} (${index})${extension}`;
            index += 1;
          } while (existing.has(nextName));
        }

        existing.add(nextName);
        resolved.push({
          file: candidate.file,
          path: `${dir}${nextName}`,
        });
      }

      if (policy === "skip" && pending.conflicts.length > 0) {
        notify(t("已跳过 {count} 个同名文件。", { count: pending.conflicts.length }), "warning");
      }
      if (policy === "rename" && pending.conflicts.length > 0) {
        notify(t("已重命名 {count} 个同名文件。", { count: pending.conflicts.length }), "success");
      }

      for (const candidate of resolved) {
        const key = `${targetPrefix}${candidate.path}`;
        const activeKey = `${target.connection.id}:${targetBucket}:${key}`;
        if (activeKeys.current.has(activeKey)) {
          notify(t("{name} 正在上传，已跳过重复选择。", { name: candidate.path }), "warning");
          continue;
        }
        activeKeys.current.add(activeKey);

        const file = candidate.file;
        const contentType = file.type || "application/octet-stream";
        const id = crypto.randomUUID();
        const multipart = isMultipartFile(file);
        const controller = new AbortController();
        controllers.current.set(id, controller);

        setUploads((current) => [
          {
            id,
            name: candidate.path,
            key,
            progress: 0,
            startedAt: Date.now(),
            size: file.size,
            bucket: targetBucket,
            connectionId: target.connection.id,
            prefix: targetPrefix,
            file,
            status: "uploading",
            mode: multipart ? "multipart" : "single",
            detail: multipart ? t("准备分片…") : undefined,
          },
          ...current,
        ]);

        try {
          const result = await uploadFile({
            bucket: targetBucket,
            key,
            file,
            contentType,
            connectionId: target.connection.id,
            signal: controller.signal,
            onProgress: (progress, detail) => {
              setUploads((current) =>
                current.map((item) =>
                  item.id === id ? { ...item, progress, detail } : item,
                ),
              );
            },
          });

          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    progress: 1,
                    status: "done",
                    detail:
                      result.mode === "multipart"
                        ? result.resumedParts > 0
                          ? t("完成 · {parts} 片（恢复 {resumed} 片）", {
                              parts: result.parts,
                              resumed: result.resumedParts,
                            })
                          : t("完成 · {parts} 片", { parts: result.parts })
                        : undefined,
                  }
                : item,
            ),
          );
          logActivity({
            type: "upload",
            connectionId: target.connection.id,
            bucket: targetBucket,
            key,
            size: file.size,
          });
        } catch (cause) {
          const canceled = controller.signal.aborted;
          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: canceled ? "canceled" : "error",
                    error: canceled ? t("已取消") : messageOf(cause),
                  }
                : item,
            ),
          );
          if (!controller.signal.aborted) {
            logActivity({
              type: "upload",
              status: "failed",
              connectionId: target.connection.id,
              bucket: targetBucket,
              key,
              size: file.size,
              error: messageOf(cause),
            });
          }
        } finally {
          controllers.current.delete(id);
          activeKeys.current.delete(activeKey);
        }
      }

      const folders = new Set(pending.emptyDirs);
      for (const candidate of resolved) {
        for (const dir of folderAncestors(candidate.path)) folders.add(dir);
      }
      for (const dir of folders) {
        const key = `${targetPrefix}${dir}`;
        try {
          await api.createFolder(target.bucket, key, target.connection.id);
        } catch (cause) {
          notify(t("创建空文件夹失败：{message}", { message: messageOf(cause) }), "error");
        }
      }

      setResumableCount(countResumable());
      scheduleUploadRefresh();
    },
    [notify, refresh, t],
  );

  const uploadFiles = useCallback(
    async (input: UploadCandidate[], emptyDirs: string[] = []) => {
      const unique = new Map<string, UploadCandidate>();
      for (const candidate of input) {
        if (!candidate.path) continue;
        unique.set(candidate.path, candidate);
      }
      const candidates = [...unique.values()];
      if (candidates.length === 0 && emptyDirs.length === 0) return;

      const totalBytes = candidates.reduce((total, item) => total + item.file.size, 0);
      const target = await chooseUploadTarget(totalBytes);
      if (!target) {
        notify(
          routingStrategy === "headroom"
            ? t("没有余量足够的连接，先在用量与监控同步或调整额度。")
            : t("没有可用的桶。"),
        );
        return;
      }

      const targetPrefix =
        target.connection.id === activeConnectionId || target.bucket === bucket
          ? prefix
          : "";
      if (target.connection.id !== activeConnectionId) {
        notify(t("余量优先：上传到 {name}", { name: target.connection.name }), "info");
      }

      const existing = new Map<string, Set<string>>();
      const directories = new Set(candidates.map((candidate) => parentOf(candidate.path)));
      try {
        for (const dir of directories) {
          const listing = await api.objects(
            target.bucket,
            `${targetPrefix}${dir}`,
            undefined,
            target.connection.id,
            true,
          );
          existing.set(dir, new Set(listing.files.map((file) => file.name)));
        }
      } catch (cause) {
        notify(t("无法检查同名文件：{message}", { message: messageOf(cause) }), "error");
        return;
      }

      const conflicts = candidates
        .filter((candidate) => {
          const dir = parentOf(candidate.path);
          return existing.get(dir)?.has(baseOf(candidate.path));
        })
        .map((candidate) => candidate.path);

      const pending: PendingUpload = {
        candidates,
        emptyDirs,
        target,
        targetPrefix,
        existing,
        conflicts,
      };

      if (conflicts.length > 0) {
        setPendingUpload(pending);
        return;
      }

      await performUpload(pending, "overwrite");
    },
    [
      activeConnectionId,
      bucket,
      chooseUploadTarget,
      notify,
      performUpload,
      prefix,
      routingStrategy,
    ],
  );

  function cancelUpload(id: string) {
    controllers.current.get(id)?.abort();
  }

  async function retryUpload(upload: UploadItem) {
    if (!upload.file || !upload.bucket || !upload.connectionId) return;
    const controller = new AbortController();
    const activeKey = `${upload.connectionId}:${upload.bucket}:${upload.key}`;
    controllers.current.set(upload.id, controller);
    activeKeys.current.add(activeKey);
    setUploads((current) =>
      current.map((item) =>
        item.id === upload.id
          ? {
              ...item,
              progress: 0,
              startedAt: Date.now(),
              status: "uploading",
              error: undefined,
              detail: undefined,
            }
          : item,
      ),
    );

    try {
      const result = await uploadFile({
        bucket: upload.bucket,
        key: upload.key,
        file: upload.file,
        contentType: upload.file.type || "application/octet-stream",
        connectionId: upload.connectionId,
        signal: controller.signal,
        onProgress: (progress, detail) => {
          setUploads((current) =>
            current.map((item) =>
              item.id === upload.id ? { ...item, progress, detail } : item,
            ),
          );
        },
      });
      setUploads((current) =>
        current.map((item) =>
          item.id === upload.id
            ? {
                ...item,
                progress: 1,
                status: "done",
                detail:
                  result.mode === "multipart"
                    ? t("完成 · {parts} 片", { parts: result.parts })
                    : undefined,
              }
            : item,
        ),
      );
      scheduleUploadRefresh();
    } catch (cause) {
      const canceled = controller.signal.aborted;
      setUploads((current) =>
        current.map((item) =>
          item.id === upload.id
            ? {
                ...item,
                status: canceled ? "canceled" : "error",
                error: canceled ? t("已取消") : messageOf(cause),
              }
            : item,
        ),
      );
    } finally {
      controllers.current.delete(upload.id);
      activeKeys.current.delete(activeKey);
    }
  }

  async function logout() {
    if (locking) return;
    setLocking(true);
    try {
      await api.lockVault();
    } catch (cause) {
      setLocking(false);
      notify(messageOf(cause), "error");
      return;
    }

    const applyLock = () => {
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
      activeKeys.current.clear();
      setActiveConnection("");

      setVault((current) => (current ? { ...current, unlocked: false } : current));
      setConnections([]);
      setConnectionHealth({});
      setActiveConnectionId("");
      setBuckets([]);
      setBucket("");
      setListing(null);
      setUploads([]);
      setPreview(null);
      setPendingDelete(null);
      setSelected(new Set());
      setResumableCount(0);
      setUsageSettings(null);
      setUsageByConnection({});
      setUsageErrors({});
      setUsageLoading(false);
      clearPreviewCache();
      setView("objects");
    };

    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<unknown>;
      };
    };
    if (supportsViewTransition && !prefersReducedMotion) {
      document.documentElement.classList.add("auth-transition");
      try {
        const transition = doc.startViewTransition?.(() => {
          flushSync(applyLock);
        });
        if (!transition) applyLock();
        transition?.finished.finally(() => {
          document.documentElement.classList.remove("auth-transition");
        });
      } catch {
        document.documentElement.classList.remove("auth-transition");
        applyLock();
      }
    } else {
      applyLock();
    }
    setLocking(false);
  }

  async function enterApp(result: {
    vault: VaultStatus;
    connections: ConnectionInfo[];
  }) {
    setConnections(result.connections);
    setConnectionHealth({});
    setBootError(null);
    if (result.connections.length === 0 && !localStorage.getItem(ONBOARDING_KEY)) {
      setOnboardingActive(true);
    }

    try {
      const prefs = await api.preferences();
      setPreferences(prefs.preferences);
    } catch {
      // Preferences are optional; defaults are safe.
    }

    const saved = readSavedLocation();
    const initial =
      result.connections.find((item) => item.id === saved?.connectionId) ??
      result.connections[0];
    if (initial) {
      try {
        await activateConnection(
          initial,
          true,
          saved?.bucket,
          saved?.prefix ?? "",
        );
        if (saved?.view) setView(saved.view);
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
    }

    const applyUnlock = () => {
      flushSync(() => {
        setVault(result.vault);
        setBooting(false);
        setBootError(null);
      });
      initialBucketExpanded.current = true;
    };

    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<unknown>;
      };
    };
    if (supportsViewTransition && !prefersReducedMotion) {
      document.documentElement.classList.add("auth-transition");
      try {
        const transition = doc.startViewTransition?.(applyUnlock);
        if (!transition) applyUnlock();
        transition?.finished.finally(() => {
          document.documentElement.classList.remove("auth-transition");
        });
      } catch {
        document.documentElement.classList.remove("auth-transition");
        applyUnlock();
      }
    } else {
      applyUnlock();
    }
  }

  async function finishOnboarding() {
    localStorage.setItem(ONBOARDING_KEY, "1");
    try {
      const result = await api.connections();
      setConnections(result.connections);
      const first = result.connections[0];
      if (first) await activateConnection(first);
    } catch {
      // The main screen will retry on next boot.
    }
    setOnboardingActive(false);
  }

  function openOverview() {
    setView("objects");
    setBucket("");
    setPrefix("");
    setQuery("");
    setListing(null);
    setSelected(new Set());
    setPreview(null);
    setDetailsFile(null);
  }

  function navigateFromPalette(page: PalettePage) {
    if (page === "overview") {
      openOverview();
      return;
    }
    setView(page);
  }

  function changeBucket(nextBucket: string) {
    if (activeConnectionId) {
      setExpandedConnections((current) => new Set(current).add(activeConnectionId));
    }
    if (nextBucket === bucket) {
      // Already inside this bucket: keep the current view untouched.
      if (view !== "objects") setView("objects");
      return;
    }

    setView("objects");
    setBucket(nextBucket);
    setPrefix("");
    setQuery("");
    setListing(null);
    setPreview(null);
    setDetailsFile(null);
    setPendingDelete(null);
    setPendingFolderDelete(null);
    setSelected(new Set());
  }

  function goToCrumb(index: number) {
    const segments = prefix.split("/").filter(Boolean);
    const next =
      index < 0
        ? ""
        : segments
            .slice(0, index + 1)
            .map((segment) => `${segment}/`)
            .join("");

    if (next === prefix) {
      refresh();
      return;
    }

    setPrefix(next);
    setQuery("");
    setSelected(new Set());
  }

  useEffect(() => {
    const node = loadMoreRef.current;
    if (!node || !listing?.nextToken || loadingMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing?.nextToken, loadingMore, bucket, prefix]);

  function openFolder(folderPrefix: string) {
    if (folderPrefix === prefix) {
      refresh();
      return;
    }

    setPrefix(folderPrefix);
    setQuery("");
    setSelected(new Set());
  }

  async function loadMore() {
    if (!listing?.nextToken || loadingMore || !bucket) return;

    setLoadingMore(true);
    try {
      const next = await api.objects(
        bucket,
        prefix,
        listing.nextToken,
        activeConnectionId,
      );
      setListing((current) =>
        current
          ? {
              ...next,
              folders: [...current.folders, ...next.folders],
              files: [...current.files, ...next.files],
            }
          : next,
      );
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setLoadingMore(false);
    }
  }

  async function downloadFile(file: FileEntry) {
    try {
      const { url } = await api.presignDownload(bucket, file.key, true);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      if (activeConnectionId) {
        logActivity({
          type: "download",
          connectionId: activeConnectionId,
          bucket,
          key: file.key,
          size: file.size,
        });
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  function downloadFiles(files: FileEntry[], zipPrefix: string) {
    if (!bucket || files.length === 0) return;
    if (files.length === 1) {
      void downloadFile(files[0]);
      return;
    }
    if (files.length > 100) {
      notify(t("一次最多打包 100 个文件。"), "warning");
      return;
    }
    void startArchive(bucket, files, zipPrefix);
  }

  function downloadSelected() {
    if (!bucket || selected.size === 0) return;
    downloadFiles(
      (listing?.files ?? []).filter((file) => selected.has(file.key)),
      prefix,
    );
  }

  async function startArchive(targetBucket: string, files: FileEntry[], zipPrefix = prefix) {
    if (archiveJob?.status === "running") {
      notify(t("正在打包，请等待完成。"), "warning");
      return;
    }
    const controller = new AbortController();
    archiveController.current = controller;
    setArchiveJob({ count: files.length, bytes: 0, status: "running" });

    const params = new URLSearchParams();
    for (const file of files) params.append("key", file.key);
    if (zipPrefix) params.set("prefix", zipPrefix);
    if (activeConnectionId) params.set("connection", activeConnectionId);

    try {
      const response = await fetch(
        `/api/buckets/${encodeURIComponent(targetBucket)}/archive?${params.toString()}`,
        { signal: controller.signal },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error || `HTTP ${response.status}`);
      }
      const reader = response.body?.getReader();
      const chunks: BlobPart[] = [];
      let bytes = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            bytes += value.byteLength;
            setArchiveJob((current) => (current ? { ...current, bytes } : current));
          }
        }
      }
      const blob = new Blob(chunks, { type: "application/zip" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${targetBucket}${prefix ? `-${prefix.replace(/\/+$/, "").split("/").pop()}` : ""}.zip`;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
      setArchiveJob(null);
      if (activeConnectionId) {
        logActivity({
          type: "archive",
          connectionId: activeConnectionId,
          bucket: targetBucket,
          size: bytes,
          count: files.length,
        });
      }
      notify(t("已打包 {count} 个文件", { count: files.length }), "success");
    } catch (cause) {
      if (controller.signal.aborted) {
        setArchiveJob(null);
        notify(t("已取消打包。"), "info");
      } else {
        const message = messageOf(cause);
        setArchiveJob({ count: files.length, bytes: 0, status: "error", error: message });
        notify(message, "error");
      }
    } finally {
      if (archiveController.current === controller) archiveController.current = null;
    }
  }

  function cancelArchive() {
    archiveController.current?.abort();
  }

  function stopGlobalSearch() {
    globalSearchAbort.current?.abort();
    globalSearchAbort.current = null;
    setGlobalSearch((current) =>
      current ? { ...current, running: false } : current,
    );
  }

  function exitGlobalSearch() {
    stopGlobalSearch();
    setGlobalSearch(null);
    setSearchSelected(new Set());
    setGlobalSearchConfirm(false);
  }

  function cachedSearch(key: string): GlobalSearchState | null {
    const hit = searchCache.current.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > SEARCH_CACHE_TTL) {
      searchCache.current.delete(key);
      return null;
    }
    return hit.state;
  }

  async function startPrefixSearch() {
    const q = query.trim();
    if (!q || !bucket) return;

    const key = `${activeConnectionId}:${bucket}:${prefix}:${q}:prefix`;
    globalSearchAbort.current?.abort();
    const hit = cachedSearch(key);
    if (hit) {
      setGlobalSearch({ ...hit, running: false });
      return;
    }

    const controller = new AbortController();
    globalSearchAbort.current = controller;
    setSearchSelected(new Set());
    setGlobalSearch({
      query: q,
      results: [],
      scanned: 0,
      pages: 0,
      running: true,
      complete: false,
      mode: "prefix",
    });

    try {
      // A prefix search is a single ListObjectsV2 with Prefix, one Class A op.
      const page = await api.searchObjects(
        bucket,
        q,
        undefined,
        activeConnectionId,
        controller.signal,
        prefix,
      );
      if (controller.signal.aborted) return;
      const next: GlobalSearchState = {
        query: q,
        results: page.files,
        scanned: page.scanned,
        pages: 1,
        running: false,
        complete: true,
        mode: "prefix",
        limited: Boolean(page.nextToken),
      };
      setGlobalSearch(next);
      searchCache.current.set(key, { state: next, at: Date.now() });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGlobalSearch((current) =>
          current ? { ...current, running: false, error: messageOf(cause) } : current,
        );
      }
    } finally {
      if (globalSearchAbort.current === controller) {
        globalSearchAbort.current = null;
      }
    }
  }

  function updateSearchMaxPages(pages: number) {
    setSearchMaxPages(pages);
    localStorage.setItem("linkr2:search-max-pages", String(pages));
  }

  async function startGlobalSearch() {
    const q = query.trim();
    if (!q || !bucket) return;

    setGlobalSearchConfirm(false);
    const key = `${activeConnectionId}:${bucket}:${q}:bucket`;
    globalSearchAbort.current?.abort();
    const hit = cachedSearch(key);
    if (hit) {
      setGlobalSearch({ ...hit, running: false });
      return;
    }

    const controller = new AbortController();
    globalSearchAbort.current = controller;
    setSearchSelected(new Set());
    setGlobalSearch({
      query: q,
      results: [],
      scanned: 0,
      pages: 0,
      running: true,
      complete: false,
      mode: "bucket",
    });

    let token: string | undefined;
    const results: FileEntry[] = [];
    let scanned = 0;
    let pages = 0;
    try {
      while (!controller.signal.aborted) {
        if (pages >= searchMaxPages) {
          const next: GlobalSearchState = {
            query: q,
            results: [...results],
            scanned,
            pages,
            running: false,
            complete: true,
            mode: "bucket",
            limited: true,
          };
          setGlobalSearch(next);
          searchCache.current.set(key, { state: next, at: Date.now() });
          return;
        }
        const page = await api.searchObjects(
          bucket,
          q,
          token,
          activeConnectionId,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        results.push(...page.files);
        scanned += page.scanned;
        pages += 1;
        setGlobalSearch({
          query: q,
          results: [...results],
          scanned,
          pages,
          running: Boolean(page.nextToken),
          complete: !page.nextToken,
          mode: "bucket",
        });
        if (!page.nextToken) {
          const next: GlobalSearchState = {
            query: q,
            results: [...results],
            scanned,
            pages,
            running: false,
            complete: true,
            mode: "bucket",
          };
          searchCache.current.set(key, { state: next, at: Date.now() });
          return;
        }
        token = page.nextToken;
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGlobalSearch((current) =>
          current ? { ...current, running: false, error: messageOf(cause) } : current,
        );
      }
    } finally {
      if (globalSearchAbort.current === controller) {
        globalSearchAbort.current = null;
      }
    }
  }

  function openShare(files: FileEntry[]) {
    if (files.length === 0) return;
    setShareTargets(files);
  }

  async function holdDeleteIndicator(startedAt: number) {
    const remaining = 1000 - (performance.now() - startedAt);
    if (remaining > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, remaining));
    }
  }

  async function holdAction(startedAt: number, minimum: number) {
    const remaining = minimum - (performance.now() - startedAt);
    if (remaining > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, remaining));
    }
  }

  async function confirmDelete() {
    if (!pendingDelete || !bucket) return;

    const deletedKey = pendingDelete.key;
    const startedAt = performance.now();
    setDeleting(true);
    try {
      await api.deleteObject(bucket, deletedKey);
      await holdDeleteIndicator(startedAt);
      if (activeConnectionId) logActivity({ type: "delete", connectionId: activeConnectionId, bucket, key: deletedKey });
      notify(t("已删除 {name}", { name: pendingDelete.name }), "success");
      setPendingDelete(null);
      setSelected((current) => {
        const next = new Set(current);
        next.delete(deletedKey);
        return next;
      });
      patchListing((listing) => ({
        ...listing,
        files: listing.files.filter((file) => file.key !== deletedKey),
      }));
      patchSearchResults((results) => results.filter((file) => file.key !== deletedKey));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      notify(message, "error");
    } finally {
      setDeleting(false);
    }
  }

  function toggleSelected(key: string, isSelected: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (isSelected) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleAllSelected(isSelected: boolean, keys: string[]) {
    setSelected((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (isSelected) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  function openFolderDialog() {
    setActionError(null);
    setFolderOpen(true);
  }

  async function handleCreateFolder(value: string) {
    if (!bucket) return;

    const name = value
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean)
      .join("/");

    if (!name) {
      setActionError(t("文件夹名不能为空。"));
      return;
    }
    if (name.split("/").some((segment) => segment === "..")) {
      setActionError(t("文件夹名不能包含 ..。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.createFolder(bucket, `${prefix}${name}/`);
      if (activeConnectionId) logActivity({ type: "mkdir", connectionId: activeConnectionId, bucket, key: `${prefix}${name}/` });
      setFolderOpen(false);
      notify(t("已创建文件夹 {name}/", { name }), "success");
      patchListing((listing) => {
        const entry: FolderEntry = { prefix: `${prefix}${name}/`, name: `${name}/` };
        return {
          ...listing,
          folders: [...listing.folders.filter((item) => item.prefix !== entry.prefix), entry].sort(
            (left, right) => left.name.localeCompare(right.name),
          ),
        };
      });
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openMove(file: FileEntry) {
    setActionError(null);
    setMoveBucket(bucket);
    setMoveTarget(file);
  }

  async function handleMove(value: string) {
    if (!bucket || !moveTarget) return;

    const target = value.trim();
    if (!target) {
      setActionError(t("目标 key 不能为空。"));
      return;
    }
    const targetBucketName = moveBucket || bucket;
    if (targetBucketName === bucket && target === moveTarget.key) {
      setActionError(t("目标 key 和原 key 相同。"));
      return;
    }
    if (target.startsWith("/") || target.endsWith("/")) {
      setActionError(t("目标 key 不能以 / 开头或结尾。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.copyObject(bucket, moveTarget.key, target, true, targetBucketName);
      if (activeConnectionId) {
        logActivity({
          type: "move",
          connectionId: activeConnectionId,
          bucket: targetBucketName,
          key: target,
          size: moveTarget.size,
        });
      }
      await holdAction(startedAt, 700);
      notify(t("已移动 {name}", { name: moveTarget.name }), "success");
      setSelected((current) => {
        const next = new Set(current);
        next.delete(moveTarget.key);
        return next;
      });
      setMoveTarget(null);
      if (targetBucketName !== bucket) listingCache.current.clear();
      patchListing((listing) => {
        const files = listing.files.filter((file) => file.key !== moveTarget.key);
        const direct =
          targetBucketName === bucket &&
          target.startsWith(prefix) &&
          !target.slice(prefix.length).includes("/");
        const next = direct
          ? [...files.filter((file) => file.key !== target), fileEntryFor(target, moveTarget.size)]
          : files;
        return { ...listing, files: next.sort((left, right) => left.name.localeCompare(right.name)) };
      });
      patchSearchResults((results) => results.filter((file) => file.key !== moveTarget.key));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openCopy(file: FileEntry) {
    setActionError(null);
    setCopyBucket(bucket);
    setCopyTarget(file);
  }

  async function handleCopy(value: string) {
    if (!bucket || !copyTarget) return;

    const target = value.trim();
    if (!target) {
      setActionError(t("目标 key 不能为空。"));
      return;
    }
    const copyBucketName = copyBucket || bucket;
    if (copyBucketName === bucket && target === copyTarget.key) {
      setActionError(t("目标 key 和原 key 相同。"));
      return;
    }
    if (target.startsWith("/") || target.endsWith("/")) {
      setActionError(t("目标 key 不能以 / 开头或结尾。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.copyObject(bucket, copyTarget.key, target, false, copyBucketName);
      if (activeConnectionId) {
        logActivity({
          type: "copy",
          connectionId: activeConnectionId,
          bucket: copyBucketName,
          key: target,
          size: copyTarget.size,
        });
      }
      await holdAction(startedAt, 600);
      notify(t("已复制到 {target}", { target }), "success");
      setCopyTarget(null);
      if (copyBucketName !== bucket) listingCache.current.clear();
      patchListing((listing) => {
        if (copyBucketName !== bucket) return listing;
        const direct = target.startsWith(prefix) && !target.slice(prefix.length).includes("/");
        if (!direct) return listing;
        const next = [
          ...listing.files.filter((file) => file.key !== target),
          fileEntryFor(target, copyTarget.size),
        ];
        return { ...listing, files: next.sort((left, right) => left.name.localeCompare(right.name)) };
      });
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openBatchDelete() {
    if (selected.size === 0) return;
    setBatchKeys([...selected]);
    setBatchDeleteOpen(true);
  }

  function searchSelectedFiles(): FileEntry[] {
    const results = globalSearch?.results ?? [];
    return results.filter((file) => searchSelected.has(file.key));
  }

  function toggleSearchSelected(key: string, isSelected: boolean) {
    setSearchSelected((current) => {
      const next = new Set(current);
      if (isSelected) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleAllSearchSelected(isSelected: boolean) {
    setSearchSelected(
      isSelected
        ? new Set((globalSearch?.results ?? []).map((file) => file.key))
        : new Set(),
    );
  }

  function deleteSearchSelected() {
    const keys = searchSelectedFiles().map((file) => file.key);
    if (keys.length === 0) return;
    setBatchKeys(keys);
    setBatchDeleteOpen(true);
  }

  async function confirmBatchDelete() {
    if (!bucket || batchKeys.length === 0) return;

    const keys = [...batchKeys];
    const startedAt = performance.now();
    setBatchDeleting(true);
    try {
      const result = await api.deleteObjects(bucket, keys);
      const failed = new Set(
        result.errors.flatMap((error) => (error.key ? [error.key] : [])),
      );
      setSelected(failed);
      if (activeConnectionId) {
        for (const key of result.deleted) {
          logActivity({ type: "delete", connectionId: activeConnectionId, bucket, key });
        }
      }
      await holdDeleteIndicator(startedAt);

      if (result.errors.length > 0) {
        notify(t("已删除 {count} 个，{failed} 个失败。", {
          count: result.deleted.length,
          failed: result.errors.length,
        }), "warning");
      } else {
        notify(t("已删除 {count} 个文件。", { count: result.deleted.length }), "success");
      }

      setBatchDeleteOpen(false);
      const removed = new Set(result.deleted);
      setSearchSelected(new Set());
      patchListing((listing) => ({
        ...listing,
        files: listing.files.filter((file) => !removed.has(file.key)),
      }));
      patchSearchResults((results) => results.filter((file) => !removed.has(file.key)));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      notify(message, "error");
    } finally {
      setBatchDeleting(false);
    }
  }

  async function confirmFolderDelete() {
    if (!bucket || !pendingFolderDelete) return;

    const startedAt = performance.now();
    setFolderDeleting(true);
    try {
      const inside = await api.objects(bucket, pendingFolderDelete.prefix);
      if (inside.folders.length > 0 || inside.files.length > 0) {
        await holdDeleteIndicator(startedAt);
        setFolderDeleteError(t("文件夹不是空的，先删除里面的文件。"));
        return;
      }

      const result = await api.deleteObjects(bucket, [pendingFolderDelete.prefix]);
      await holdDeleteIndicator(startedAt);
      if (result.errors.length > 0) {
        setFolderDeleteError(t("删除文件夹失败，详情见服务端日志。"));
        return;
      }
      notify(t("已删除文件夹 {name}/", { name: pendingFolderDelete.name }), "success");
      const removedPrefix = pendingFolderDelete.prefix;
      setPendingFolderDelete(null);
      patchListing((listing) => ({
        ...listing,
        folders: listing.folders.filter((folder) => folder.prefix !== removedPrefix),
      }));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setFolderDeleteError(message);
    } finally {
      setFolderDeleting(false);
    }
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void uploadFiles(files.map((file) => ({ file, path: file.name })));
  }

  function handleFolderInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const candidates = files.map((file) => ({
      file,
      path:
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name,
    }));
    void uploadFiles(candidates);
  }

  async function handleZipInput(event: ChangeEvent<HTMLInputElement>) {
    const archive = event.target.files?.[0];
    event.target.value = "";
    if (!archive) return;
    if (archive.size > 200 * 1024 * 1024) {
      notify(t("ZIP 超过 200 MB，暂不导入。"), "warning");
      return;
    }

    try {
      const { unzipSync } = await import("fflate");
      const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
      const root =
        archive.name.replace(/\.zip$/i, "").replace(/[\\/]+/g, "-").trim() ||
        "import";
      const candidates: UploadCandidate[] = [];
      const emptyDirs: string[] = [];
      let total = 0;

      for (const [rawPath, data] of Object.entries(entries)) {
        const clean = rawPath.replace(/^\/+/, "");
        if (!clean || clean.split("/").includes("..")) continue;
        total += data.byteLength;
        if (total > 512 * 1024 * 1024) {
          notify(t("ZIP 解压后超过 512 MB，暂不导入。"), "warning");
          return;
        }
        if (clean.endsWith("/")) {
          emptyDirs.push(`${root}/${clean}`);
          continue;
        }
        const parts = clean.split("/");
        const name = parts.pop() ?? clean;
        const dir = parts.length > 0 ? `${parts.join("/")}/` : "";
        candidates.push({
          file: new File([data], name, { type: "application/octet-stream" }),
          path: `${root}/${dir}${name}`,
        });
      }

      if (candidates.length === 0 && emptyDirs.length === 0) {
        notify(t("这个 ZIP 里没有文件。"), "warning");
        return;
      }
      notify(t("正在导入 {name}…", { name: archive.name }), "info");
      await uploadFiles(candidates, emptyDirs);
    } catch (cause) {
      notify(t("ZIP 导入失败：{message}", { message: messageOf(cause) }), "error");
    }
  }


  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }

  function handleDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  const paletteBuckets = useMemo(
    () =>
      Object.entries(bucketsByConnection).flatMap(([connectionId, list]) => {
        const connection = connections.find((item) => item.id === connectionId);
        return list.map((bucket) => ({
          name: bucket.name,
          connectionId,
          connectionName: connection?.name ?? connectionId,
        }));
      }),
    [bucketsByConnection, connections],
  );

  async function changeConnection(connection: ConnectionInfo) {
    if (connection.id === activeConnectionId) {
      setView("objects");
      return;
    }
    try {
      await activateConnection(connection);
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  async function loadConnectionBuckets(
    connection: ConnectionInfo,
    force = false,
  ): Promise<BucketInfo[]> {
    const cached = bucketsByConnection[connection.id];
    if (cached && !force) return cached;
    if (connection.bucket) {
      const list: BucketInfo[] = [{ name: connection.bucket }];
      setBucketsByConnection((current) => ({ ...current, [connection.id]: list }));
      return list;
    }
    setLoadingBuckets((current) => new Set(current).add(connection.id));
    try {
      const result = await api.buckets(connection.id);
      setBucketsByConnection((current) => ({ ...current, [connection.id]: result.buckets }));
      setConnectionErrors((current) => {
        if (!(connection.id in current)) return current;
        const next = { ...current };
        delete next[connection.id];
        return next;
      });
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      return result.buckets;
    } catch (cause) {
      setConnectionErrors((current) => ({
        ...current,
        [connection.id]: messageOf(cause),
      }));
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      throw cause;
    } finally {
      setLoadingBuckets((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
    }
  }

  async function retryConnection(connection: ConnectionInfo) {
    try {
      await loadConnectionBuckets(connection, true);
      setExpandedConnections((current) => new Set(current).add(connection.id));
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  async function toggleConnectionGroup(connection: ConnectionInfo) {
    const open = expandedConnections.has(connection.id);
    if (open) {
      setExpandedConnections((current) => {
        const next = new Set(current);
        next.delete(connection.id);
        return next;
      });
      return;
    }
    setExpandedConnections((current) => new Set(current).add(connection.id));
    if (!bucketsByConnection[connection.id]) {
      try {
        await loadConnectionBuckets(connection);
      } catch {
        // The error is shown inline under the connection, not as a toast.
      }
    }
  }

  async function handleBucketCreated(connection: ConnectionInfo, name: string) {
    setBucketsByConnection((current) => ({
      ...current,
      [connection.id]: [...(current[connection.id] ?? []), { name }],
    }));
    if (connection.id === activeConnectionId) {
      setBuckets((current) => [...current, { name }]);
    }
    setExpandedConnections((current) => new Set(current).add(connection.id));
    notify(t("已创建存储桶 {name}", { name }), "success");
    await openBucketEntry(connection, name);
  }

  function handleBatchTransferDone(
    result: BatchTransferResult,
    targetBucket: string,
    targetPrefix: string,
  ) {
    const removed = new Set(result.copied.map((item) => item.from));
    const moved = batchTransfer?.mode === "move";
    listingCache.current.clear();
    patchListing((listing) => {
      let files = listing.files;
      if (moved) files = files.filter((file) => !removed.has(file.key));
      if (targetBucket === bucket && targetPrefix === prefix) {
        const existing = new Set(files.map((file) => file.key));
        const additions = result.copied
          .filter((item) => item.to.startsWith(prefix))
          .filter((item) => !item.to.slice(prefix.length).includes("/"))
          .filter((item) => !existing.has(item.to))
          .map((item) => fileEntryFor(item.to, 0));
        files = [...files, ...additions];
      }
      return { ...listing, files: [...files].sort((left, right) => left.name.localeCompare(right.name)) };
    });
    if (moved) {
      patchSearchResults((results) => results.filter((file) => !removed.has(file.key)));
    }
    setSelected(new Set());
    const failed = result.failed.length + result.deleteFailed;
    if (failed > 0) {
      notify(
        t(
          moved
            ? "已移动 {done} 个，{failed} 个失败。"
            : "已复制 {done} 个，{failed} 个失败。",
          { done: result.copied.length, failed },
        ),
        "warning",
      );
    } else {
      notify(
        t(moved ? "已移动 {count} 个文件。" : "已复制 {count} 个文件。", {
          count: result.copied.length,
        }),
        "success",
      );
    }
  }

  async function confirmBucketDelete() {
    if (!pendingBucketDelete || bucketDeleting) return;
    const { connection, name } = pendingBucketDelete;
    setBucketDeleting(true);
    try {
      await api.deleteBucket(name, connection.id);
      setBucketsByConnection((current) => ({
        ...current,
        [connection.id]: (current[connection.id] ?? []).filter((item) => item.name !== name),
      }));
      if (connection.id === activeConnectionId) {
        setBuckets((current) => current.filter((item) => item.name !== name));
        if (bucket === name) openOverview();
      }
      notify(t("已删除存储桶 {name}", { name }), "success");
      setPendingBucketDelete(null);
      setBucketDeleteInput("");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBucketDeleting(false);
    }
  }

  async function openBucketEntry(connection: ConnectionInfo, name: string) {
    if (connection.id !== activeConnectionId) {
      try {
        await activateConnection(connection, true, name);
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
      return;
    }
    changeBucket(name);
  }

  async function handleConnectionSaved(connection: ConnectionInfo) {
    setConnectionOpen(false);
    setEditingConnection(null);
    try {
      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      // Editing a connection can change its endpoint, so its bucket list is stale.
      setBucketsByConnection((current) => {
        const next = { ...current };
        delete next[connection.id];
        return next;
      });
      if (result.connections.length === 1 || connection.id === activeConnectionId) {
        await activateConnection(connection);
      } else {
        setConnectionHealth((current) => ({ ...current, [connection.id]: "unknown" }));
        setExpandedConnections((current) => new Set(current).add(connection.id));
        try {
          const fresh = await api.buckets(connection.id);
          setBucketsByConnection((current) => ({
            ...current,
            [connection.id]: fresh.buckets,
          }));
        } catch {
          // The health check below already reports an unusable connection.
        }
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  function handleUsageSaved(connection: ConnectionInfo) {
    void (async () => {
      try {
        const result = await api.connections();
        setConnections(result.connections);
        const updated =
          result.connections.find((item) => item.id === connection.id) ?? connection;
        setUsageSettings((current) =>
          current?.id === connection.id ? updated : current,
        );

        const accountConnections = result.connections.filter(
          (item) => item.accountKey === updated.accountKey,
        );
        const accountIds = new Set(accountConnections.map((item) => item.id));
        const syncTarget =
          accountConnections.find((item) => item.id === updated.id && item.bucket) ??
          accountConnections.find((item) => item.bucket) ??
          updated;
        setUsageByConnection((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });

        const usage = await syncConnectionUsage(syncTarget, true);
        setUsageByConnection((current) => {
          const next = { ...current };
          for (const id of accountIds) next[id] = usage;
          return next;
        });
        setUsageErrors((current) => {
          const next = { ...current };
          for (const id of accountIds) delete next[id];
          return next;
        });
      } catch (cause) {
        notify(messageOf(cause), "error");
      }
    })();
  }

  async function testConnection(connection: ConnectionInfo) {
    setConnectionHealth((current) => ({ ...current, [connection.id]: "testing" }));
    try {
      const result = await api.testConnection(connection.id);
      setConnectionHealth((current) => ({ ...current, [connection.id]: "ok" }));
      notify(t("连接正常 · {count} 个桶", { count: result.buckets.length }), "success");
    } catch (cause) {
      setConnectionHealth((current) => ({ ...current, [connection.id]: "error" }));
      notify(messageOf(cause), "error");
    }
  }

  async function confirmConnectionDelete() {
    if (!pendingConnectionDelete) return;
    const target = pendingConnectionDelete;
    const startedAt = performance.now();
    setConnectionDeleting(true);
    try {
      await api.deleteConnection(target.id);
      try {
        const prefs = await api.preferences();
        setPreferences(prefs.preferences);
      } catch {
        // Preferences are optional for boot; defaults are safe.
      }

      const result = await api.connections();
      setConnections(result.connections);
      setConnectionHealth((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      await holdDeleteIndicator(startedAt);
      setPendingConnectionDelete(null);
      setBucketsByConnection((current) => {
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setExpandedConnections((current) => {
        const next = new Set(current);
        next.delete(target.id);
        return next;
      });

      if (target.id === activeConnectionId) {
        const next = result.connections[0];
        if (next) {
          await activateConnection(next);
        } else {
          setActiveConnection("");
          setActiveConnectionId("");
          setBuckets([]);
          setBucket("");
          setListing(null);
          setSelected(new Set());
        }
      }
      notify(t("已删除连接 {name}", { name: target.name }), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setConnectionDeleting(false);
    }
  }

  async function handleDroppedEntries(entries: FsEntry[]) {
    try {
      const result = await collectDroppedEntries(entries);
      await uploadFiles(result.candidates, result.emptyDirs);
    } catch (cause) {
      notify(t("读取拖入的文件夹失败：{message}", { message: messageOf(cause) }), "error");
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);

    const entries = Array.from(event.dataTransfer.items)
      .map((item) =>
        (
          item as unknown as {
            webkitGetAsEntry?: () => FsEntry | null;
          }
        ).webkitGetAsEntry?.(),
      )
      .filter((entry): entry is FsEntry => Boolean(entry));

    if (entries.length > 0) {
      void handleDroppedEntries(entries);
      return;
    }

    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void uploadFiles(files.map((file) => ({ file, path: file.name })));
    }
  }

  function resolvePendingUpload(policy: UploadConflictPolicy) {
    const pending = pendingUpload;
    if (!pending) return;
    setPendingUpload(null);
    void performUpload(pending, policy);
  }

  if (booting) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background">
        <Brand />
        <span className="text-sm text-muted-foreground">{t("加载中…")}</span>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-muted p-6">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
          <h1 className="text-base font-medium">{t("连接失败")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{bootError}</p>
          <Button className="mt-4 w-full" onClick={() => void bootstrap()}>
            {t("重试")}
          </Button>
        </div>
      </div>
    );
  }

  if (!vault) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">
        {t("加载中…")}
      </div>
    );
  }

  if (!vault.initialized || !vault.unlocked) {
    return <VaultGate status={vault} onUnlocked={(result) => enterApp(result)} />;
  }

  if (onboardingActive) {
    return (
      <div>
        <Onboarding
          connections={connections}
          onAddConnection={() => {
            setEditingConnection(null);
            setConnectionOpen(true);
          }}
          onComplete={() => void finishOnboarding()}
        />
        <ConnectionDialog
          open={connectionOpen}
          connection={editingConnection}
          onClose={() => {
            setConnectionOpen(false);
            setEditingConnection(null);
          }}
          onSaved={(connection) => void handleConnectionSaved(connection)}
        />
      </div>
    );
  }

  if (connections.length === 0) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-muted p-6">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
          <h1 className="text-base font-medium">{t("连接 R2")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("添加第一个连接。")}</p>
          <Button
            className="mt-4 w-full"
            onClick={() => {
              setEditingConnection(null);
              setConnectionOpen(true);
            }}
          >
            {t("添加连接")}
          </Button>
        </div>
        <ConnectionDialog
          open={connectionOpen}
          connection={editingConnection}
          onClose={() => {
            setConnectionOpen(false);
            setEditingConnection(null);
          }}
          onSaved={(connection) => void handleConnectionSaved(connection)}
        />
        <ShareDialog
        open={shareTargets !== null}
        files={shareTargets ?? []}
        bucket={bucket}
        onClose={() => setShareTargets(null)}
      />
      <Toaster theme={theme} position="bottom-right" />
      </div>
    );
  }

  const segments = prefix.split("/").filter(Boolean);
  const visibleUploads = uploads.filter(
    (upload) =>
      upload.connectionId === activeConnectionId &&
      upload.bucket === bucket &&
      upload.prefix === prefix &&
      !(
        upload.status === "done" &&
        listing?.files.some((file) => file.key === upload.key)
      ),
  );

  return (
    <div
      className={cn(
        "flex h-dvh overflow-hidden bg-background text-foreground",
        locking && "pointer-events-none",
      )}
    >
      <aside className="hidden h-dvh w-60 shrink-0 flex-col overflow-hidden border-r border-border bg-muted/30 p-3 md:flex">
        <div className="app-scroll min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          <Brand className="px-2 pt-1" />

          <div className="space-y-1">
            <div className="relative flex h-7 items-center px-2">
              <p className="text-xs text-muted-foreground">{t("工作区")}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-current={view === "objects" && !bucket ? "page" : undefined}
              className={cn(
                "w-full justify-start gap-2",
                view === "objects" && !bucket
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              onClick={openOverview}
            >
              <LayoutDashboard />
              {t("Overview")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-current={view === "usage" ? "page" : undefined}
              className={cn(
                "w-full justify-start gap-2",
                view === "usage"
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              onClick={() => setView("usage")}
            >
              <Gauge />
              {t("用量与监控")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-current={view === "preferences" ? "page" : undefined}
              className={cn(
                "w-full justify-start gap-2",
                view === "preferences"
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground",
              )}
              onClick={() => setView("preferences")}
            >
              <Settings2 />
              {t("偏好设置")}
            </Button>
          </div>

          <div className="space-y-1">
            <div className="relative flex h-7 items-center px-2">
              <p className="text-xs text-muted-foreground">{t("连接")}</p>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="absolute top-1/2 right-1 -translate-y-1/2"
                onClick={() => {
                  setEditingConnection(null);
                  setConnectionOpen(true);
                }}
                aria-label={t("添加连接")}
              >
                <Plus />
              </Button>
            </div>
            {connections.map((connection) => {
              const health = connectionHealth[connection.id] ?? "unknown";
              const expanded = expandedConnections.has(connection.id);
              const connectionBuckets = bucketsByConnection[connection.id];
              return (
                <div key={connection.id}>
                  <div className="relative">
                    <Button
                      type="button"
                      variant="ghost"
                      className={cn(
                        "h-auto w-full justify-start gap-2 px-2 py-1.5 pr-8",
                        connection.id === activeConnectionId
                          ? "font-medium text-foreground"
                          : "font-normal text-muted-foreground",
                      )}
                      onClick={() => void toggleConnectionGroup(connection)}
                      aria-expanded={expanded}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <span
                          className={cn(
                            "size-2 rounded-full",
                            health === "ok"
                              ? "bg-emerald-500"
                              : health === "error"
                                ? "bg-destructive"
                                : health === "testing"
                                  ? "status-pulse bg-amber-500"
                                  : "bg-muted-foreground/30",
                          )}
                        />
                      </span>
                      <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate">{connection.name}</span>
                        <span className="block truncate text-[10px] font-normal text-muted-foreground">
                          {connection.accountLabel?.trim() ||
                            maskAccount(connection.accountId ?? connection.accountKey)}
                        </span>
                      </span>
                    </Button>

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="absolute top-1/2 right-1 -translate-y-1/2 opacity-40 transition-opacity hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                          aria-label={t("设置连接 {name}", { name: connection.name })}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start" className="w-40">
                        <DropdownMenuItem
                          onSelect={() => {
                            setEditingConnection(connection);
                            setConnectionOpen(true);
                          }}
                        >
                          <Pencil /> {t("编辑")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void testConnection(connection)}>
                          <Activity /> {t("测试")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setBucketCreateFor(connection)}>
                          <FolderPlus /> {t("新建存储桶")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => setPendingConnectionDelete(connection)}
                        >
                          <Trash2 /> {t("删除")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {connectionErrors[connection.id] ? (
                    <div className="mx-2 mb-0.5 flex items-center gap-1">
                      <button
                        type="button"
                        title={connectionErrors[connection.id]}
                        onClick={() => {
                          setEditingConnection(connection);
                          setConnectionOpen(true);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[10px] text-destructive transition-colors hover:bg-destructive/5"
                      >
                        <AlertCircle className="size-3 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">
                          {t("无法列出存储桶")}
                        </span>
                        <span className="shrink-0 text-muted-foreground">{t("修复")}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={t("重试")}
                        title={t("重试")}
                        onClick={() => void retryConnection(connection)}
                        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <RefreshCw className="size-3" />
                      </button>
                    </div>
                  ) : null}

                  <div
                    data-state={expanded ? "open" : "closed"}
                    aria-hidden={!expanded}
                    inert={!expanded}
                    className={cn(
                      "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out)] data-[state=closed]:duration-[var(--duration-xs)] data-[state=closed]:ease-[var(--ease-in)] motion-reduce:transition-none",
                      expanded
                        ? "grid-rows-[1fr] opacity-100"
                        : "grid-rows-[0fr] opacity-0",
                    )}
                  >
                    <div className="min-h-0 overflow-hidden">
                      <div className="mt-0.5 ml-4 space-y-0.5 border-l border-border/70 pl-2">
                        {connectionBuckets ? (
                          connectionBuckets.length > 0 ? (
                            connectionBuckets.map((item) => (
                              <div key={item.name} className="group relative">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  aria-current={
                                    connection.id === activeConnectionId &&
                                    view === "objects" &&
                                    item.name === bucket
                                      ? "page"
                                      : undefined
                                  }
                                  className={cn(
                                    "h-8 w-full justify-start gap-2 px-2 pr-7",
                                    connection.id === activeConnectionId &&
                                      view === "objects" &&
                                      item.name === bucket
                                      ? "bg-secondary font-medium text-foreground"
                                      : "font-normal text-muted-foreground",
                                  )}
                                  onClick={() => void openBucketEntry(connection, item.name)}
                                >
                                  <span className="flex size-4 shrink-0 items-center justify-center">
                                    <BucketIcon size={15} />
                                  </span>
                                  <span className="truncate">{item.name}</span>
                                </Button>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                                      aria-label={t("存储桶操作 {name}", { name: item.name })}
                                    >
                                      <MoreHorizontal />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent side="right" align="start" className="w-44">
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onSelect={() => {
                                        setBucketDeleteInput("");
                                        setPendingBucketDelete({ connection, name: item.name });
                                      }}
                                    >
                                      <Trash2 /> {t("删除存储桶")}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            ))
                          ) : (
                            <div className="px-2 py-1.5">
                              <p className="text-xs text-muted-foreground">{t("没有桶")}</p>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="-ml-1 mt-1 text-muted-foreground"
                                onClick={() => setBucketCreateFor(connection)}
                              >
                                <Plus /> {t("新建存储桶")}
                              </Button>
                            </div>
                          )
                        ) : expanded ? (
                          loadingBuckets.has(connection.id) ? (
                            <div className="space-y-1.5 py-1 pl-2" aria-hidden>
                              {[0, 1].map((row) => (
                                <div key={row} className="flex items-center gap-2 px-2">
                                  <span className="size-4 shrink-0 animate-pulse rounded bg-muted" />
                                  <span
                                    className="h-2.5 animate-pulse rounded-full bg-muted"
                                    style={{ width: row === 0 ? "60%" : "42%" }}
                                  />
                                </div>
                              ))}
                            </div>
                          ) : connectionErrors[connection.id] ? null : (
                            <p className="px-2 py-1.5 text-xs text-muted-foreground">
                              {t("读取中…")}
                            </p>
                          )
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="shrink-0 space-y-1 pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 text-muted-foreground"
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
            {t(theme === "dark" ? "浅色模式" : "深色模式")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 text-muted-foreground"
            onClick={toggleLocale}
          >
            <Languages />
            {locale === "zh" ? "EN" : "中文"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 text-muted-foreground"
            onClick={() => void logout()}
          >
            <Lock />
            {t("锁定")}
          </Button>
        </div>
      </aside>

      <main
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-muted/30 via-background to-background"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <header className="relative flex h-14 shrink-0 items-center gap-2 border-b border-border/50 bg-background/70 px-4 backdrop-blur-sm">
          <div className="flex items-center gap-2 md:hidden">
            <Brand iconOnly />
          </div>

          {view === "objects" && bucket ? (
            <nav
              aria-label={t("当前路径")}
              className="hidden min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-sm md:flex"
            >
              <button
                type="button"
                className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 font-medium hover:bg-muted"
                onClick={() => goToCrumb(-1)}
              >
                <BucketIcon size={15} className="shrink-0 text-muted-foreground" />
                <span className="truncate">{bucket}</span>
              </button>
              {segments.map((segment, index) => (
                <span key={`${segment}-${index}`} className="flex min-w-0 items-center gap-0.5">
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                  <button
                    type="button"
                    className={cn(
                      "min-w-0 max-w-48 truncate rounded-md px-2 py-1",
                      index === segments.length - 1
                        ? "font-medium text-foreground"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                    onClick={() => goToCrumb(index)}
                  >
                    {segment}
                  </button>
                </span>
              ))}
            </nav>
          ) : (
            <div className="hidden flex-1 md:block" />
          )}

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="hidden h-8 w-52 shrink-0 items-center gap-2 rounded-md border border-border/70 bg-background/40 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-muted hover:text-foreground md:inline-flex xl:w-60"
          >
            <Search className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">{t("搜索连接、存储桶或页面")}</span>
            <span className="flex shrink-0 items-center gap-1">
              {COMMAND_KEYS.map((key) => (
                <kbd
                  key={key}
                  className="rounded border border-border/60 bg-background px-1.5 py-0.5 font-mono text-[9px] leading-none"
                >
                  {key}
                </kbd>
              ))}
            </span>
          </button>

          <div className="flex-1 md:hidden" />

          <Select
            value={activeConnectionId}
            onValueChange={(id) => {
              const connection = connections.find((item) => item.id === id);
              if (connection) void changeConnection(connection);
            }}
          >
            <SelectTrigger
              className="w-24 md:hidden"
              aria-label={t("选择连接")}
            >
              <SelectValue placeholder={t("连接")} />
            </SelectTrigger>
            <SelectContent>
              {connections.map((connection) => (
                <SelectItem key={connection.id} value={connection.id}>
                  {connection.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={bucket} onValueChange={changeBucket}>
            <SelectTrigger
              className="w-24 md:hidden"
              aria-label={t("选择存储桶")}
            >
              <SelectValue placeholder={t("存储桶")} />
            </SelectTrigger>
            <SelectContent>
              {buckets.map((item) => (
                <SelectItem key={item.name} value={item.name}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {view === "objects" && bucket ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => refresh(true)}
                  aria-label={t("刷新文件")}
                  aria-busy={loading}
                  className="gap-1.5"
                >
                  <RefreshCw className={loading ? "animate-spin" : undefined} />
                  <span className="hidden md:inline">{t("刷新")}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("刷新文件")}</TooltipContent>
            </Tooltip>
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="md:hidden"
                aria-label={t("菜单")}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={() => setCommandOpen(true)}>
                <Search /> {t("搜索")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setView("objects")}>
                <FolderOpen /> {t("浏览文件")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("preferences")}>
                <Settings2 /> {t("偏好设置")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setView("usage")}>
                <Gauge /> {t("用量与监控")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleTheme}>
                {theme === "dark" ? <Sun /> : <Moon />}
                {t(theme === "dark" ? "浅色模式" : "深色模式")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={toggleLocale}>
                <Languages />
                {locale === "zh" ? "EN" : "中文"}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => void logout()}>
                <Lock /> {t("锁定")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <div className="app-scroll relative min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-4 pb-28 pt-4 md:px-6">
          {view === "preferences" ? (
            <PreferencesPanel
              policy={preferences}
              onSaved={setPreferences}
              onManageQuotas={() => setView("usage")}
            />
          ) : view === "usage" ? (
            <UsageCenter
              connections={connections}
              activeConnectionId={activeConnectionId}
              activeBucket={bucket}
              usages={usageByConnection}
              errors={usageErrors}
              loading={usageLoading}
              warningPercent={preferences.warningPercent}
              hardPercent={preferences.hardPercent}
              strategy={routingStrategy}
              onStrategyChange={setRoutingStrategy}
              onSync={() => void syncAllUsage(true)}
              onSettings={setUsageSettings}
              onUse={(connection) => void changeConnection(connection)}
            />
          ) : bucket ? (
            <>
              <PageHeader
                title={t("文件")}
                description={
                  listing
                      ? `${t(
                          listing.folders.length === 1 ? "{count} folder" : "{count} folders",
                          { count: listing.folders.length },
                        )} · ${t(
                          listing.files.length === 1 ? "{count} file" : "{count} files",
                          { count: listing.files.length },
                        )}`
                      : t("读取中…")
                }
              >
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      ref={searchInput}
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        if (globalSearch) exitGlobalSearch();
                      }}
                      placeholder={t("搜索前缀，回车")}
                      aria-label={t("搜索文件")}
                      className="h-8 w-40 pl-8 md:w-56"
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void startPrefixSearch();
                        }
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (!query.trim()) {
                        notify(t("先输入搜索词。"), "warning");
                        searchInput.current?.focus();
                        return;
                      }
                      setGlobalSearchConfirm(true);
                    }}
                  >
                    <Globe2 /> {t("全局")}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={openFolderDialog}>
                    <FolderPlus />
                    {t("新建文件夹")}
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" size="sm">
                        <Upload />
                        {t("上传")}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                        <Upload /> {t("上传文件")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => folderInput.current?.click()}>
                        <FolderOpen /> {t("上传文件夹")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => zipInput.current?.click()}>
                        <FolderOpen /> {t("从 ZIP 导入文件夹")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={handleFileInput}
                  />
                  <input
                    ref={(node) => {
                      folderInput.current = node;
                      if (node) {
                        node.setAttribute("webkitdirectory", "");
                        node.setAttribute("directory", "");
                      }
                    }}
                    type="file"
                    multiple
                    hidden
                    onChange={handleFolderInput}
                  />
                  <input
                    ref={zipInput}
                    type="file"
                    accept=".zip,application/zip"
                    hidden
                    onChange={(event) => void handleZipInput(event)}
                  />
              </PageHeader>

              <div
                className={cn(
                  "mt-4 flex w-full items-center gap-3 rounded-xl border border-muted-foreground/25 bg-transparent px-4 py-3 text-left shadow-xs transition-colors",
                  dragging && "border-foreground/40 bg-muted/40 dark:border-foreground/40 dark:bg-muted/30",
                )}
              >
                <span className="flex size-8 items-center justify-center rounded-full border border-border bg-background text-muted-foreground">
                  <Upload className="size-4" />
                </span>
                <span className="min-w-0 flex-1 text-sm">
                  {t("拖入文件或文件夹到这里")}
                </span>
                <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
                  {t("或使用右上角上传")}
                </span>
              </div>


              {resumableCount > 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t("有 {count} 个未完成的上传。重新选择同一个文件继续。", { count: resumableCount })}
                </p>
              ) : null}

              {globalSearch ? (
                <GlobalSearchResults
                  state={globalSearch}
                  onStop={stopGlobalSearch}
                  onExit={exitGlobalSearch}
                  onPreview={setPreview}
                  onDownload={(file) => void downloadFile(file)}
                  onDetails={setDetailsFile}
                  onOpenFolder={(nextPrefix) => {
                    exitGlobalSearch();
                    openFolder(nextPrefix);
                  }}
                  onCopyLink={(file) => openShare([file])}
                  onMove={openMove}
                  onCopy={openCopy}
                  onDelete={setPendingDelete}
                  selected={searchSelected}
                  onToggle={toggleSearchSelected}
                  onToggleAll={toggleAllSearchSelected}
                  onDownloadSelected={() => downloadFiles(searchSelectedFiles(), "")}
                  onDeleteSelected={deleteSearchSelected}
                  onClearSelection={() => setSearchSelected(new Set())}
                />
              ) : error ? (
                <div className="mt-4 flex items-center gap-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">{error}</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => refresh()}>
                    {t("重试")}
                  </Button>
                </div>
              ) : listing && listing.prefix === prefix ? (
                <div
                  key={loadId}
                  aria-busy={loading}
                  className={cn(
                    "file-list mt-4 min-h-[320px]",
                    (!supportsViewTransition || prefersReducedMotion) &&
                      "animate-list-enter",
                  )}
                >
                  <ObjectsTable
                    folders={listing.folders}
                    files={listing.files}
                    query={query}
                    hasPrefix={prefix.length > 0}
                    selected={selected}
                    onToggle={toggleSelected}
                    onToggleAll={toggleAllSelected}
                    onOpenFolder={openFolder}
                    onDeleteFolder={setPendingFolderDelete}
                    onDetails={setDetailsFile}
                    onPreview={setPreview}
                    onMove={openMove}
                    onCopy={openCopy}
                    onDownload={(file) => void downloadFile(file)}
                    onCopyLink={(file) => openShare([file])}
                    onDelete={setPendingDelete}
                    onClearQuery={() => setQuery("")}
                    uploads={visibleUploads}
                    onCancelUpload={cancelUpload}
                    onRetryUpload={(upload) => void retryUpload(upload)}
                    onDismissUpload={(id) =>
                      setUploads((current) => current.filter((item) => item.id !== id))
                    }
                  />
                </div>
              ) : loading ? (
                <FileListSkeleton rows={showFileSkeleton ? 6 : 0} />
              ) : null}

              {listing?.nextToken ? (
                <div className="mt-3 flex flex-col items-center gap-2">
                  <div ref={loadMoreRef} className="h-px w-full" aria-hidden />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadMore()}
                    disabled={loadingMore}
                  >
                    {t(loadingMore ? "加载中…" : "加载更多")}
                  </Button>
                </div>
              ) : null}

            </>
          ) : (
            <OverviewPage
              connections={connections}
              health={connectionHealth}
              onOpenBucket={(connection, name) => {
                void (async () => {
                  if (connection.id !== activeConnectionId) {
                    await activateConnection(connection, true, name);
                  } else {
                    changeBucket(name);
                  }
                })();
              }}
              onOpenConnection={(connection) => {
                void toggleConnectionGroup(connection);
              }}
              onAddConnection={() => {
                setEditingConnection(null);
                setConnectionOpen(true);
              }}
            />
          )}
          </div>
        </div>

        {view === "objects" ? (
          <SelectionBar
            count={selected.size}
            onDownload={downloadSelected}
            onShare={() =>
              openShare((listing?.files ?? []).filter((file) => selected.has(file.key)))
            }
            onMove={() =>
              setBatchTransfer({
                mode: "move",
                files: (listing?.files ?? []).filter((file) => selected.has(file.key)),
              })
            }
            onCopy={() =>
              setBatchTransfer({
                mode: "copy",
                files: (listing?.files ?? []).filter((file) => selected.has(file.key)),
              })
            }
            onDelete={openBatchDelete}
            onClear={() => setSelected(new Set())}
          />
        ) : null}
      </main>

      <Suspense fallback={null}>
        <PreviewDialog
          file={preview}
          bucket={bucket}
          connectionId={activeConnectionId}
          onClose={() => setPreview(null)}
          onDownload={(file) => void downloadFile(file)}
        />
      </Suspense>

      <DetailsDialog
        file={detailsFile}
        bucket={bucket}
        connectionId={activeConnectionId}
        onClose={() => setDetailsFile(null)}
        onPreview={(file) => {
          setDetailsFile(null);
          setPreview(file);
        }}
        onDownload={(file) => void downloadFile(file)}
      />

      <KeyDialog
        open={folderOpen}
        title={t("新建文件夹")}
        label={t("名称")}
        initialValue=""
        submitLabel={t("创建")}
        busy={actionBusy}
        error={actionError}
        onSubmit={(value) => void handleCreateFolder(value)}
        onClose={() => {
          if (actionBusy) return;
          setFolderOpen(false);
          setActionError(null);
        }}
      />

      <KeyDialog
        open={moveTarget !== null}
        title={t("重命名或移动")}
        label={t("路径")}
        initialValue={moveTarget?.key ?? ""}
        submitLabel={t("移动")}
        busy={actionBusy}
        spinnerDelay={0}
        buckets={buckets}
        bucket={moveBucket}
        onBucketChange={setMoveBucket}
        error={actionError}
        onSubmit={(value) => void handleMove(value)}
        onClose={() => {
          if (actionBusy) return;
          setMoveTarget(null);
          setActionError(null);
        }}
      />

      <KeyDialog
        open={copyTarget !== null}
        title={t("复制到")}
        label={t("路径")}
        initialValue={copyTarget ? `${copyTarget.key}.copy` : ""}
        submitLabel={t("复制")}
        busy={actionBusy}
        spinnerDelay={0}
        buckets={buckets}
        bucket={copyBucket}
        onBucketChange={setCopyBucket}
        error={actionError}
        onSubmit={(value) => void handleCopy(value)}
        onClose={() => {
          if (actionBusy) return;
          setCopyTarget(null);
          setActionError(null);
        }}
      />

      <Dialog
        open={pendingFolderDelete !== null}
        title={t("删除文件夹")}
        initialFocus={false}
        onClose={() => {
          if (!folderDeleting) setPendingFolderDelete(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingFolderDelete(null)}
              disabled={folderDeleting}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              onClick={() => void confirmFolderDelete()}
              busy={folderDeleting}
              spinnerDelay={0}
            >
              {t("删除")}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">{t("仅空文件夹可以删除。")}</p>
        {folderDeleteError ? (
          <p className="mt-2 text-sm text-destructive">{folderDeleteError}</p>
        ) : null}
        <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
          {lastPendingFolderDelete?.prefix}
        </p>
      </Dialog>

      <Dialog
        open={batchDeleteOpen}
        title={t("删除 {count} 个文件", { count: batchKeys.length })}
        initialFocus={false}
        onClose={() => {
          if (!batchDeleting) setBatchDeleteOpen(false);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setBatchDeleteOpen(false)}
              disabled={batchDeleting}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              onClick={() => void confirmBatchDelete()}
              busy={batchDeleting}
              spinnerDelay={0}
            >
              {t("删除")}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
        <pre className="mt-3 max-h-40 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
          {batchKeys.slice(0, 8).join("\n")}
          {batchKeys.length > 8
            ? `\n${t("…还有 {count} 个", { count: batchKeys.length - 8 })}`
            : ""}
        </pre>
      </Dialog>

      <Dialog
        open={pendingDelete !== null}
        title={t("删除文件")}
        initialFocus={false}
        onClose={() => {
          if (!deleting) setPendingDelete(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              onClick={() => void confirmDelete()}
              busy={deleting}
              spinnerDelay={0}
            >
              {t("删除")}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
        <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
          {lastPendingDelete?.key}
        </p>
      </Dialog>

      <Dialog
        open={pendingConnectionDelete !== null}
        title={t("删除连接")}
        initialFocus={false}
        onClose={() => {
          if (!connectionDeleting) setPendingConnectionDelete(null);
        }}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingConnectionDelete(null)}
              disabled={connectionDeleting}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              onClick={() => void confirmConnectionDelete()}
              busy={connectionDeleting}
              spinnerDelay={0}
            >
              {t("删除")}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
        <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
          {lastPendingConnectionDelete?.name}
          {lastPendingConnectionDelete ? ` · ${lastPendingConnectionDelete.endpoint}` : ""}
        </p>
      </Dialog>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        connections={connections}
        buckets={paletteBuckets}
        activeConnection={connections.find((item) => item.id === activeConnectionId) ?? null}
        onNavigate={navigateFromPalette}
        onSelectConnection={(connection) => void toggleConnectionGroup(connection)}
        onSelectBucket={(connectionId, name) => {
          const connection = connections.find((item) => item.id === connectionId);
          if (connection) void openBucketEntry(connection, name);
        }}
      />

      <UsageDialog
        open={usageSettings !== null}
        connection={usageSettings}
        bucket={
          usageSettings?.bucket ||
          (usageSettings?.id === activeConnectionId ? bucket : "")
        }
        warningPercent={preferences.warningPercent}
        hardPercent={preferences.hardPercent}
        onClose={() => setUsageSettings(null)}
        onSaved={handleUsageSaved}
      />

      <Dialog
        open={pendingUpload !== null}
        title={t("存在同名文件")}
        onClose={() => setPendingUpload(null)}
        footer={
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingUpload(null)}
            >
              {t("取消")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resolvePendingUpload("skip")}
            >
              {t("跳过同名")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resolvePendingUpload("rename")}
            >
              {t("自动重命名")}
            </Button>
            <Button type="button" onClick={() => resolvePendingUpload("overwrite")}>
              {t("覆盖")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            {t("目标目录已有 {count} 个同名文件。选择处理方式后开始上传。", {
              count: lastPendingUpload?.conflicts.length ?? 0,
            })}
          </p>
          <div className="max-h-40 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs">
            {lastPendingUpload?.conflicts.slice(0, 12).map((path) => (
              <p key={path} className="truncate py-0.5">
                {path}
              </p>
            ))}
            {lastPendingUpload && lastPendingUpload.conflicts.length > 12 ? (
              <p className="py-0.5 text-muted-foreground">
                {t("…还有 {count} 个", { count: lastPendingUpload.conflicts.length - 12 })}
              </p>
            ) : null}
          </div>
        </div>
      </Dialog>

      <Dialog
        open={globalSearchConfirm}
        title={t("扫描整个桶")}
        onClose={() => setGlobalSearchConfirm(false)}
        footer={
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setGlobalSearchConfirm(false)}
            >
              {t("取消")}
            </Button>
            <Button type="button" onClick={() => void startGlobalSearch()}>
              {t("开始扫描")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p>
            {t("将对整个桶")}{" "}
            <span className="font-medium break-all">{bucket}</span>{" "}
            {t("递归扫描，查找 key 包含“{query}”的对象。", { query: query.trim() })}
          </p>
          <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2">
            <span className="text-xs text-muted-foreground">{t("扫描上限")}</span>
            <Select
              value={String(searchMaxPages)}
              onValueChange={(value) => updateSearchMaxPages(Number(value))}
            >
              <SelectTrigger size="sm" className="h-8 w-32 py-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[10, 30, 100].map((pages) => (
                  <SelectItem key={pages} value={String(pages)}>
                    {t("{count} 页", { count: pages })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            {t(
              "每页最多 1000 个对象，消耗 1 次 Class A。本次最多扫描 {pages} 页，约 {objects} 个对象，可随时停止，结果缓存 60 秒。",
              {
                pages: searchMaxPages,
                objects: new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en").format(searchMaxPages * 1000),
              },
            )}
          </p>
        </div>
      </Dialog>

      <ConnectionDialog
        open={connectionOpen}
        connection={editingConnection}
        onClose={() => {
          setConnectionOpen(false);
          setEditingConnection(null);
        }}
        onSaved={(connection) => void handleConnectionSaved(connection)}
      />

      <BatchTransferDialog
        open={batchTransfer !== null}
        mode={batchTransfer?.mode ?? "copy"}
        files={batchTransfer?.files ?? []}
        bucket={bucket}
        prefix={prefix}
        buckets={buckets}
        onClose={() => setBatchTransfer(null)}
        onDone={handleBatchTransferDone}
      />

      <BucketDialog
        open={bucketCreateFor !== null}
        connection={bucketCreateFor}
        onClose={() => setBucketCreateFor(null)}
        onCreated={(name) => {
          if (bucketCreateFor) void handleBucketCreated(bucketCreateFor, name);
        }}
      />

      <Dialog
        open={pendingBucketDelete !== null}
        title={t("删除存储桶")}
        onClose={() => {
          if (bucketDeleting) return;
          setPendingBucketDelete(null);
          setBucketDeleteInput("");
        }}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPendingBucketDelete(null);
                setBucketDeleteInput("");
              }}
              disabled={bucketDeleting}
            >
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              variant="destructive"
              busy={bucketDeleting}
              spinnerDelay={0}
              disabled={bucketDeleteInput.trim() !== (pendingBucketDelete?.name ?? "")}
              onClick={() => void confirmBucketDelete()}
            >
              {t("删除")}
            </AsyncButton>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">
          {t("存储桶必须是空的才能删除，此操作不可恢复。")}
        </p>
        <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
          {pendingBucketDelete?.name}
        </p>
        <div className="mt-3 space-y-1.5">
          <p className="text-xs text-muted-foreground">
            {t("输入桶名以确认：{name}", { name: pendingBucketDelete?.name ?? "" })}
          </p>
          <Input
            value={bucketDeleteInput}
            onChange={(event) => setBucketDeleteInput(event.target.value)}
            placeholder={pendingBucketDelete?.name}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      </Dialog>

      {archiveJob ? (
        <ArchiveJobNotice
          job={archiveJob}
          onCancel={cancelArchive}
          onDismiss={() => setArchiveJob(null)}
        />
      ) : null}
      <ShareDialog
        open={shareTargets !== null}
        files={shareTargets ?? []}
        bucket={bucket}
        onClose={() => setShareTargets(null)}
      />
      <Toaster theme={theme} position="bottom-right" />
    </div>
  );
}
