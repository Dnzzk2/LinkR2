import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertCircle, FolderOpen, FolderPlus, Globe2, Search, Upload } from "lucide-react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { GlobalSearchResults } from "./components/GlobalSearchResults";
import { Dialog } from "./components/Dialog";
import { KeyDialog } from "./components/KeyDialog";
import { ObjectsTable } from "./components/ObjectsTable";
import { SelectionBar } from "./components/SelectionBar";
import { PageHeader } from "./components/PageHeader";
import { BucketDialog } from "./components/BucketDialog";
import { BatchTransferDialog } from "./components/BatchTransferDialog";
import { ShareDialog } from "./components/ShareDialog";
import { AsyncButton } from "./components/AsyncButton";
import { FileListSkeleton } from "./components/FileListSkeleton";
const PreviewDialog = lazy(() =>
  import("./components/PreviewDialog").then((module) => ({ default: module.PreviewDialog })),
);

const supportsViewTransition =
  typeof document !== "undefined" && "startViewTransition" in document;
const prefersReducedMotion =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
import { UsageCenter } from "./components/UsageCenter";
import { PreferencesPanel, DEFAULT_QUOTA_POLICY } from "./components/PreferencesPanel";
import { UsageDialog } from "./components/UsageDialog";
import { VaultGate } from "./components/VaultGate";
import { api, setActiveConnection } from "./lib/api";
import { messageOf } from "./lib/format";
import { clearPreviewCache } from "./lib/previewCache";
import { countResumable } from "./lib/upload";
import { useI18n } from "./lib/i18n";
import { ArchiveJobNotice } from "./components/ArchiveJobNotice";
import { AppHeader } from "./components/AppHeader";
import { AppSidebar } from "./components/AppSidebar";
import { useArchive } from "./hooks/useArchive";
import { useDocumentTitle } from "./hooks/useDocumentTitle";
import { useFileActions } from "./hooks/useFileActions";
import { useGlobalSearch } from "./hooks/useGlobalSearch";
import { useListing } from "./hooks/useListing";
import { useUploads } from "./hooks/useUploads";
import { useLastValue } from "./hooks/useLastValue";
import { useSelection } from "./hooks/useSelection";
import { useTheme } from "./hooks/useTheme";
import { useUsage } from "./hooks/useUsage";
import { logActivity } from "./lib/activity";
import { LOCATION_KEY, ONBOARDING_KEY, readSavedLocation } from "./lib/location";
import { notify } from "./lib/notify";
import { holdDeleteIndicator } from "./lib/timing";
import type {
  BucketInfo,
  ConnectionHealth,
  ConnectionInfo,
  FileEntry,
  QuotaPolicy,
  VaultStatus,
} from "./types";


/**
 * Composition root. Feature state lives in the hooks under `src/hooks/`; this
 * file wires them together, owns cross-cutting navigation (connection →
 * bucket → prefix, lock/unlock) and lays out the shell.
 */
