import type { WindowController } from "@/hooks/useLocalWindow";
import { playGridMoves, skipGridMotion } from "@/lib/motion";
import { mediaUrl } from "@/lib/media";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  LayoutGrid,
  List,
} from "lucide-react";

import type { LocalInspectorTarget } from "@/components/InspectorDrawer";
import { LocalSpaceDeleteDialog } from "@/components/LocalSpaceDeleteDialog";
import { LocalSpaceMoveDialog } from "@/components/LocalSpaceMoveDialog";
import { LocalSpaceNewFolderDialog } from "@/components/LocalSpaceNewFolderDialog";
import { LocalSpacePreviewDialog } from "@/components/LocalSpacePreviewDialog";
import { LocalSpacePromoteDialog } from "@/components/LocalSpacePromoteDialog";
import { LocalSpaceRenameDialog } from "@/components/LocalSpaceRenameDialog";
import { LocalSpaceToolbar } from "@/components/LocalSpaceToolbar";
import { LocalSpaceCanvas } from "@/components/LocalSpaceCanvas";
import { LocalSpaceDropOverlay } from "@/components/LocalSpaceDropOverlay";
import { LocalSpaceSelectionBar } from "@/components/LocalSpaceSelectionBar";
import { WaterfallIcon } from "@/components/LocalSpaceIcons";
import {
  LocalSpaceWorkspaceProvider,
  type LocalSpaceWorkspace,
} from "@/components/LocalSpaceWorkspaceContext";
import { useGridColumnFlip } from "@/hooks/useGridColumnFlip";
import { useLocalSpaceDelete } from "@/hooks/useLocalSpaceDelete";
import { useLocalSpaceDrag } from "@/hooks/useLocalSpaceDrag";
import { useLocalSpaceImport } from "@/hooks/useLocalSpaceImport";
import { useLocalSpaceInspectorTarget } from "@/hooks/useLocalSpaceInspector";
import { receiptChecks } from "@/lib/localReceiptChecks";
import type { ReportResult } from "@/lib/operationResults";
import { useLocalSpaceListing } from "@/hooks/useLocalSpaceListing";
import { useLocalSpaceMove } from "@/hooks/useLocalSpaceMove";
import { useLocalSpacePromote } from "@/hooks/useLocalSpacePromote";
import { useLocalSpaceRename } from "@/hooks/useLocalSpaceRename";
import { useLocalSpaceSelection } from "@/hooks/useLocalSpaceSelection";
import { useLocalSpaceShortcuts } from "@/hooks/useLocalSpaceShortcuts";
import { type SegmentedOption } from "@/components/SegmentedControl";

