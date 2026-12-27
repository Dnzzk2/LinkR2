import { resolveLocalPlace, type Place, type SavedLocation } from "./lib/location";
import { useLocationHistory } from "./hooks/useLocationHistory";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ScrollArea } from "@/components/ui/scroll-area";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { CommandPalette, type PalettePage } from "./components/CommandPalette";
import {
  InspectorDrawer,
  readStoredInspectorOpen,
  writeStoredInspectorOpen,
  type InspectorTarget,
  type LocalInspectorTarget,
} from "./components/InspectorDrawer";
import { AppLocalFirstWelcome } from "./components/AppLocalFirstWelcome";
import { BucketStatusBar } from "./components/BucketStatusBar";
import { LocalStatusBar } from "./components/LocalStatusBar";
import { SelectionBar } from "./components/SelectionBar";
import { StagePreviewProvider } from "./components/StagePreviewContext";
import { ConnectionDialogs } from "./components/dialogs/ConnectionDialogs";
import { DownloadDestinationDialog } from "./components/DownloadDestinationDialog";
import { FileActionDialogs } from "./components/dialogs/FileActionDialogs";
import { FolderMoveDialogs } from "./components/FolderMoveDialogs";
import { SearchDialogs } from "./components/dialogs/SearchDialogs";
import { UploadDialogs } from "./components/dialogs/UploadDialogs";
import { BatchTransferDialog } from "./components/BatchTransferDialog";
const PreviewDialog = lazy(() =>
  import("./components/PreviewDialog").then((module) => ({ default: module.PreviewDialog })),
);
const ActivityPage = lazy(() =>
  import("./components/ActivityPage").then((module) => ({ default: module.ActivityPage })),
);
const OverviewPage = lazy(() =>
  import("./components/OverviewPage").then((module) => ({ default: module.OverviewPage })),
);
const FileBrowserView = lazy(() =>
  import("./components/FileBrowserView").then((module) => ({ default: module.FileBrowserView })),
);
const UsageCenter = lazy(() =>
  import("./components/UsageCenter").then((module) => ({ default: module.UsageCenter })),
);
const PreferencesPanel = lazy(() =>
  import("./components/PreferencesPanel").then((module) => ({
    default: module.PreferencesPanel,
  })),
);
const LocalSpaceView = lazy(() =>
  import("./components/LocalSpaceView").then((module) => ({
    default: module.LocalSpaceView,
  })),
);
import { LocalSpaceDialog, type LocalSpaceDialogMode } from "./components/LocalSpaceDialog";
import { KeyDialog } from "./components/KeyDialog";

import type { PreferencesTab } from "./components/PreferencesPanel";
import { DEFAULT_ACCOUNT_QUOTA, DEFAULT_QUOTA_POLICY } from "./lib/quotaPolicy";
import { countResumable } from "./lib/upload";
import { api } from "./lib/api";
import { messageOf } from "./lib/format";
import {
  readStoredMasonrySize,
  writeStoredMasonrySize,
} from "./lib/localMasonry";
import { compactLocalPath, type LocalCloudFilter, type LocalDirectoryStats } from "./lib/localSort";
import { useI18n } from "./lib/i18n";
import { USAGE_CHANGED_EVENT } from "./lib/activity";
import { planPromotion, type DraggedFile } from "./lib/localPromotionPlan";
import { reportPromotion } from "./lib/localPromotion";
import { notify } from "./lib/notify";
import { receiptChecks } from "@/lib/localReceiptChecks";
import { clearBucketUsageCache } from "./lib/bucketUsageCache";
import { clearOverviewCache } from "./lib/overviewCache";
import { clearPreviewCache } from "./lib/previewCache";
import { useDownloads } from "./hooks/useDownloads";
import { useOperationResults } from "./hooks/useOperationResults";
import { OperationResultsDialog } from "./components/OperationResultsDialog";
import { useVaultSession } from "./hooks/useVaultSession";
import { ConnectionIssueCard } from "./components/ConnectionIssueCard";
import { AppGate } from "./components/AppGate";
import { BucketAccessDialog } from "./components/BucketAccessDialog";
import { BucketAliasDialog } from "./components/BucketAliasDialog";
import { BucketCorsDialog } from "./components/BucketCorsDialog";
import { BucketMaintenanceDialog } from "./components/BucketMaintenanceDialog";
import { bucketDisplayName, resolvePublicBaseUrl } from "./lib/paths";
import { ConnectionFixDialog } from "./components/ConnectionFixDialog";
import { AppHeader } from "./components/AppHeader";
import { AppSidebar } from "./components/AppSidebar";
import { NightSky } from "./components/NightSky";
import { FileTypeIconSprite } from "./components/FileTypeIcon";
import { OverviewSkeleton } from "./components/OverviewSkeleton";
import { ViewLoading } from "./components/ViewLoading";
import { useConnections } from "./hooks/useConnections";
import { useDocumentTitle } from "./hooks/useDocumentTitle";
import { useFileActions } from "./hooks/useFileActions";
import { useGlobalSearch } from "./hooks/useGlobalSearch";
import { useListing } from "./hooks/useListing";
import { useUploads } from "./hooks/useUploads";
import { useSelection } from "./hooks/useSelection";
import { useTheme } from "./hooks/useTheme";
import { useUsage } from "./hooks/useUsage";
import type {
  AppView,
  ConnectionInfo,
  FileEntry,
  LocalSpaceSummary,
  QuickUploadItem,
  QuickUploadResult,
  QuotaPolicy,
  UploadItem,
} from "./types";

/**
 * Composition root. Feature state lives in the hooks under `src/hooks/`; this
 * file wires them together, owns cross-cutting navigation (connection →
 * bucket → prefix, lock/unlock) and lays out the shell.
 */