export default function App() {
  const { locale, t } = useI18n();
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
  const [view, setView] = useState<"objects" | "usage" | "preferences">("objects");
  const [preferences, setPreferences] = useState<QuotaPolicy>(DEFAULT_QUOTA_POLICY);
  const { theme, toggleTheme } = useTheme();
  const [connectionHealth, setConnectionHealth] = useState<
    Record<string, ConnectionHealth>
  >({});
  const [connectionErrors, setConnectionErrors] = useState<Record<string, string>>({});
  const [loadingBuckets, setLoadingBuckets] = useState<Set<string>>(new Set());
  const { selected, setSelected, toggleSelected, toggleAllSelected } = useSelection();
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  // `patchListing` must also invalidate cached search hits, but the search hook
  // is created after the listing hook. A latest-value ref breaks that cycle.
  const clearSearchCacheRef = useRef<() => void>(() => {});

  const {
    buckets,
    setBuckets,
    bucket,
    setBucket,
    prefix,
    setPrefix,
    listing,
    setListing,
    loadId,
    loading,
    loadingMore,
    error,
    query,
    setQuery,
    refresh,
    patchListing,
    fileEntryFor,
    loadMore,
    loadMoreRef,
    showFileSkeleton,
    resetListingState,
    clearListingCache,
  } = useListing({
    activeConnectionId,
    t,
    onMutate: () => clearSearchCacheRef.current(),
  });

  const {
    usageByConnection,
    usageErrors,
    usageLoading,
    routingStrategy,
    setRoutingStrategy,
    usageSettings,
    setUsageSettings,
    syncAllUsage,
    chooseUploadTarget,
    handleUsageSaved,
    resetUsage,
  } = useUsage({
    connections,
    activeConnectionId,
    bucket,
    connectionHealth,
    setConnections,
    view,
    t,
  });

  const {
    state: globalSearch,
    selected: searchSelected,
    setSelected: setSearchSelected,
    maxPages: searchMaxPages,
    confirmOpen: globalSearchConfirm,
    setConfirmOpen: setGlobalSearchConfirm,
    startPrefixSearch,
    startGlobalSearch,
    stop: stopGlobalSearch,
    exit: exitGlobalSearch,
    updateMaxPages: updateSearchMaxPages,
    patchResults: patchSearchResults,
    clearCache: clearSearchCache,
    selectedFiles: searchSelectedFiles,
    toggleSelected: toggleSearchSelected,
    toggleAllSelected: toggleAllSearchSelected,
  } = useGlobalSearch({ activeConnectionId, bucket, prefix, query });

  useEffect(() => {
    clearSearchCacheRef.current = clearSearchCache;
  }, [clearSearchCache]);

  const {
    uploads,
    setUploads,
    pendingUpload,
    setPendingUpload,
    lastPendingUpload,
    resumableCount,
    setResumableCount,
    dragging,
    fileInput,
    folderInput,
    zipInput,
    cancelUpload,
    retryUpload,
    handleFileInput,
    handleFolderInput,
    handleZipInput,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    resolvePendingUpload,
    visibleUploads,
    resetUploads,
  } = useUploads({
    activeConnectionId,
    bucket,
    prefix,
    listing,
    routingStrategy,
    chooseUploadTarget,
    refresh,
    t,
  });

  const { archiveJob, setArchiveJob, startArchive, cancelArchive } = useArchive({
    activeConnectionId,
    prefix,
    t,
  });

  const {
    shareTargets,
    setShareTargets,
    openShare,
    moveBucket,
    setMoveBucket,
    copyBucket,
    setCopyBucket,
    batchTransfer,
    setBatchTransfer,
    pendingDelete,
    lastPendingDelete,
    setPendingDelete,
    deleting,
    confirmDelete,
    folderOpen,
    setFolderOpen,
    openFolderDialog,
    handleCreateFolder,
    moveTarget,
    setMoveTarget,
    openMove,
    handleMove,
    copyTarget,
    setCopyTarget,
    openCopy,
    handleCopy,
    actionBusy,
    actionError,
    setActionError,
    batchDeleteOpen,
    setBatchDeleteOpen,
    batchKeys,
    batchDeleting,
    openBatchDelete,
    deleteSearchSelected,
    confirmBatchDelete,
    pendingFolderDelete,
    lastPendingFolderDelete,
    setPendingFolderDelete,
    folderDeleting,
    folderDeleteError,
    confirmFolderDelete,
    handleBatchTransferDone,
  } = useFileActions({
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
    clearListingCache,
    searchSelectedFiles,
  });

  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [detailsFile, setDetailsFile] = useState<FileEntry | null>(null);
  const [bucketCreateFor, setBucketCreateFor] = useState<ConnectionInfo | null>(null);
  const [pendingBucketDelete, setPendingBucketDelete] = useState<{
    connection: ConnectionInfo;
    name: string;
  } | null>(null);
  const [bucketDeleteInput, setBucketDeleteInput] = useState("");
  const [bucketDeleting, setBucketDeleting] = useState(false);
  const [locking, setLocking] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);


  const searchInput = useRef<HTMLInputElement>(null);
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
    resetListingState();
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

  useDocumentTitle(
    {
      usageDialogOpen: usageSettings !== null,
      connectionDialogOpen: connectionOpen,
      editingConnection: editingConnection !== null,
      previewOpen: preview !== null,
      view,
      bucket,
      prefix,
      runningUploads: uploads.filter((item) => item.status === "uploading").length,
    },
    t,
  );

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
      resetUploads();
      setActiveConnection("");

      setVault((current) => (current ? { ...current, unlocked: false } : current));
      setConnections([]);
      setConnectionHealth({});
      setActiveConnectionId("");
      resetListingState();
      setUploads([]);
      setPreview(null);
      setPendingDelete(null);
      setSelected(new Set());
      setResumableCount(0);
      resetUsage();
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


  function openFolder(folderPrefix: string) {
    if (folderPrefix === prefix) {
      refresh();
      return;
    }

    setPrefix(folderPrefix);
    setQuery("");
    setSelected(new Set());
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
  return (
    <div
      className={cn(
        "flex h-dvh overflow-hidden bg-background text-foreground",
        locking && "pointer-events-none",
      )}
    >
      <AppSidebar
        theme={theme}
        toggleTheme={toggleTheme}
        view={view}
        setView={setView}
        bucket={bucket}
        activeConnectionId={activeConnectionId}
        connections={connections}
        connectionHealth={connectionHealth}
        connectionErrors={connectionErrors}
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
        toggleConnectionGroup={toggleConnectionGroup}
        retryConnection={retryConnection}
        testConnection={testConnection}
        logout={logout}
      />

      <main
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-muted/30 via-background to-background"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <AppHeader
          theme={theme}
          toggleTheme={toggleTheme}
          view={view}
          setView={setView}
          bucket={bucket}
          changeBucket={changeBucket}
          segments={segments}
          goToCrumb={goToCrumb}
          setCommandOpen={setCommandOpen}
          connections={connections}
          activeConnectionId={activeConnectionId}
          changeConnection={changeConnection}
          buckets={buckets}
          refresh={refresh}
          loading={loading}
          logout={logout}
        />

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