import { api } from "@/lib/api";
import { fileKind, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { LocalImageWarmup } from "@/lib/imageViewer";
import { MASONRY_DEFAULT_ROW_HEIGHT } from "@/lib/localMasonry";
import {
  readStoredLocalSort,
  readStoredLocalViewMode,
  toggleSortField,
  writeStoredLocalSort,
  writeStoredLocalViewMode,
  type LocalCloudFilter,
  type LocalDirectoryStats,
  type LocalSortField,
  type LocalSortState,
  type LocalViewMode,
} from "@/lib/localSort";
import { notify } from "@/lib/notify";
import { openExternalUrl } from "@/lib/platform";
import type {
  BucketInfo,
  ConnectionInfo,
  FileEntry,
  LocalFileEntry,
  LocalSpaceSummary,
} from "@/types";

const SORT_LABELS: Record<LocalSortField, string> = {
  manual: "手动排序",
  modified: "修改时间",
  name: "名称",
  size: "大小",
  type: "类型",
};

const LOCAL_VIEW_OPTIONS: readonly SegmentedOption<LocalViewMode>[] = [
  {
    value: "grid",
    label: "图标网格（文件模式）",
    icon: <LayoutGrid className="size-3.5" />,
    iconOnly: true,
  },
  {
    value: "gallery",
    label: "瀑布流（图片画廊）",
    icon: <WaterfallIcon className="size-3.5" />,
    iconOnly: true,
  },
  {
    value: "list",
    label: "列表视图（表头排序）",
    icon: <List className="size-3.5" />,
    iconOnly: true,
  },
];

type LocalSpaceViewProps = {
  report: ReportResult;
  space: LocalSpaceSummary;
  subpath: string;
  onSubpathChange: (next: string) => void;
  onMissingFolder: () => void;
  cloudFilter: LocalCloudFilter;
  setCloudFilter: (filter: LocalCloudFilter) => void;
  connections: ConnectionInfo[];
  bucketsByConnection: Record<string, BucketInfo[]>;
  activeConnectionId: string;
  refreshSignal: number;
  masonrySize?: number;
  inspectorOpen?: boolean;
  onOpenInspector?: () => void;
  onInspectorTargetChange?: (target: LocalInspectorTarget | null) => void;
  onOpenRemoteLocation: (connectionId: string, bucket: string, key: string) => void;
  onRemoteMutated: () => void;
  onStatsChange?: (stats: LocalDirectoryStats | null) => void;
};

export function LocalSpaceView({
  report,
  space,
  subpath,
  onSubpathChange,
  onMissingFolder,
  cloudFilter,
  setCloudFilter,
  connections,
  bucketsByConnection,
  activeConnectionId,
  refreshSignal,
  masonrySize = MASONRY_DEFAULT_ROW_HEIGHT,
  inspectorOpen = false,
  onOpenInspector,
  onInspectorTargetChange,
  onOpenRemoteLocation,
  onRemoteMutated,
  onStatsChange,
}: LocalSpaceViewProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [isScrolled, setIsScrolled] = useState(false);
  const localSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [viewMode, setViewModeState] = useState<LocalViewMode>(readStoredLocalViewMode);
  const [sort, setSortState] = useState<LocalSortState>(readStoredLocalSort);
  const [busyAction, setBusyAction] = useState(false);

  // Dialog states
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);

  // Canvas and item refs shared with selection, grid flipping and FLIP motion.
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const windowRef = useRef<WindowController | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);

  const captureFlipRects = useCallback(() => {
    if (
      skipGridMotion() ||
      itemRefs.current.size > 80
    ) {
      flipRectsRef.current = null;
      return;
    }
    const snapshot = new Map<string, DOMRect>();
    for (const [key, el] of itemRefs.current.entries()) {
      snapshot.set(key, el.getBoundingClientRect());
    }
    flipRectsRef.current = snapshot.size > 0 ? snapshot : null;
  }, []);

  const setViewMode = useCallback((next: LocalViewMode) => {
    setViewModeState(next);
    writeStoredLocalViewMode(next);
  }, []);

  const updateSortField = useCallback(
    (field: LocalSortField) => {
      captureFlipRects();
      setSortState((prev) => {
        const next = toggleSortField(prev, field);
        writeStoredLocalSort(next);
        return next;
      });
    },
    [captureFlipRects],
  );

  const {
    listing,
    loading,
    error,
    manualOrder,
    statusByPath,
    cloudChecksByPath,
    filteredFolders,
    filteredFiles,
    load,
    refreshVisible,
    setManualOrder,
  } = useLocalSpaceListing({
    onMissingFolder,
    canvasRef,
    spaceId: space.id,
    subpath,
    query,
    sort,
    cloudFilter,
    viewMode,
    onStatsChange,
  });

  const {
    selected,
    setSelected,
    focusedKey,
    setFocusedKey,
    anchorFileKeyRef,
    suppressNextClickRef,
    marqueeBox,
    marqueePortalHost,
    selectionPortalHost,
    toggleSelect,
    cancelPendingClick,
    prepareForDoubleClick,
    handleFileSelectClick,
    handleFolderSelectClick,
    selectedFiles,
  } = useLocalSpaceSelection({
    viewMode,
    listingExists: Boolean(listing?.exists),
    filteredFiles,
    canvasRef,
    itemRefs,
  });

  const {
    renameTarget,
    setRenameTarget,
    inlineRenamePath,
    setInlineRenamePath,
    inlineRenameDraft,
    setInlineRenameDraft,
    inlineRenameBusy,
    inlineRenameInputRef,
    openRename,
    commitInlineRename,
  } = useLocalSpaceRename({
    spaceId: space.id,
    viewMode,
    reload: load,
    setActionError,
  });

  const {
    moveTargetPaths,
    setMoveTargetPaths,
    moveDestination,
    setMoveDestination,
    loadingFolders,
    availableMoveFolders,
    openMoveDialog,
    moveEntriesTo,
  } = useLocalSpaceMove({
    spaceId: space.id,
    subpath,
    busy: busyAction,
    setBusy: setBusyAction,
    reload: load,
    setSelected,
  });

  useEffect(() => {
    setIsScrolled(false);
    setSelected(new Set());
    setFocusedKey(null);
    setInspectedPath(null);
    setPreviewIndex(null);
    setInlineRenamePath(null);
    void load();
  }, [load, refreshSignal]);

  useEffect(() => {
    setInspectedPath(null);
  }, [selected]);

  useEffect(() => {
    if (!inspectorOpen) setInspectedPath(null);
  }, [inspectorOpen]);

  // Smooth FLIP glide after dragging to reorder or switching sort mode.
  useLayoutEffect(() => {
    const prevRects = flipRectsRef.current;
    if (!prevRects) return;
    flipRectsRef.current = null;

    if (skipGridMotion() || itemRefs.current.size > 80) return;
    const moves = [];
    for (const [key, prev] of prevRects.entries()) {
      const el = itemRefs.current.get(key);
      if (!el || typeof el.animate !== "function") continue;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.hypot(dx, dy) < 1.5) continue;
      moves.push({ el, dx, dy });
    }
    playGridMoves(moves);
  }, [filteredFiles]);

  const gridResetKey = `${space.id}\0${subpath}\0${viewMode}\0${filteredFolders.length}\0${filteredFiles.length}\0${sort.field}\0${sort.dir}\0${query}`;
  useGridColumnFlip(
    gridContainerRef, itemRefs,
    viewMode === "grid" && Boolean(listing?.exists) && !error &&
      filteredFolders.length + filteredFiles.length <= 80,
    gridResetKey,
  );

  const imageWarmup = useMemo(() => new LocalImageWarmup(), [space.id, subpath]);
  const warmupRevision = useRef(0);
  useEffect(() => () => {
    warmupRevision.current++;
    imageWarmup.clear();
  }, [imageWarmup]);

  const prepareImage = (file: LocalFileEntry) => {
    const revision = ++warmupRevision.current;
    // Limit speculative work only. Large originals still open at full resolution.
    if (
      fileKind(file.name) !== "image" ||
      file.size > 24 * 1024 * 1024 ||
      (file.width && file.height && file.width * file.height > 24_000_000)
    ) {
      imageWarmup.clear();
      return;
    }
    void mediaUrl(api.localFileUrl(space.id, file.relativePath)).then((src) => {
      if (warmupRevision.current === revision) imageWarmup.prime(src);
    }).catch(() => {});
  };

  // Debounce keyboard selection. Only a selection change should schedule a
  // read, even when closing a preview leaves the same file selected.
  const selectedFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
  const prepareSelection = useEffectEvent(() => {
    if (selectedFile && previewIndex === null) prepareImage(selectedFile);
  });
  useEffect(() => {
    if (!selectedFile) return;
    const timer = window.setTimeout(() => prepareSelection(), 90);
    return () => window.clearTimeout(timer);
  }, [selectedFile]);

  const previewFile =
    previewIndex !== null && previewIndex >= 0 && previewIndex < filteredFiles.length
      ? filteredFiles[previewIndex]!
      : null;

  const previewEntries = useMemo<FileEntry[]>(
    () =>
      filteredFiles.map((f) => ({
        key: f.relativePath,
        name: f.name,
        size: f.size,
        lastModified: f.lastModified,
      })),
    [filteredFiles],
  );

  const previewEntry =
    previewIndex !== null && previewIndex >= 0 && previewIndex < previewEntries.length
      ? previewEntries[previewIndex]!
      : null;

  const { importing, dropActive, handleImportFiles, dropZoneHandlers } =
    useLocalSpaceImport({
      spaceId: space.id,
      spaceName: space.name,
      subpath,
      reload: load,
    });

  const duplicateEntry = useCallback(
    async (relativePath: string) => {
      if (busyAction) return;
      setBusyAction(true);
      try {
        const res = await api.duplicateLocalEntry(space.id, relativePath);
        notify(t("已创建本地副本「{name}」", { name: res.name }), "success");
        void load(true);
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setBusyAction(false);
      }
    },
    [busyAction, load, space.id, t],
  );

  const fileByPath = useMemo(() => {
    const map = new Map<string, LocalFileEntry>();
    for (const file of listing?.files ?? []) {
      map.set(file.relativePath, file);
    }
    return map;
  }, [listing?.files]);

  const inspectedFile = inspectedPath ? fileByPath.get(inspectedPath) ?? null : null;
  const inspectorFiles = useMemo(
    () => (inspectedFile ? [inspectedFile] : selectedFiles),
    [inspectedFile, selectedFiles],
  );

  const {
    promotePaths,
    setPromotePaths,
    promoteMode,
    promoteConnId,
    setPromoteConnId,
    promoteBucket,
    setPromoteBucket,
    promoteDir,
    setPromoteDir,
    promoteAction,
    setPromoteAction,
    promotePlan,
    promoteBuckets,
    promoteConn,
    promoteSelectedPublicUrl,
    promoteLinkStats,
    openPromoteDialog,
    handleCopyCloudLink,
    confirmPromote,
  } = useLocalSpacePromote({
    spaceId: space.id,
    activeConnectionId,
    connections,
    bucketsByConnection,
    fileByPath,
    busy: busyAction,
    setBusy: setBusyAction,
    reload: load,
    setSelected,
    setPreviewIndex,
    onRemoteMutated,
  });

  const {
    deleteTarget,
    setDeleteTarget,
    requestDeleteFiles,
    requestDeleteFolder,
    confirmDelete,
  } = useLocalSpaceDelete({
    report,
    spaceName: space.name,
    spaceId: space.id,
    busy: busyAction,
    setBusy: setBusyAction,
    reload: load,
    setSelected,
    setPreviewIndex,
  });

  const {
    dropFolderTarget,
    draggingPaths,
    reorderDropTarget,
    reorderStatus,
    resetDragState,
    commitReorder,
    startLocalDrag,
    endLocalDrag,
    handleFileDragOver,
    handleFileDragLeave,
    handleFileDrop,
    startLocalFolderDrag,
    handleFolderDragOver,
    handleFolderDragLeave,
    handleFolderDrop,
  } = useLocalSpaceDrag({
    spaceId: space.id,
    subpath,
    files: listing?.files ?? [],
    manualOrder,
    setManualOrder,
    sort,
    setSort: setSortState,
    selected,
    fileByPath,
    captureFlipRects,
    reload: load,
    moveEntriesTo,
  });

  useEffect(() => {
    resetDragState();
  }, [resetDragState, refreshSignal, space.id, subpath]);

  useLocalSpaceInspectorTarget({
    onInspectorTargetChange,
    space,
    subpath,
    viewMode,
    selectedFiles: inspectorFiles,
    statusByPath,
    cloudChecksByPath,
    busyAction,
    callbacks: {
      onPreview: (file) => {
        const index = filteredFiles.findIndex(
          (candidate) => candidate.relativePath === file.relativePath,
        );
        if (index >= 0) setPreviewIndex(index);
      },
      onCopyCloudLink: (paths) => void handleCopyCloudLink(paths),
      onPromote: (paths) => openPromoteDialog(paths, "upload"),
      onMove: (paths) => openMoveDialog(paths),
      onDuplicate: (path) => void duplicateEntry(path),
      onRename: (path, name) => openRename(path, name),
      onReveal: (path) => void api.revealLocalEntry(space.id, path),
      onDelete: (files) => requestDeleteFiles(files),
      onOpenRemoteLocation,
      onReceiptMutated: () => {
        for (const file of inspectorFiles) {
          file.uploads.forEach(receipt => receiptChecks.invalidate(receipt));
        }
        void load(true);
      },
    },
  });

  useLocalSpaceShortcuts({
    cancelPendingClick,
    previewIndex,
    inlineRenamePath,
    filteredFiles,
    filteredFolders,
    selectedFiles,
    selected,
    focusedKey,
    viewMode,
    inspectorOpen,
    canvasRef,
    windowRef,
    localSearchInputRef,
    anchorFileKeyRef,
    setSelected,
    setFocusedKey,
    setPreviewIndex,
    onSubpathChange,
    openRename,
    requestDeleteFiles,
    requestDeleteFolder,
    commitReorder,
  });

  const allSelectedUploaded = useMemo(
    () => selectedFiles.length > 0 && selectedFiles.every((f) => f.uploads.length > 0),
    [selectedFiles],
  );
  const hasActiveFilter = query.trim().length > 0 || cloudFilter !== "all";
  const allSelected =
    filteredFiles.length > 0 && filteredFiles.every((f) => selected.has(f.relativePath));
  const someSelected = filteredFiles.some((f) => selected.has(f.relativePath));

  const openNewFolder = () => {
    setActionError(null);
    setNewFolderOpen(true);
  };

  const refreshListing = () => {
    void refreshVisible();
  };

  const workspace: LocalSpaceWorkspace = {
    content: {
      space,
      subpath,
      listing,
      error,
      loading,
      hasActiveFilter,
      files: filteredFiles,
      folders: filteredFolders,
      statusByPath,
    },
    view: {
      viewMode,
      sort,
      sortLabels: SORT_LABELS,
      masonrySize,
      inspectorKey: inspectorFiles.length === 1 ? `file:${inspectorFiles[0].relativePath}` : undefined,
      onCanvasScroll: setIsScrolled,
      setQuery,
      setCloudFilter,
      setViewMode,
      updateSortField,
      setPreviewIndex,
      clearFilters: () => {
        setQuery("");
        setCloudFilter("all");
      },
      openNewFolder,
      openImportPicker: () => fileInputRef.current?.click(),
      refresh: refreshListing,
    },
    selection: {
      selected,
      focusedKey,
      allSelected,
      someSelected,
      selectedFiles,
      allSelectedUploaded,
      inlineRenamePath,
      inlineRenameDraft,
      inlineRenameBusy,
      setSelected,
      setFocusedKey,
      setInlineRenamePath,
      setInlineRenameDraft,
      toggleSelect,
      cancelPendingClick,
      prepareForDoubleClick,
      handleFileSelectClick(file, index, event) {
        if (event.detail === 1 && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          prepareImage(file);
        }
        handleFileSelectClick(file, index, event);
      },
      handleFolderSelectClick,
      commitInlineRename,
    },
    drag: {
      dropFolderTarget,
      draggingPaths,
      reorderDropTarget,
      startLocalDrag,
      endLocalDrag,
      handleFileDragOver,
      handleFileDragLeave,
      handleFileDrop,
      startLocalFolderDrag,
      handleFolderDragOver,
      handleFolderDragLeave,
      handleFolderDrop,
    },
    canvas: {
      canvasRef,
      gridContainerRef,
      windowRef,
      itemRefs,
      inlineRenameInputRef,
      suppressNextClickRef,
      anchorFileKeyRef,
      fileInputRef,
      marqueeBox,
      marqueePortalHost,
    },
    actions: {
      onSubpathChange,
      openMoveDialog,
      openRename,
      duplicateEntry,
      requestDeleteFiles,
      requestDeleteFolder,
      handleCopyCloudLink,
      openPromoteDialog,
      openInspector: onOpenInspector,
      inspectFile: (file) => {
        setInspectedPath(file.relativePath);
        onOpenInspector?.();
      },
      openExternalUrl,
      revealLocalEntry: api.revealLocalEntry,
    },
  };

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      {...dropZoneHandlers}
    >
      <p role="status" className="sr-only">
        {reorderStatus}
      </p>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleImportFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <LocalSpaceToolbar
        query={query}
        onQueryChange={setQuery}
        searchInputRef={localSearchInputRef}
        isScrolled={isScrolled}
        sort={sort}
        onSort={updateSortField}
        cloudFilter={cloudFilter}
        onCloudFilter={setCloudFilter}
        viewMode={viewMode}
        viewOptions={LOCAL_VIEW_OPTIONS}
        onViewMode={setViewMode}
        onNewFolder={openNewFolder}
        loading={loading}
        onRefresh={refreshListing}
        importing={importing}
        onImport={() => fileInputRef.current?.click()}
        sortLabels={SORT_LABELS}
      />

      {/* External Finder drag-and-drop frosted overlay (exact match to FileBrowserView) */}
      <LocalSpaceDropOverlay
        active={dropActive}
        portalHost={document.body}
        folderName={subpath ? subpath.split("/").pop() ?? space.name : space.name}
      />

      <LocalSpaceWorkspaceProvider value={workspace}>
        <LocalSpaceCanvas />
      </LocalSpaceWorkspaceProvider>
      {/* Multi-select floating pill bar (hidden while Inspector or Preview is open) */}
      <LocalSpaceSelectionBar
        portalHost={selectionPortalHost}
        selectedCount={inspectorOpen || previewIndex !== null ? 0 : selected.size}
        allSelectedUploaded={allSelectedUploaded}
        busy={busyAction}
        onMove={() => openMoveDialog(Array.from(selected))}
        onCopyLink={() => void handleCopyCloudLink(Array.from(selected))}
        onUpload={() => openPromoteDialog(Array.from(selected), "upload")}
        onDelete={() => requestDeleteFiles(selectedFiles)}
        onClear={() => setSelected(new Set())}
      />

      <LocalSpaceNewFolderDialog
        open={newFolderOpen}
        onClose={() => setNewFolderOpen(false)}
        spaceId={space.id}
        subpath={subpath}
        busy={busyAction}
        setBusy={setBusyAction}
        error={actionError}
        setError={setActionError}
        reload={load}
      />

      <LocalSpaceRenameDialog
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        spaceId={space.id}
        busy={busyAction}
        setBusy={setBusyAction}
        error={actionError}
        setError={setActionError}
        reload={load}
      />

      <LocalSpaceMoveDialog
        spaceName={space.name}
        targetPaths={moveTargetPaths}
        destination={moveDestination}
        availableFolders={availableMoveFolders}
        loadingFolders={loadingFolders}
        busy={busyAction}
        onClose={() => setMoveTargetPaths(null)}
        onDestinationChange={setMoveDestination}
        onConfirm={(paths, destination) =>
          moveEntriesTo(paths, destination).then(() => setMoveTargetPaths(null))
        }
      />

      <LocalSpaceDeleteDialog
        target={deleteTarget}
        spaceName={space.name}
        connections={connections}
        busy={busyAction}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      {/* PreviewDialog stays before the promote dialog so promote stacks above it. */}
      <LocalSpacePreviewDialog
        spaceId={space.id}
        spaceName={space.name}
        previewEntry={previewEntry}
        previewEntries={previewEntries}
        previewFile={previewFile}
        imageWarmup={imageWarmup}
        filteredFiles={filteredFiles}
        setPreviewIndex={setPreviewIndex}
        setSelected={setSelected}
        onOpenInspector={onOpenInspector}
        openPromoteDialog={openPromoteDialog}
        handleCopyCloudLink={handleCopyCloudLink}
      />

      <LocalSpacePromoteDialog
        connections={connections}
        bucketsByConnection={bucketsByConnection}
        promotePaths={promotePaths}
        setPromotePaths={setPromotePaths}
        promoteMode={promoteMode}
        promoteConnId={promoteConnId}
        setPromoteConnId={setPromoteConnId}
        promoteBucket={promoteBucket}
        setPromoteBucket={setPromoteBucket}
        promoteDir={promoteDir}
        setPromoteDir={setPromoteDir}
        promoteAction={promoteAction}
        setPromoteAction={setPromoteAction}
        promotePlan={promotePlan}
        promoteBuckets={promoteBuckets}
        promoteConn={promoteConn}
        promoteSelectedPublicUrl={promoteSelectedPublicUrl}
        promoteLinkStats={promoteLinkStats}
        busy={busyAction}
        confirmPromote={confirmPromote}
      />
    </div>
  );
}