export default function App() {
  const { t } = useI18n();
  const [activeConnectionId, setActiveConnectionId] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [view, setView] = useState<AppView>("objects");
  const [bucketTab, setBucketTab] = useState<"files" | "usage">("files");
  const [usageRevision, setUsageRevision] = useState(0);
  const [bucketAccessTarget, setBucketAccessTarget] = useState<{
    connection: ConnectionInfo;
    bucket: string;
  } | null>(null);
  const [bucketCorsTarget, setBucketCorsTarget] = useState<{
    connection: ConnectionInfo;
    bucket: string;
  } | null>(null);
  const [bucketMaintenanceTarget, setBucketMaintenanceTarget] = useState<{
    connection: ConnectionInfo;
    bucket: string;
  } | null>(null);
  const [bucketAliasTarget, setBucketAliasTarget] = useState<{
    connection: ConnectionInfo;
    bucket: string;
  } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem("r2lab.sidebar") !== "closed";
    } catch {
      return true;
    }
  });
  const [stageHostEl, setStageHostEl] = useState<HTMLElement | null>(null);
  const workspaceLayerRef = useRef<HTMLDivElement | null>(null);
  const [imageViewerActive, setImageViewerActive] = useState(false);
  const [lockedWorkspaceWidth, setLockedWorkspaceWidth] = useState<number | null>(null);
  const unlockWidthTimerRef = useRef<number | null>(null);
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => !open);
  }, []);

  const handleImageViewerActiveChange = useCallback((active: boolean) => {
    if (unlockWidthTimerRef.current !== null) {
      window.clearTimeout(unlockWidthTimerRef.current);
      unlockWidthTimerRef.current = null;
    }
    if (active) {
      if (sidebarOpenRef.current && window.innerWidth >= 768) {
        const width = workspaceLayerRef.current?.getBoundingClientRect().width ?? 0;
        if (width > 0) setLockedWorkspaceWidth(width);
      }
      setImageViewerActive(true);
      return;
    }
    setImageViewerActive(false);
    unlockWidthTimerRef.current = window.setTimeout(() => {
      unlockWidthTimerRef.current = null;
      setLockedWorkspaceWidth(null);
    }, 270);
  }, []);

  useEffect(() => {
    const onResize = () => {
      if (unlockWidthTimerRef.current !== null) {
        window.clearTimeout(unlockWidthTimerRef.current);
        unlockWidthTimerRef.current = null;
      }
      setLockedWorkspaceWidth(null);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (unlockWidthTimerRef.current !== null) {
        window.clearTimeout(unlockWidthTimerRef.current);
        unlockWidthTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("r2lab.sidebar", sidebarOpen ? "open" : "closed");
    } catch {
      // Storage can be unavailable; the toggle still works for the session.
    }
  }, [sidebarOpen]);

  const effectiveSidebarOpen = sidebarOpen && !imageViewerActive;
  const [preferences, setPreferences] = useState<QuotaPolicy>(DEFAULT_QUOTA_POLICY);
  const [prefsTabRequest, setPrefsTabRequest] = useState<{
    tab: PreferencesTab;
    nonce: number;
  } | null>(null);
  const { theme, mode, setMode, cycleMode } = useTheme();
  const { selected, setSelected, toggleSelected, toggleAllSelected } = useSelection();
  const [usageSettings, setUsageSettings] = useState<ConnectionInfo | null>(null);
  const [usageHelpOpen, setUsageHelpOpen] = useState(false);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [previewList, setPreviewList] = useState<FileEntry[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(readStoredInspectorOpen);
  const [localInspectorTarget, setLocalInspectorTarget] =
    useState<LocalInspectorTarget | null>(null);

  useEffect(() => {
    writeStoredInspectorOpen(inspectorOpen);
  }, [inspectorOpen]);

  const toggleInspector = useCallback(() => {
    setInspectorOpen((prev) => !prev);
  }, []);

  const openInspector = useCallback(() => {
    setInspectorOpen(true);
  }, []);

  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
  }, []);

  // Decoupled local inspiration spaces state
  const [localSpaces, setLocalSpaces] = useState<LocalSpaceSummary[]>([]);
  const [localDefaultRoot, setLocalDefaultRoot] = useState("");
  const [activeLocalSpaceId, setActiveLocalSpaceId] = useState("");
  const [localSubpath, setLocalSubpath] = useState("");
  const [localFilter, setLocalFilter] = useState<LocalCloudFilter>("all");
  useEffect(() => setLocalFilter("all"), [activeLocalSpaceId, localSubpath, view]);
  const [localStats, setLocalStats] = useState<LocalDirectoryStats | null>(null);
  const [localMasonrySize, setLocalMasonrySize] = useState<number>(readStoredMasonrySize);
  const [localRefreshSignal, setLocalRefreshSignal] = useState(0);
  const [localDialogOpen, setLocalDialogOpen] = useState(false);
  const [localDialogMode, setLocalDialogMode] = useState<LocalSpaceDialogMode>("create");
  const [renamingLocalSpace, setRenamingLocalSpace] = useState<LocalSpaceSummary | null>(null);
  const [renamingLocalBusy, setRenamingLocalBusy] = useState(false);
  const [renamingLocalError, setRenamingLocalError] = useState<string | null>(null);

  const spacesGeneration = useRef(0);
  const loadLocalSpaces = useCallback(async (saved?: SavedLocation | null) => {
    const generation = ++spacesGeneration.current;
    try {
      const res = await api.localSpaces();
      if (generation !== spacesGeneration.current) return false;
      setLocalSpaces(res.spaces);
      setLocalDefaultRoot(res.defaultRoot);
      if (saved !== undefined) {
        const place = resolveLocalPlace(saved, res.spaces);
        setActiveLocalSpaceId(place?.spaceId ?? "");
        setLocalSubpath(place?.subpath ?? "");
        return Boolean(place);
      }
    } catch {
      // Ignore while locked or during boot.
    }
    return false;
  }, []);

  // `patchListing` must also invalidate cached search hits, but the search hook
  // is created after the listing hook. A latest-value ref breaks that cycle.
  const clearSearchCacheRef = useRef<() => void>(() => {});

  const browser = useListing({
    activeConnectionId,
    t,
    onMutate: () => clearSearchCacheRef.current(),
  });
  const {
    buckets,
    setBuckets,
    bucket,
    setBucket,
    prefix,
    setPrefix,
    listing,
    setListing,
    loading,
    query,
    setQuery,
    refresh,
    patchListing,
    fileEntryFor,
    resetListingState,
    clearListingCache,
  } = browser;

  const fileSizeFor = useCallback(
    (key: string) => listing?.files.find((file) => file.key === key)?.size,
    [listing],
  );

  const openPreview = useCallback(
    (file: FileEntry, list?: FileEntry[]) => {
      setPreview(file);
      setPreviewList(list && list.length > 0 ? list : listing?.files ?? [file]);
    },
    [listing?.files],
  );

  const handleQuickUploadItems = useCallback(
    (items: QuickUploadItem[]) => {
      clearListingCache();
      if (
        items.some(
          (item) => item.connectionId === activeConnectionId && item.bucket === bucket,
        )
      ) {
        refresh();
      }
    },
    [activeConnectionId, bucket, clearListingCache, refresh, t],
  );

  const triggerPaletteQuickUpload = useCallback(async () => {
    try {
      const res = await api.triggerClipboardUpload();
      handleQuickUploadItems(res.result.items);
      notify(
        res.result.items.length === 1
          ? t("已上传 {key} 并复制链接", { key: res.result.items[0]!.key })
          : t("已上传 {count} 个文件并复制链接", { count: res.result.items.length }),
        "success",
      );
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }, [handleQuickUploadItems, t]);

  const search = useGlobalSearch({ activeConnectionId, bucket, prefix, query });
  const {
    state: globalSearchState,
    exit: exitGlobalSearch,
    setSelected: setSearchSelected,
    patchResults: patchSearchResults,
    clearCache: clearSearchCache,
    selectedFiles: searchSelectedFiles,
  } = search;

  useEffect(() => {
    setBucketTab("files");
    if (view !== "usage") setUsageHelpOpen(false);
  }, [activeConnectionId, bucket, view]);

  const changeBucketTab = useCallback(
    (next: "files" | "usage") => {
      setBucketTab((current) => (current === next ? current : next));
      if (next === "usage") {
        setSelected(new Set());
        if (globalSearchState) exitGlobalSearch();
      }
    },
    [exitGlobalSearch, globalSearchState, setSelected],
  );

  const results = useOperationResults();
  const actions = useFileActions({
    report: results.report,
    activeConnectionId,
    bucket,
    prefix,
    t,
    selected,
    setSelected,
    setSearchSelected,
    patchListing,
    patchResults: patchSearchResults,
    fileEntryFor,
    fileSizeFor,
    fileFor: (key) => listing?.files.find((file) => file.key === key),
    clearListingCache,
    refresh,
    searchSelectedFiles,
  });
  const {
    openShare,
    batchTransfer,
    setBatchTransfer,
    setPendingDelete,
    openBatchDelete,
    setPendingFolderDelete,
    handleBatchTransferDone,
  } = actions;

  const connectionsApi = useConnections({
    t,
    activeConnectionId,
    bucket,
    view,
    setActiveConnectionId,
    setView,
    setSelected,
    setPreview,
    setPendingDelete,
    setPendingFolderDelete,
    setBucket,
    setPrefix,
    setQuery,
    setListing,
    setBuckets,
    setPreferences,
    setUsageSettings,
    resetListingState,
  });
  const {
    connections,
    setConnections,
    connectionOpen,
    setConnectionOpen,
    editingConnection,
    setEditingConnection,
    setPendingConnectionDelete,
    expandedConnections,
    bucketsByConnection,
    connectionHealth,
    setConnectionHealth,
    connectionIssues,
    fixTarget,
    setFixTarget,
    fixMode,
    openFix,
    applyBucketPin,
    retryConnection,
    loadingBuckets,
    setBucketCreateFor,
    setPendingBucketDelete,
    setBucketDeleteInput,
    suppressLocationSave,
    activateConnection,
    openOverview,
    loadConnectionBuckets,
    changeBucket,
    changeConnection,
    toggleConnectionGroup,
    openBucketEntry,
    handleConnectionSaved,
    testConnection,
    credentialsRevision,
    bumpCredentialsRevision,
  } = connectionsApi;

  const usage = useUsage({
    connections,
    activeConnectionId,
    bucket,
    setConnections,
    setUsageSettings,
    view,
    t,
    onCredentialsUpdated: bumpCredentialsRevision,
  });
  const {
    usageByConnection,
    usageErrors,
    usageLoading,
    syncAllUsage,
    chooseUploadTarget,
    validateUploadTarget,
    resetUsage,
  } = usage;

  // A structural change (bucket or connection CRUD) can affect every surface:
  // clear the client-side caches, then force a fresh usage sync.
  useEffect(() => {
    if (credentialsRevision === 0) return;
    clearListingCache();
    clearSearchCacheRef.current();
    clearBucketUsageCache();
    receiptChecks.clear();
    clearPreviewCache();
    clearOverviewCache();
    if (connections.length > 0) {
      void syncAllUsage(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [credentialsRevision]);

  const revalidateCloudRef = useRef<() => Promise<void>>(async () => {});
  revalidateCloudRef.current = async () => {
    if (connections.length === 0) return;
    await api.revalidateWorkspace().catch(() => {});
    const results = await Promise.all(
      connections.map(async (connection) => {
        try {
          return { id: connection.id, buckets: await loadConnectionBuckets(connection, true) };
        } catch {
          return { id: connection.id, buckets: null };
        }
      }),
    );
    const active = results.find((result) => result.id === activeConnectionId);
    if (active?.buckets) {
      setBuckets(active.buckets);
      if (bucket && !active.buckets.some((item) => item.name === bucket)) {
        if (view === "objects") {
          openOverview();
        } else {
          setBucket("");
          setPrefix("");
          setQuery("");
          setListing(null);
          setSelected(new Set());
        }
      }
    }
    bumpCredentialsRevision();
  };
  const lastCloudRevalidationRef = useRef(Date.now());
  const cloudRevalidationInFlightRef = useRef(false);
  useEffect(() => {
    const revalidate = () => {
      if (document.visibilityState !== "visible") return;
      if (cloudRevalidationInFlightRef.current) return;
      const now = Date.now();
      if (now - lastCloudRevalidationRef.current < 60_000) return;
      lastCloudRevalidationRef.current = now;
      cloudRevalidationInFlightRef.current = true;
      void revalidateCloudRef.current().finally(() => {
        cloudRevalidationInFlightRef.current = false;
      });
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, []);
  useEffect(() => {
    let timer: number | undefined;
    const onUsageChanged = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        clearOverviewCache();
        setUsageRevision((value) => value + 1);
        void syncAllUsage(false);
      }, 250);
    };
    window.addEventListener(USAGE_CHANGED_EVENT, onUsageChanged);
    return () => {
      window.removeEventListener(USAGE_CHANGED_EVENT, onUsageChanged);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [syncAllUsage]);

  const uploadsVisible =
    view === "objects" &&
    Boolean(bucket) &&
    bucketTab === "files" &&
    !globalSearchState;

  const revealUpload = useCallback(
    (upload: UploadItem) => {
      if (!upload.connectionId || !upload.bucket) return;
      const connection = connections.find((item) => item.id === upload.connectionId);
      if (!connection) return;
      setView("objects");
      setBucketTab("files");
      setPreview(null);
      if (globalSearchState) exitGlobalSearch();
      if (connection.id !== activeConnectionId) {
        void activateConnection(connection, true, upload.bucket, upload.prefix ?? "");
      } else {
        changeBucket(upload.bucket);
        setPrefix(upload.prefix ?? "");
        setQuery("");
        setSelected(new Set());
      }
    },
    [
      activeConnectionId,
      activateConnection,
      changeBucket,
      connections,
      exitGlobalSearch,
      globalSearchState,
      setPrefix,
      setPreview,
      setQuery,
      setSelected,
      setView,
    ],
  );

  const uploadsApi = useUploads({
    report: results.report,
    activeConnectionId,
    bucket,
    prefix,
    listing,
    connections,
    canDrop: view === "objects" && Boolean(bucket),
    uploadsVisible,
    onRevealUpload: revealUpload,
    chooseUploadTarget,
    validateUploadTarget,
    onOpenUsage: () => setView("usage"),
    refresh,
    t,
  });
  const {
    uploads,
    setResumableCount,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    resetUploads,
  } = uploadsApi;

  const session = useVaultSession({
    restoreLocal: loadLocalSpaces,
    activateConnection,
    setConnections,
    setConnectionHealth,
    setPreferences,
    setView,
    resetListingState,
    resetUploads,
    resetUsage,
    setUsageSettings,
    setActiveConnectionId,
    setSelected,
    setPreview,
    setPendingDelete,
    syncResumableCount: () => setResumableCount(countResumable()),
  });
  const { locking, logout } = session;
  const workspaceReady = Boolean(session.vault?.unlocked && !session.booting &&
    !session.bootError && !session.onboardingActive);
  useEffect(() => {
    if (!workspaceReady) results.clear();
  }, [workspaceReady, results.clear]);

  useEffect(() => {
    if (
      !workspaceReady ||
      connections.length > 0 ||
      localSpaces.length === 0 ||
      view !== "objects" ||
      bucket
    ) {
      return;
    }
    const firstSpace = localSpaces.find((space) => space.exists) ?? localSpaces[0];
    if (!firstSpace) return;
    setActiveLocalSpaceId(firstSpace.id);
    setLocalSubpath("");
    setView("local");
  }, [
    bucket,
    connections.length,
    localSpaces,
    workspaceReady,
    setView,
    view,
  ]);

  useEffect(() => {
    clearSearchCacheRef.current = clearSearchCache;
  }, [clearSearchCache]);

  const searchInput = useRef<HTMLInputElement>(null);

  function openPlace(place: Place) {
    if (!workspaceReady || (suppressLocationSave && place.view === "objects")) return;
    if (globalSearchState) exitGlobalSearch();
    setSelected(new Set());
    setPreview(null);
    setQuery("");
    if (place.view === "local") {
      setActiveLocalSpaceId(place.spaceId);
      setLocalSubpath(place.subpath);
      setView("local");
      return;
    }
    const connection = connections.find(item => item.id === place.connectionId);
    if (!connection) return;
    setView("objects");
    setBucketTab("files");
    if (connection.id !== activeConnectionId) {
      void activateConnection(connection, true, place.bucket, place.prefix)
        .catch(cause => notify(messageOf(cause), "error"));
    } else {
      changeBucket(place.bucket);
      setPrefix(place.prefix);
    }
  }
  const navigation = useLocationHistory({
    ready: workspaceReady,
    suppress: suppressLocationSave && view !== "local",
    location: {
      view, connectionId: activeConnectionId, bucket, prefix,
      localSpaceId: activeLocalSpaceId || undefined,
      localSubpath: activeLocalSpaceId ? localSubpath : undefined,
    },
    available: place => {
      if (place.view === "local") return localSpaces.some(space => space.id === place.spaceId);
      const connection = connections.find(item => item.id === place.connectionId);
      if (!connection) return false;
      if (!place.bucket) return true;
      if (connection.bucket) return place.bucket === connection.bucket;
      return bucketsByConnection[place.connectionId]?.some(item => item.name === place.bucket) ?? true;
    },
    open: openPlace,
  });

  const shortcutRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (!workspaceReady || event.defaultPrevented || event.isComposing || preview || imageViewerActive) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="context-menu-content"], [data-stage-preview="true"]',
        )
      ) {
        return;
      }

      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey &&
        (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        (event.key === "[" ? navigation.back : navigation.forward)?.();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "i") {
        if (view === "local" || (view === "objects" && Boolean(bucket) && bucketTab === "files")) {
          event.preventDefault();
          toggleInspector();
          return;
        }
      }

      if (event.key === "Escape" && view === "objects" && selected.size > 0) {
        event.preventDefault();
        setSelected(new Set());
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "e" &&
        view === "objects" &&
        selected.size > 0
      ) {
        event.preventDefault();
        downloadSelected();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        setView("preferences");
        return;
      }

      if (event.key === "/" && view === "objects" && bucket) {
        event.preventDefault();
        searchInput.current?.focus();
        return;
      }

      if (event.key === " " && view === "objects" && !preview && selected.size === 1) {
        const singleKey = [...selected][0];
        const files = listing?.files ?? [];
        const singleFile = files.find((item) => item.key === singleKey);
        if (singleFile) {
          event.preventDefault();
          openPreview(singleFile, files);
        }
      }
    }

    shortcutRef.current = handleShortcut;
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const appEventsRef = useRef<{
    onNavigateEvent: (event: Event) => void;
    onQuickUploadDone: (event: Event) => void;
  }>({
    onNavigateEvent: () => {},
    onQuickUploadDone: () => {},
  });
  useEffect(() => {
    function onNavigateEvent(event: Event) {
      const detail = (
        event as CustomEvent<string | { view?: AppView; tab?: PreferencesTab }>
      ).detail;
      if (typeof detail === "string") {
        if (
          detail === "preferences" ||
          detail === "usage" ||
          detail === "activity" ||
          detail === "objects"
        ) {
          setView(detail);
        }
        return;
      }
      if (detail && typeof detail === "object") {
        if (
          detail.view === "preferences" ||
          detail.view === "usage" ||
          detail.view === "activity" ||
          detail.view === "objects"
        ) {
          setView(detail.view);
        }
        if (detail.tab) {
          setPrefsTabRequest((prev) => ({
            tab: detail.tab!,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
        }
      }
    }
    function onQuickUploadDone(event: Event) {
      const detail = (event as CustomEvent<QuickUploadResult | undefined>).detail;
      if (detail?.items) {
        handleQuickUploadItems(detail.items);
      } else {
        clearListingCache();
        if (bucket) refresh();
      }
      setUsageRevision((value) => value + 1);
      void syncAllUsage(false);
    }

    appEventsRef.current = { onNavigateEvent, onQuickUploadDone };
  });

  useEffect(() => {
    const onNav = (event: Event) => appEventsRef.current.onNavigateEvent(event);
    const onQuick = (event: Event) => appEventsRef.current.onQuickUploadDone(event);
    const onLocalCapture = () => {
      setLocalRefreshSignal((v) => v + 1);
      void loadLocalSpaces();
    };
    window.addEventListener("linkr2:navigate", onNav);
    window.addEventListener("linkr2:quick-upload-done", onQuick);
    window.addEventListener("linkr2:local-capture-done", onLocalCapture);
    return () => {
      window.removeEventListener("linkr2:navigate", onNav);
      window.removeEventListener("linkr2:quick-upload-done", onQuick);
      window.removeEventListener("linkr2:local-capture-done", onLocalCapture);
    };
  }, [loadLocalSpaces]);

  useEffect(() => {
    if (!session.vault?.unlocked) {
      connectionsApi.cancelActivation();
      spacesGeneration.current++;
      setLocalSpaces([]);
      setActiveLocalSpaceId("");
      setLocalSubpath("");
      setLocalDefaultRoot("");
      setCommandOpen(false);
    }
  }, [session.vault?.unlocked]);

  const activeLocalSpace = useMemo(
    () => localSpaces.find((s) => s.id === activeLocalSpaceId) ?? null,
    [localSpaces, activeLocalSpaceId],
  );
  const localSegments = useMemo(
    () => localSubpath.split("/").filter(Boolean),
    [localSubpath],
  );

  const handleDropLocalToBucket = useCallback(
    (
      spaceId: string,
      relativePaths: string[],
      files: DraggedFile[],
      connection: ConnectionInfo,
      bucketName: string,
    ) => {
      void (async () => {
        try {
          const plan = planPromotion(relativePaths, new Map(files.map((file) => [file.relativePath, file])));
          if (!plan.valid) {
            const issue = plan.issues[0];
            notify(plan.tooMany || !issue
              ? t("单次请选择 1 到 20 个本地文件。")
              : `${issue.path} · ${t(issue.reason)}`, "error");
            return;
          }
          const res = await api.promoteLocalFiles({
            spaceId,
            relativePaths: plan.paths,
            expectedVersions: plan.versions,
            target: {
              connectionId: connection.id,
              bucket: bucketName,
              directory: "",
            },
            trashLocalAfter: false,
            reuseExistingLink: false,
            copyClipboard: false,
          });
          await reportPromotion(res, false, t);
          if (res.items.length === 0) return;
          clearListingCache();
          setUsageRevision((v) => v + 1);
          setLocalRefreshSignal((v) => v + 1);
          if (connection.id === activeConnectionId && bucketName === bucket) {
            refresh();
          }
        } catch (cause) {
          notify(messageOf(cause), "error");
        }
      })();
    },
    [activeConnectionId, bucket, clearListingCache, refresh, t],
  );

  useDocumentTitle(
    {
      usageDialogOpen: usageSettings !== null,
      connectionDialogOpen: connectionOpen,
      editingConnection: editingConnection !== null,
      previewOpen: preview !== null,
      view,
      bucket: bucketDisplayName(
        connections.find((item) => item.id === activeConnectionId) ?? null,
        bucket,
      ),
      prefix,
      localSpaceName: activeLocalSpace?.name,
      localSubpath,
      runningUploads: uploads.filter((item) => item.status === "uploading").length,
    },
    t,
  );

  function navigateFromPalette(page: PalettePage) {
    if (page === "overview") {
      openOverview();
      return;
    }
    setView(page);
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

  function openFolder(folderPrefix: string) {
    if (folderPrefix === prefix) {
      refresh();
      return;
    }

    setPrefix(folderPrefix);
    setQuery("");
    setSelected(new Set());
  }

  const {
    downloadFile,
    downloadFiles,
    downloadSelected,
    retryDownload,
    destinationDialog,
  } = useDownloads({
    ready: workspaceReady,
    report: results.report,
    onSaved: () => setLocalRefreshSignal(value => value + 1),
    t,
    activeConnectionId,
    bucket,
    prefix,
    selected,
    visibleFiles: listing?.files ?? [],
    localSpaces,
  });
  const paletteBuckets = useMemo(
    () =>
      Object.entries(bucketsByConnection).flatMap(([connectionId, list]) => {
        const connection = connections.find((item) => item.id === connectionId);
        return list.map((bucket) => ({
          name: bucket.name,
          alias: connection?.bucketAliases?.[bucket.name]?.trim() || undefined,
          connectionId,
          connectionName: connection?.name ?? connectionId,
        }));
      }),
    [bucketsByConnection, connections],
  );

  const bucketNamesByConnection = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const [cid, list] of Object.entries(bucketsByConnection)) {
      out[cid] = list.map((b) => b.name);
    }
    return out;
  }, [bucketsByConnection]);

  const activeIssue = connectionIssues[activeConnectionId] ?? null;
  const activeConnectionForIssue =
    connections.find((item) => item.id === activeConnectionId) ?? null;
  const showBucketStatusBar = uploadsVisible;
  const showLocalStatusBar = view === "local" && Boolean(activeLocalSpace);
  const activeBucketQuota = activeConnectionForIssue?.quota ?? DEFAULT_ACCOUNT_QUOTA;

  const [viewAnimState, setViewAnimState] = useState<{
    ready: boolean;
    lastView: AppView;
    switched: boolean;
  }>({ ready: false, lastView: view, switched: false });
  if (workspaceReady !== viewAnimState.ready) {
    setViewAnimState({ ready: workspaceReady, lastView: view, switched: false });
  } else if (workspaceReady && view !== viewAnimState.lastView) {
    setViewAnimState({ ready: true, lastView: view, switched: true });
  }

  const segments = prefix.split("/").filter(Boolean);
  const cloudInspectorTarget = useMemo<InspectorTarget | null>(() => {
    if (view !== "objects" || !bucket || bucketTab !== "files") return null;
    const selectedEntries = search.state
      ? searchSelectedFiles()
      : (listing?.files ?? []).filter((f) => selected.has(f.key));
    return {
      kind: "r2",
      connectionId: activeConnectionId,
      bucket,
      publicBaseUrl: resolvePublicBaseUrl(activeConnectionForIssue, bucket),
      showThumbnail: Boolean(search.state),
      files: selectedEntries,
      onPreview: (file) => openPreview(file),
      onDownload: (file) => void downloadFile(file),
      onDownloadMany: (files) => downloadFiles(files),
      onShare: (files) => openShare(files),
      onMove: (files) => setBatchTransfer({ mode: "move", files }),
      onCopy: (files) => setBatchTransfer({ mode: "copy", files }),
      onDelete: (files) => {
        if (files.length === 1) {
          actions.setPendingDelete(files[0]!);
        } else if (files.length > 1) {
          actions.openDeleteKeys(files.map((file) => file.key));
        }
      },
      onOpenLocalSource: (match) => {
        const space = localSpaces.find((s) => s.id === match.spaceId);
        if (!space) return;
        const slash = match.relativePath.lastIndexOf("/");
        setActiveLocalSpaceId(space.id);
        setLocalSubpath(slash >= 0 ? match.relativePath.slice(0, slash) : "");
        setView("local");
      },
    };
  }, [
    actions,
    activeConnectionForIssue,
    activeConnectionId,
    bucket,
    bucketTab,
    downloadFile,
    downloadFiles,
    listing?.files,
    localSpaces,
    openPreview,
    openShare,
    search.state,
    searchSelectedFiles,
    selected,
    setBatchTransfer,
    setSelected,
    view,
  ]);

  const activeInspectorTarget: InspectorTarget | null =
    view === "local"
      ? localInspectorTarget?.spaceId === activeLocalSpaceId && localInspectorTarget.subpath === localSubpath
        ? localInspectorTarget : null
      : cloudInspectorTarget;
  const showInspectorDrawer = inspectorOpen && activeInspectorTarget !== null;
  const isFileStage =
    view === "local" || (view === "objects" && Boolean(bucket) && bucketTab === "files");

  const stagePreviewContextValue = useMemo(
    () => ({
      stageHostEl,
      imageViewerActive,
      setImageViewerActive: handleImageViewerActiveChange,
      workspaceSidebarOpen: sidebarOpen,
    }),
    [stageHostEl, imageViewerActive, handleImageViewerActiveChange, sidebarOpen],
  );

  return (
    <AppGate
      session={session}
      connections={connections}
      connectionOpen={connectionOpen}
      editingConnection={editingConnection}
      setConnectionOpen={setConnectionOpen}
      setEditingConnection={setEditingConnection}
      onConnectionSaved={handleConnectionSaved}
      theme={theme}
    >
      <StagePreviewProvider value={stagePreviewContextValue}>
      <div
      className={cn(
        "app-shell relative flex h-dvh overflow-hidden text-foreground md:p-2.5",
        locking && "pointer-events-none",
      )}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        aria-hidden={!effectiveSidebarOpen}
        inert={!effectiveSidebarOpen}
        className={cn(
          "app-sidebar-wrap hidden md:block absolute inset-y-2.5 left-2.5 z-0 w-60 transition-[transform,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
          !effectiveSidebarOpen && "pointer-events-none -translate-x-3 opacity-0",
          session.workspaceEntering && effectiveSidebarOpen && "workspace-enter-left",
        )}
      >
      <AppSidebar
        themeMode={mode}
        onCycleTheme={cycleMode}
        view={view}
        setView={setView}
        bucket={bucket}
        activeConnectionId={activeConnectionId}
        connections={connections}
        connectionHealth={connectionHealth}
        connectionIssues={connectionIssues}
        onFix={openFix}
        expandedConnections={expandedConnections}
        bucketsByConnection={bucketsByConnection}
        loadingBuckets={loadingBuckets}
        setConnectionOpen={setConnectionOpen}
        setEditingConnection={setEditingConnection}
        setBucketCreateFor={setBucketCreateFor}
        setPendingConnectionDelete={setPendingConnectionDelete}
        setBucketDeleteInput={setBucketDeleteInput}
        setPendingBucketDelete={setPendingBucketDelete}
        openOverview={openOverview}
        openBucketEntry={openBucketEntry}
        onSelectConnection={changeConnection}
        toggleConnectionGroup={toggleConnectionGroup}
        testConnection={testConnection}
        logout={logout}
        onToggleSidebar={toggleSidebar}
        onBucketAccess={(connection, bucket) => setBucketAccessTarget({ connection, bucket })}
        onBucketCors={(connection, bucket) => setBucketCorsTarget({ connection, bucket })}
        onBucketMaintenance={(connection, bucket) =>
          setBucketMaintenanceTarget({ connection, bucket })
        }
        onBucketAlias={(connection, bucket) => setBucketAliasTarget({ connection, bucket })}
        usages={usageByConnection}
        warningPercent={preferences.warningPercent}
        localSpaces={localSpaces}
        activeLocalSpaceId={activeLocalSpaceId}
        onOpenLocalSpace={(space) => {
          setActiveLocalSpaceId(space.id);
          setLocalSubpath("");
          setView("local");
        }}
        onCreateLocalSpace={(mode) => {
          setLocalDialogMode(mode);
          setLocalDialogOpen(true);
        }}
        onRenameLocalSpace={(space) => {
          setRenamingLocalError(null);
          setRenamingLocalSpace(space);
        }}
        onRemoveLocalSpace={(space) => {
          void (async () => {
            try {
              await api.removeLocalSpace(space.id);
              setLocalSpaces((prev) => prev.filter((s) => s.id !== space.id));
              if (activeLocalSpaceId === space.id) {
                setActiveLocalSpaceId("");
                setLocalSubpath("");
                if (view === "local") setView("objects");
              }
              notify(`已取消关联「${space.name}」（磁盘文件已保留）`, "success");
            } catch (cause) {
              notify(messageOf(cause), "error");
            }
          })();
        }}
        onRevealLocalSpace={(space) => {
          void api.revealLocalEntry(space.id, "").catch((cause) => {
            notify(messageOf(cause), "error");
          });
        }}
        onDropLocalToBucket={handleDropLocalToBucket}
      />
      </div>

      <main
        ref={setStageHostEl}
        data-collapsed={sidebarOpen ? undefined : "true"}
        className={cn(
          "app-main glass-stage relative z-10 flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden transition-[margin-left] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none md:rounded-2xl",
          effectiveSidebarOpen ? "md:ml-[250px]" : "md:ml-0",
          session.workspaceEntering && "workspace-enter-right",
        )}
      >
        <NightSky />
        <FileTypeIconSprite />

        <div
          ref={workspaceLayerRef}
          aria-hidden={imageViewerActive || undefined}
          inert={imageViewerActive || undefined}
          style={lockedWorkspaceWidth !== null ? { width: `${lockedWorkspaceWidth}px` } : undefined}
          className={cn(
            "workspace-layer relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden",
            lockedWorkspaceWidth !== null && "ml-auto shrink-0 flex-none",
          )}
        >
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <AppHeader
          onShowResults={results.show}
          onBack={navigation.back}
          onForward={navigation.forward}
          fullBleed={isFileStage}
          themeMode={mode}
          setThemeMode={setMode}
          view={view}
          setView={setView}
          bucket={bucket}
          bucketTab={bucketTab}
          onBucketTabChange={changeBucketTab}
          changeBucket={changeBucket}
          segments={segments}
          goToCrumb={goToCrumb}
          setCommandOpen={setCommandOpen}
          connections={connections}
          connectionHealth={connectionHealth}
          connectionIssues={connectionIssues}
          onOpenOverview={openOverview}
          onOpenUsageHelp={() => setUsageHelpOpen(true)}
          onFixConnection={openFix}
          activeConnectionId={activeConnectionId}
          changeConnection={changeConnection}
          buckets={buckets}
          refresh={refresh}
          loading={loading}
          logout={logout}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={toggleSidebar}
          localSpaceName={activeLocalSpace?.name}
          localFullPath={
            activeLocalSpace
              ? `${compactLocalPath(activeLocalSpace.rootPath)}${localSubpath ? `/${localSubpath}` : ""}`
              : undefined
          }
          localSegments={localSegments}
          onLocalCrumb={(index) => {
            if (index < 0) {
              setLocalSubpath("");
            } else {
              setLocalSubpath(localSegments.slice(0, index + 1).join("/"));
            }
          }}
          onRevealLocalFolder={
            activeLocalSpace
              ? () => void api.revealLocalEntry(activeLocalSpace.id, localSubpath)
              : undefined
          }
          inspectorAvailable={
            view === "local" || (view === "objects" && Boolean(bucket) && bucketTab === "files")
          }
          inspectorOpen={inspectorOpen}
          onToggleInspector={toggleInspector}
        />

        <div
          data-stage-column="true"
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
        {isFileStage ? (
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <div
              key={view}
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden",
                viewAnimState.switched && "view-enter",
              )}
            >
              <Suspense fallback={<ViewLoading variant={view === "local" ? "local" : "files"} />}>
                {view === "local" && activeLocalSpace ? (
                  <LocalSpaceView
                    report={results.report}
                    key={JSON.stringify([activeLocalSpace.id, localSubpath])}
                    space={activeLocalSpace}
                    subpath={localSubpath}
                    onSubpathChange={setLocalSubpath}
                    onMissingFolder={() => {
                      navigation.forget({ view: "local", spaceId: activeLocalSpace.id, subpath: localSubpath });
                      setLocalSubpath("");
                      notify(t("无法访问原文件夹，已返回空间根目录。"), "info");
                    }}
                    cloudFilter={localFilter}
                    setCloudFilter={setLocalFilter}
                    connections={connections}
                    bucketsByConnection={bucketsByConnection}
                    activeConnectionId={activeConnectionId}
                    refreshSignal={localRefreshSignal}
                    onOpenRemoteLocation={(connId, targetBucket, key) => {
                      const conn = connections.find((c) => c.id === connId);
                      if (!conn) return;
                      const parentPrefix = key.includes("/")
                        ? `${key.slice(0, key.lastIndexOf("/") + 1)}`
                        : "";
                      void (async () => {
                        try {
                          setView("objects");
                          if (conn.id !== activeConnectionId) {
                            await activateConnection(conn, true, targetBucket, parentPrefix);
                          } else {
                            changeBucket(targetBucket);
                            setPrefix(parentPrefix);
                            setQuery("");
                            setSelected(new Set([key]));
                          }
                        } catch (cause) {
                          notify(messageOf(cause), "error");
                        }
                      })();
                    }}
                    onRemoteMutated={() => {
                      clearListingCache();
                      setUsageRevision((v) => v + 1);
                      if (bucket) refresh();
                    }}
                    masonrySize={localMasonrySize}
                    inspectorOpen={inspectorOpen}
                    onOpenInspector={openInspector}
                    onInspectorTargetChange={setLocalInspectorTarget}
                    onStatsChange={setLocalStats}
                  />
                ) : (
                  <FileBrowserView
                    connectionId={activeConnectionId}
                    activeConnection={activeConnectionForIssue}
                    bucketTab={bucketTab}
                    browser={browser}
                    search={search}
                    uploads={uploadsApi}
                    actions={actions}
                    publicBaseUrl={resolvePublicBaseUrl(activeConnectionForIssue, bucket)}
                    selection={{ selected, setSelected, toggleSelected, toggleAllSelected }}
                    searchInput={searchInput}
                    onOpenFolder={openFolder}
                    onPreview={openPreview}
                    onDetails={(file) => {
                      if (globalSearchState) {
                        setSearchSelected(new Set([file.key]));
                      } else {
                        setSelected(new Set([file.key]));
                      }
                      openInspector();
                    }}
                    onDownload={(file) => void downloadFile(file)}
                    onDownloadMany={downloadFiles}
                    onDownloadSelected={downloadSelected}
                    usageRevision={usageRevision}
                    onOpenUsageSettings={
                      activeConnectionForIssue
                        ? () => setUsageSettings(activeConnectionForIssue)
                        : undefined
                    }
                  />
                )}
              </Suspense>
            </div>
          </div>
        ) : (
        <ScrollArea
          provideMainContext
          className="min-h-0 flex-1"
          viewportClassName="app-scroll relative"
        >
          <div
            className={cn(
              "mx-auto flex min-h-full w-full max-w-6xl flex-col px-5 pt-5 md:px-8",
              showBucketStatusBar || showLocalStatusBar ? "pb-20" : "pb-8",
            )}
          >
          <div
            key={view}
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              viewAnimState.switched && "view-enter",
            )}
          >
          <Suspense
            fallback={
              view === "preferences" ? (
                <ViewLoading variant="preferences" />
              ) : view === "usage" ? (
                <ViewLoading variant="usage" />
              ) : view === "activity" ? (
                <ViewLoading variant="activity" />
              ) : bucket ? (
                <ViewLoading variant="bucket-usage" />
              ) : (
                <OverviewSkeleton />
              )
            }
          >
          {view === "preferences" ? (
            <PreferencesPanel
              policy={preferences}
              onSaved={setPreferences}
              onManageQuotas={() => setView("usage")}
              connections={connections}
              bucketsByConnection={bucketNamesByConnection}
              vaultStatus={session.vault}
              onVaultStatusChange={session.setVault}
              onReloadWorkspace={() => session.bootstrap()}
              onQuickUploaded={handleQuickUploadItems}
              themeMode={mode}
              onThemeModeChange={setMode}
              requestedTab={prefsTabRequest}
            />
          ) : view === "usage" ? (
            <UsageCenter
              connections={connections}
              activeConnectionId={activeConnectionId}
              activeBucket={bucket}
              bucketsByConnection={bucketNamesByConnection}
              usages={usageByConnection}
              errors={usageErrors}
              loading={usageLoading}
              warningPercent={preferences.warningPercent}
              hardPercent={preferences.hardPercent}
              onSync={() => void syncAllUsage(true)}
              onSettings={setUsageSettings}
              onEditConnection={(connection) => {
                setEditingConnection(connection);
                setConnectionOpen(true);
              }}
              onUse={(connection) => void changeConnection(connection)}
              refreshRevision={credentialsRevision + usageRevision}
              helpOpen={usageHelpOpen}
              onHelpOpenChange={setUsageHelpOpen}
            />
          ) : view === "activity" ? (
            <ActivityPage
              connections={connections}
              refreshRevision={credentialsRevision}
              onOpenLocation={(connection, targetBucket, targetPrefix) => {
                void (async () => {
                  try {
                    if (connection.id !== activeConnectionId) {
                      setView("objects");
                      await activateConnection(connection, true, targetBucket, targetPrefix);
                    } else {
                      changeBucket(targetBucket);
                      setPrefix(targetPrefix);
                      setQuery("");
                      setSelected(new Set());
                    }
                  } catch (cause) {
                    notify(messageOf(cause), "error");
                  }
                })();
              }}
            />
          ) : bucket ? (
            <FileBrowserView
              connectionId={activeConnectionId}
              activeConnection={activeConnectionForIssue}
              bucketTab={bucketTab}
              browser={browser}
              search={search}
              uploads={uploadsApi}
              actions={actions}
              publicBaseUrl={resolvePublicBaseUrl(activeConnectionForIssue, bucket)}
              selection={{ selected, setSelected, toggleSelected, toggleAllSelected }}
              searchInput={searchInput}
              onOpenFolder={openFolder}
              onPreview={openPreview}
              onDetails={(file) => {
                if (globalSearchState) {
                  setSearchSelected(new Set([file.key]));
                } else {
                  setSelected(new Set([file.key]));
                }
                openInspector();
              }}
              onDownload={(file) => void downloadFile(file)}
              onDownloadMany={downloadFiles}
              onDownloadSelected={downloadSelected}
              usageRevision={usageRevision}
              onOpenUsageSettings={
                activeConnectionForIssue
                  ? () => setUsageSettings(activeConnectionForIssue)
                  : undefined
              }
            />
          ) : connections.length === 0 ? (
            <AppLocalFirstWelcome
              onCreateSpace={() => {
                setLocalDialogMode("create");
                setLocalDialogOpen(true);
              }}
              onLinkSpace={() => {
                setLocalDialogMode("link");
                setLocalDialogOpen(true);
              }}
            />
          ) : (
            <OverviewPage
              issues={connectionIssues}
              notice={
                activeIssue && activeConnectionForIssue ? (
                  <ConnectionIssueCard
                    connection={activeConnectionForIssue}
                    issue={activeIssue}
                    onFix={(mode) => openFix(activeConnectionForIssue, mode)}
                  />
                ) : null
              }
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
                if (connectionIssues[connection.id]) openFix(connection);
                else void changeConnection(connection);
              }}
              onAddConnection={() => {
                setEditingConnection(null);
                setConnectionOpen(true);
              }}
              onConfigureAnalytics={(connection) => setUsageSettings(connection)}
              onViewAllActivity={() => setView("activity")}
              refreshRevision={credentialsRevision + usageRevision}
            />
          )}
          </Suspense>
          </div>
          </div>
        </ScrollArea>
        )}

        {view === "objects" && bucketTab === "files" && !showInspectorDrawer ? (
          <SelectionBar
            count={imageViewerActive || preview !== null ? 0 : selected.size}
            hasFooter={false}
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
        </div>

        {showBucketStatusBar ? (
          <BucketStatusBar
            connectionId={activeConnectionId}
            bucket={bucket}
            quota={activeBucketQuota}
            refreshRevision={credentialsRevision + usageRevision}
            onOpenUsage={() => changeBucketTab("usage")}
          />
        ) : showLocalStatusBar && activeLocalSpace ? (
          <LocalStatusBar
            localStats={localStats}
            localMasonrySize={localMasonrySize}
            onLocalMasonrySizeChange={(next) => {
              setLocalMasonrySize(next);
              writeStoredMasonrySize(next);
            }}
          />
        ) : null}
        </div>

        <InspectorDrawer
          open={showInspectorDrawer}
          target={activeInspectorTarget}
          hasFooter={showBucketStatusBar || showLocalStatusBar}
          onClose={closeInspector}
        />
        </div>
      </main>

      <Suspense fallback={null}>
        <PreviewDialog
          file={preview}
          files={previewList}
          bucket={bucket}
          connectionId={activeConnectionId}
          publicBaseUrl={resolvePublicBaseUrl(activeConnectionForIssue, bucket)}
          onOpenInspector={() => {
            if (preview) {
              if (!search.state) setSelected(new Set([preview.key]));
              setPreview(null);
              setPreviewList([]);
            }
            openInspector();
          }}
          onClose={() => {
            setPreview(null);
            setPreviewList([]);
          }}
          onNavigate={(next) => {
            setPreview(next);
          }}
          onDownload={(file) => void downloadFile(file)}
          onSaved={(savedFile, updated) => {
            const nextEntry = {
              ...savedFile,
              size: updated.size,
              lastModified: updated.lastModified,
              etag: undefined,
            };
            setPreview((current) =>
              current && current.key === savedFile.key ? nextEntry : current,
            );
            setPreviewList((list) =>
              list.map((item) => (item.key === savedFile.key ? nextEntry : item)),
            );
            patchListing((listing) => ({
              ...listing,
              files: listing.files.map((item) =>
                item.key === savedFile.key ? nextEntry : item,
              ),
            }));
            patchSearchResults((results) =>
              results.map((item) => (item.key === savedFile.key ? nextEntry : item)),
            );
          }}
        />
      </Suspense>

      <FileActionDialogs
        actions={actions}
        buckets={buckets}
        bucket={bucket}
        connectionId={activeConnectionId}
        connections={connections}
        publicBaseUrl={resolvePublicBaseUrl(activeConnectionForIssue, bucket)}
      />
      <LocalSpaceDialog
        open={localDialogOpen}
        initialMode={localDialogMode}
        defaultRoot={localDefaultRoot}
        onClose={() => setLocalDialogOpen(false)}
        onSaved={(space) => {
          setLocalSpaces((prev) =>
            prev.some((s) => s.id === space.id)
              ? prev.map((s) => (s.id === space.id ? space : s))
              : [...prev, space],
          );
          setActiveLocalSpaceId(space.id);
          setLocalSubpath("");
          setView("local");
          notify(t("已打开本地文件夹「{name}」", { name: space.name }), "success");
        }}
      />
      <OperationResultsDialog
        results={results}
        onActivity={() => setView("activity")}
        canRetry={retry => {
          if (retry.kind === "delete") {
            return view === "objects" && retry.connectionId === activeConnectionId &&
              retry.bucket === bucket && retry.prefix === prefix;
          }
          const target = retry.destination;
          return connections.some(connection => connection.id === retry.plan.connectionId) &&
            (target.kind === "folder" || localSpaces.some(space => space.id === target.spaceId && space.exists));
        }}
        onRetry={(retry, onConfirmed) => retry.kind === "download"
          ? retryDownload(retry, onConfirmed) : actions.retryDelete(retry, onConfirmed)}
      />
      <DownloadDestinationDialog
        open={destinationDialog.open}
        count={destinationDialog.count}
        spaces={localSpaces}
        initialSpaceId={activeLocalSpaceId}
        initialSubpath={localSubpath}
        onClose={destinationDialog.onClose}
        onConfirm={destinationDialog.onConfirm}
      />
      <KeyDialog
        open={renamingLocalSpace !== null}
        title="修改显示名称"
        label="显示名称（不修改磁盘目录名）"
        initialValue={renamingLocalSpace?.name ?? ""}
        submitLabel="保存"
        busy={renamingLocalBusy}
        error={renamingLocalError}
        onSubmit={(value) => {
          if (!renamingLocalSpace) return;
          void (async () => {
            setRenamingLocalBusy(true);
            setRenamingLocalError(null);
            try {
              const res = await api.renameLocalSpace(renamingLocalSpace.id, value);
              setLocalSpaces((prev) =>
                prev.map((s) => (s.id === res.space.id ? res.space : s)),
              );
              setRenamingLocalSpace(null);
            } catch (cause) {
              setRenamingLocalError(messageOf(cause));
            } finally {
              setRenamingLocalBusy(false);
            }
          })();
        }}
        onClose={() => {
          if (!renamingLocalBusy) setRenamingLocalSpace(null);
        }}
      />
      <FolderMoveDialogs actions={actions} />
      <ConnectionDialogs
        connections={connectionsApi}
        usage={usage}
        preferences={preferences}
        usageSettings={usageSettings}
        setUsageSettings={setUsageSettings}
      />
      <UploadDialogs uploads={uploadsApi} />
      <SearchDialogs search={search} bucket={bucket} query={query} />

      <BucketAccessDialog
        open={bucketAccessTarget !== null}
        connection={
          bucketAccessTarget
            ? connections.find((item) => item.id === bucketAccessTarget.connection.id) ??
              bucketAccessTarget.connection
            : null
        }
        bucket={bucketAccessTarget?.bucket ?? ""}
        onClose={() => setBucketAccessTarget(null)}
        onConnectionChange={(connection) =>
          setConnections((list) =>
            list.map((item) => (item.id === connection.id ? connection : item)),
          )
        }
      />

      <BucketCorsDialog
        open={bucketCorsTarget !== null}
        connection={bucketCorsTarget?.connection ?? null}
        bucket={bucketCorsTarget?.bucket ?? ""}
        onClose={() => setBucketCorsTarget(null)}
      />

      <BucketMaintenanceDialog
        open={bucketMaintenanceTarget !== null}
        connection={bucketMaintenanceTarget?.connection ?? null}
        bucket={bucketMaintenanceTarget?.bucket ?? ""}
        onClose={() => setBucketMaintenanceTarget(null)}
      />

      <BucketAliasDialog
        open={bucketAliasTarget !== null}
        connection={bucketAliasTarget?.connection ?? null}
        bucket={bucketAliasTarget?.bucket ?? ""}
        onClose={() => setBucketAliasTarget(null)}
        onConnectionChange={(connection) =>
          setConnections((list) =>
            list.map((item) => (item.id === connection.id ? connection : item)),
          )
        }
      />

      <ConnectionFixDialog
        connection={fixTarget}
        initialMode={fixMode}
        issue={fixTarget ? connectionIssues[fixTarget.id] ?? null : null}
        onClose={() => setFixTarget(null)}
        onApplyBucket={(name) => applyBucketPin(fixTarget!, name)}
        onRetry={() => retryConnection(fixTarget!)}
        onEditCredentials={() => {
          const target = fixTarget;
          setFixTarget(null);
          if (!target) return;
          setEditingConnection(target);
          setConnectionOpen(true);
        }}
      />

      <CommandPalette
        recent={navigation.recent}
        onOpenPlace={openPlace}
        onLock={() => void logout()}
        onAddConnection={() => {
          setEditingConnection(null);
          setConnectionOpen(true);
        }}
        onAddSpace={() => {
          setLocalDialogMode("link");
          setLocalDialogOpen(true);
        }}
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        connections={connections}
        buckets={paletteBuckets}
        localSpaces={localSpaces}
        onSelectLocal={(space) => {
          setActiveLocalSpaceId(space.id);
          setLocalSubpath("");
          setLocalFilter("all");
          setView("local");
        }}
        onLocalFilter={view === "local" && activeLocalSpace ? setLocalFilter : undefined}
        activeConnection={connections.find((item) => item.id === activeConnectionId) ?? null}
        onNavigate={navigateFromPalette}
        onSelectConnection={(connection) => void toggleConnectionGroup(connection)}
        onSelectBucket={(connectionId, name) => {
          const connection = connections.find((item) => item.id === connectionId);
          if (connection) void openBucketEntry(connection, name);
        }}
        onQuickUpload={() => void triggerPaletteQuickUpload()}
      />

      <BatchTransferDialog
        open={batchTransfer !== null}
        mode={batchTransfer?.mode ?? "copy"}
        files={batchTransfer?.files ?? []}
        bucket={bucket}
        prefix={prefix}
        connectionId={activeConnectionId}
        buckets={buckets}
        askConflict={actions.askFolderMoveConflict}
        onClose={() => setBatchTransfer(null)}
        onDone={handleBatchTransferDone}
      />

      <Toaster
        theme={theme}
        position="top-center"
        sidebarOpen={effectiveSidebarOpen}
        autoTopOffset
      />
      </div>
      </StagePreviewProvider>
    </AppGate>
  );
}
