import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { Brand } from "./components/Brand";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { Onboarding } from "./components/Onboarding";
import { OverviewPage } from "./components/OverviewPage";
import { CommandPalette, type PalettePage } from "./components/CommandPalette";
import { DetailsDialog } from "./components/DetailsDialog";
import { SelectionBar } from "./components/SelectionBar";
import { ConnectionDialogs } from "./components/dialogs/ConnectionDialogs";
import { FileBrowserView } from "./components/FileBrowserView";
import { FileActionDialogs } from "./components/dialogs/FileActionDialogs";
import { SearchDialogs } from "./components/dialogs/SearchDialogs";
import { UploadDialogs } from "./components/dialogs/UploadDialogs";
import { BatchTransferDialog } from "./components/BatchTransferDialog";
import { ShareDialog } from "./components/ShareDialog";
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
import { VaultGate } from "./components/VaultGate";
import { api, setActiveConnection } from "./lib/api";
import { messageOf } from "./lib/format";
import { clearPreviewCache } from "./lib/previewCache";
import { countResumable } from "./lib/upload";
import { useI18n } from "./lib/i18n";
import { ArchiveJobNotice } from "./components/ArchiveJobNotice";
import { ConnectionFixDialog } from "./components/ConnectionFixDialog";
import { ConnectionIssueCard } from "./components/ConnectionIssueCard";
import { AppHeader } from "./components/AppHeader";
import { AppSidebar } from "./components/AppSidebar";
import { useArchive } from "./hooks/useArchive";
import { useConnections } from "./hooks/useConnections";
import { useDocumentTitle } from "./hooks/useDocumentTitle";
import { useFileActions } from "./hooks/useFileActions";
import { useGlobalSearch } from "./hooks/useGlobalSearch";
import { useListing } from "./hooks/useListing";
import { useUploads } from "./hooks/useUploads";
import { useSelection } from "./hooks/useSelection";
import { useTheme } from "./hooks/useTheme";
import { useUsage } from "./hooks/useUsage";
import { logActivity } from "./lib/activity";
import { LOCATION_KEY, ONBOARDING_KEY, readSavedLocation } from "./lib/location";
import { notify } from "./lib/notify";
import type {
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
  const { t } = useI18n();
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [activeConnectionId, setActiveConnectionId] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [view, setView] = useState<"objects" | "usage" | "preferences">("objects");
  const [preferences, setPreferences] = useState<QuotaPolicy>(DEFAULT_QUOTA_POLICY);
  const { theme, toggleTheme } = useTheme();
  const { selected, setSelected, toggleSelected, toggleAllSelected } = useSelection();
  const [usageSettings, setUsageSettings] = useState<ConnectionInfo | null>(null);
  const [preview, setPreview] = useState<FileEntry | null>(null);
  const [detailsFile, setDetailsFile] = useState<FileEntry | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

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

  const search = useGlobalSearch({ activeConnectionId, bucket, prefix, query });
  const {
    setSelected: setSearchSelected,
    patchResults: patchSearchResults,
    clearCache: clearSearchCache,
    selectedFiles: searchSelectedFiles,
  } = search;



  const actions = useFileActions({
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
  const {
    shareTargets,
    setShareTargets,
    openShare,
    batchTransfer,
    setBatchTransfer,
    setPendingDelete,
    setBatchDeleteOpen,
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
    setDetailsFile,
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
    loadingBuckets,
    setBucketCreateFor,
    setPendingBucketDelete,
    setBucketDeleteInput,
    suppressLocationSave,
    activateConnection,
    openOverview,
    changeBucket,
    changeConnection,
    retryConnection,
    toggleConnectionGroup,
    openBucketEntry,
    handleConnectionSaved,
    testConnection,
  } = connectionsApi;

  const usage = useUsage({
    connections,
    activeConnectionId,
    bucket,
    connectionHealth,
    setConnections,
    setUsageSettings,
    view,
    t,
  });
  const {
    usageByConnection,
    usageErrors,
    usageLoading,
    routingStrategy,
    setRoutingStrategy,
    syncAllUsage,
    chooseUploadTarget,
    resetUsage,
  } = usage;

  const uploadsApi = useUploads({
    activeConnectionId,
    bucket,
    prefix,
    listing,
    routingStrategy,
    chooseUploadTarget,
    refresh,
    t,
  });
  const {
    uploads,
    setUploads,
    setResumableCount,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    resetUploads,
  } = uploadsApi;

  const { archiveJob, setArchiveJob, startArchive, cancelArchive } = useArchive({
    activeConnectionId,
    prefix,
    t,
  });

  useEffect(() => {
    clearSearchCacheRef.current = clearSearchCache;
  }, [clearSearchCache]);

  const [locking, setLocking] = useState(false);
  const [onboardingActive, setOnboardingActive] = useState(false);

  const searchInput = useRef<HTMLInputElement>(null);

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
      <Toaster theme={theme} position="bottom-right" />
      </div>
    );
  }

  const activeIssue = connectionIssues[activeConnectionId] ?? null;
  const activeConnectionForIssue =
    connections.find((item) => item.id === activeConnectionId) ?? null;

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
        connectionIssues={connectionIssues}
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
            <FileBrowserView
              browser={browser}
              search={search}
              uploads={uploadsApi}
              actions={actions}
              selection={{ selected, toggleSelected, toggleAllSelected }}
              searchInput={searchInput}
              onOpenFolder={openFolder}
              onPreview={setPreview}
              onDetails={setDetailsFile}
              onDownload={(file) => void downloadFile(file)}
              onDownloadMany={downloadFiles}
            />
          ) : (
            <OverviewPage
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

      <FileActionDialogs actions={actions} buckets={buckets} bucket={bucket} />
      <ConnectionDialogs
        connections={connectionsApi}
        usage={usage}
        bucket={bucket}
        activeConnectionId={activeConnectionId}
        preferences={preferences}
        usageSettings={usageSettings}
        setUsageSettings={setUsageSettings}
      />
      <UploadDialogs uploads={uploadsApi} />
      <SearchDialogs search={search} bucket={bucket} query={query} />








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



      {archiveJob ? (
        <ArchiveJobNotice
          job={archiveJob}
          onCancel={cancelArchive}
          onDismiss={() => setArchiveJob(null)}
        />
      ) : null}
      <Toaster theme={theme} position="bottom-right" />
    </div>
  );
}
