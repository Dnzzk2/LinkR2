import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  CloudUpload,
  CopyPlus,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Info,
  LayoutGrid,
  Link as LinkIcon,
  List,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { FolderIcon } from "@/components/Icons";
import type { LocalInspectorTarget } from "@/components/InspectorDrawer";
import { LocalMasonryWall } from "@/components/LocalMasonryWall";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { LocalSpaceDialogs } from "@/components/LocalSpaceDialogs";
import { LocalSpaceToolbar } from "@/components/LocalSpaceToolbar";
import { useGridColumnFlip } from "@/hooks/useGridColumnFlip";
import {
  invalidateLocalFolderPreview,
  LocalFinderFileArt,
  LocalFolderArt,
  LocalFolderClipDefs,
} from "@/components/LocalSpaceFolderArt";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { type SegmentedOption } from "@/components/SegmentedControl";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
  wasContextMenuJustClosed,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { attachGridMarquee, type MarqueeBox } from "@/lib/gridMarquee";
import { MASONRY_DEFAULT_ROW_HEIGHT } from "@/lib/localMasonry";
import {
  computeReorderedNames,
  filterAndSortLocalFiles,
  filterAndSortLocalFolders,
  LOCAL_DRAG_MIME,
  localFileTypeLabel,
  readStoredLocalSort,
  readStoredLocalViewMode,
  summarizeLocalDirectory,
  toggleSortField,
  writeStoredLocalSort,
  writeStoredLocalViewMode,
  type LocalCloudFilter,
  type LocalDirectoryStats,
  type LocalSortField,
  type LocalSortState,
  type LocalViewMode,
} from "@/lib/localSort";
import {
  isAssociationErrorMessage,
  localMaterialStatus,
  receiptIdentity,
  type LocalCloudCheck,
  type LocalMaterialStatus,
} from "@/lib/localStatus";
import { copyReceiptLink, reportPromotion } from "@/lib/localPromotion";
import { notify } from "@/lib/notify";
import { resolvePublicBaseUrl } from "@/lib/paths";
import { openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type {
  BucketInfo,
  ConnectionInfo,
  FileEntry,
  LocalFileEntry,
  LocalFolderEntry,
  LocalListing,
  LocalSpaceSummary,
  UploadReceipt,
} from "@/types";

const LOCAL_FOLDER_DRAG_MIME = "application/x-linkr2-local-folder-move";

function WaterfallIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="5" height="7" rx="1.2" />
      <rect x="2" y="11" width="5" height="3" rx="1" />
      <rect x="9" y="2" width="5" height="4" rx="1" />
      <rect x="9" y="8" width="5" height="6" rx="1.2" />
    </svg>
  );
}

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
  space: LocalSpaceSummary;
  subpath: string;
  onSubpathChange: (next: string) => void;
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

function parentSubpathOf(subpath: string): string {
  const clean = subpath.replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(0, idx) : "";
}

export function LocalSpaceView({
  space,
  subpath,
  onSubpathChange,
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
  const [listing, setListing] = useState<LocalListing | null>(null);
  const [cloudChecksByPath, setCloudChecksByPath] = useState<
    ReadonlyMap<string, ReadonlyMap<string, LocalCloudCheck>>
  >(() => new Map());
  const cloudCheckEpochRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [isScrolled, setIsScrolled] = useState(false);
  const localSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [viewMode, setViewModeState] = useState<LocalViewMode>(readStoredLocalViewMode);
  const [sort, setSortState] = useState<LocalSortState>(readStoredLocalSort);
  const [manualOrder, setManualOrder] = useState<string[]>([]);
  const [cloudFilter, setCloudFilter] = useState<LocalCloudFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [dropFolderTarget, setDropFolderTarget] = useState<string | null>(null);
  const [draggingPaths, setDraggingPaths] = useState<Set<string>>(() => new Set());
  const [reorderDropTarget, setReorderDropTarget] = useState<{
    path: string;
    position: "before" | "after";
  } | null>(null);
  const [reorderStatus, setReorderStatus] = useState("");
  const [importing, setImporting] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  // Inline rename state (used in list view)
  const [inlineRenamePath, setInlineRenamePath] = useState<string | null>(null);
  const [inlineRenameDraft, setInlineRenameDraft] = useState("");
  const [inlineRenameBusy, setInlineRenameBusy] = useState(false);
  const inlineRenameInputRef = useRef<HTMLInputElement | null>(null);

  // Dialog states
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ relativePath: string; name: string } | null>(
    null,
  );
  const [moveTargetPaths, setMoveTargetPaths] = useState<string[] | null>(null);
  const [moveDestination, setMoveDestination] = useState("");
  const [allSpaceFolders, setAllSpaceFolders] = useState<string[]>([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [promotePaths, setPromotePaths] = useState<string[] | null>(null);
  const [promoteMode, setPromoteMode] = useState<"upload" | "link">("upload");
  const [promoteConnId, setPromoteConnId] = useState("");
  const [promoteBucket, setPromoteBucket] = useState("");
  const [promoteDir, setPromoteDir] = useState("");
  const [promoteTrashLocal, setPromoteTrashLocal] = useState(false);
  const quickUploadDefaultRef = useRef<{
    connectionId?: string;
    bucket?: string;
    directory?: string;
  } | null>(null);

  // One-step dual delete confirmation dialog (default strictly local macOS Trash)
  const [deleteTarget, setDeleteTarget] = useState<{
    paths: string[];
    names: string[];
    receipts: UploadReceipt[];
    isFolder?: boolean;
  } | null>(null);
  const [alsoDeleteRemote, setAlsoDeleteRemote] = useState(false);

  // Marquee selection refs (shared with ObjectsGrid's marquee engine)
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const anchorFileKeyRef = useRef<string | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const [marqueePortalHost, setMarqueePortalHost] = useState<HTMLElement | null>(null);
  const [selectionPortalHost, setSelectionPortalHost] = useState<HTMLElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);

  const captureFlipRects = useCallback(() => {
    if (
      typeof window === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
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

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await api.listLocal(space.id, subpath);
        setListing(res);
        setManualOrder(res.manualOrder ?? []);
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setLoading(false);
      }
    },
    [space.id, subpath],
  );

  useEffect(() => {
    setIsScrolled(false);
    setSelected(new Set());
    setFocusedKey(null);
    setPreviewIndex(null);
    setInlineRenamePath(null);
    setDraggingPaths(new Set());
    setReorderDropTarget(null);
    void load();
  }, [load, refreshSignal]);

  // Verify cloud receipts in the background. The epoch prevents a slower
  // request from a previous directory listing from changing current badges.
  useEffect(() => {
    const files = listing?.files ?? [];
    const epoch = ++cloudCheckEpochRef.current;
    const initial = new Map<string, ReadonlyMap<string, LocalCloudCheck>>();
    const queue = files.flatMap((file) => {
      if (file.uploads.length === 0) return [];
      initial.set(
        file.relativePath,
        new Map(
          file.uploads.map((receipt) => [
            receiptIdentity(receipt),
            { status: "checking" as const },
          ]),
        ),
      );
      return file.uploads.map((receipt) => ({
        path: file.relativePath,
        receiptId: receiptIdentity(receipt),
        receipt,
      }));
    });
    setCloudChecksByPath(initial);
    if (queue.length === 0) return;

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const item = queue[cursor++];
        if (!item) return;
        let check: LocalCloudCheck;
        try {
          const result = await api.verifyLocalReceipt(
            item.receipt.connectionId,
            item.receipt.bucket,
            item.receipt.key,
          );
          check = {
            status: result.status,
            message: result.message,
            associationIssue:
              result.status === "error" && isAssociationErrorMessage(result.message),
          };
        } catch (cause) {
          const message = messageOf(cause);
          check = {
            status: "error",
            message,
            associationIssue: isAssociationErrorMessage(message),
          };
        }
        if (cloudCheckEpochRef.current !== epoch) return;
        setCloudChecksByPath((previous) => {
          const next = new Map(previous);
          next.set(
            item.path,
            new Map([...(next.get(item.path) ?? new Map()), [item.receiptId, check]]),
          );
          return next;
        });
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, () => worker()),
    );
    return () => {
      if (cloudCheckEpochRef.current === epoch) cloudCheckEpochRef.current += 1;
    };
  }, [listing?.files]);

  const statusByPath = useMemo<ReadonlyMap<string, LocalMaterialStatus>>(() => {
    const result = new Map<string, LocalMaterialStatus>();
    for (const file of listing?.files ?? []) {
      const checks = file.uploads.map(
        (receipt) =>
          cloudChecksByPath.get(file.relativePath)?.get(receiptIdentity(receipt)) ?? {
            status: "unknown" as const,
          },
      );
      result.set(file.relativePath, localMaterialStatus(file, checks));
    }
    return result;
  }, [listing?.files, cloudChecksByPath]);

  const filteredFolders = useMemo(
    () => filterAndSortLocalFolders(listing?.folders ?? [], query, sort),
    [listing?.folders, query, sort],
  );
  const activeStatusFilter = cloudFilter === "all" ? null : statusByPath;

  const filteredFiles = useMemo(
    () =>
      filterAndSortLocalFiles(listing?.files ?? [], {
        query,
        sort,
        cloudFilter,
        manualOrder,
        statusByPath,
      }),
    [listing?.files, query, sort, cloudFilter, manualOrder, activeStatusFilter],
  );

  // Smooth FLIP glide after dragging to reorder or switching sort mode.
  useLayoutEffect(() => {
    const prevRects = flipRectsRef.current;
    if (!prevRects) return;
    flipRectsRef.current = null;

    for (const [key, prev] of prevRects.entries()) {
      const el = itemRefs.current.get(key);
      if (!el || typeof el.animate !== "function") continue;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.hypot(dx, dy) < 1.5) continue;
      el.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
        {
          duration: 240,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        },
      );
    }
  }, [filteredFiles]);

  const gridResetKey = `${space.id}\0${subpath}\0${viewMode}\0${filteredFolders.length}\0${filteredFiles.length}\0${sort.field}\0${sort.dir}\0${query}`;
  useGridColumnFlip(gridContainerRef, itemRefs, viewMode === "grid", gridResetKey);

  const directoryStats = useMemo<LocalDirectoryStats | null>(() => {
    if (!listing || !listing.exists) return null;
    const filtering = query.trim().length > 0 || cloudFilter !== "all";
    return {
      ...summarizeLocalDirectory(listing.folders, listing.files, statusByPath),
      viewMode,
      filteredLabel: filtering
        ? `匹配 ${filteredFolders.length + filteredFiles.length} / ${listing.folders.length + listing.files.length} 项`
        : undefined,
    };
  }, [listing, statusByPath, viewMode, query, cloudFilter, filteredFolders.length, filteredFiles.length]);

  useEffect(() => {
    onStatsChange?.(directoryStats);
  }, [directoryStats, onStatsChange]);

  useEffect(() => () => onStatsChange?.(null), [onStatsChange]);

  // Keep marquee selection snapshot fresh without re-binding listeners
  const marqueeItems = useMemo(
    () => filteredFiles.map((f) => ({ key: f.relativePath })),
    [filteredFiles],
  );
  const latestSelectionRef = useRef({
    selected,
    sortedFiles: marqueeItems,
    onSelectSet: setSelected,
  });
  latestSelectionRef.current = {
    selected,
    sortedFiles: marqueeItems,
    onSelectSet: setSelected,
  };

  const scheduleClearSuppressClick = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 80);
  }, []);

  const hasMarqueeCanvas =
    Boolean(listing?.exists) &&
    viewMode !== "list" &&
    filteredFiles.length > 0;

  useEffect(() => {
    if (!hasMarqueeCanvas) {
      setMarqueePortalHost(null);
      setMarqueeBox(null);
      document.documentElement.classList.remove("is-marquee-selecting");
      return;
    }
    const scrollContainer =
      (canvasRef.current?.closest(".app-scroll") as HTMLElement | null) ?? null;
    if (!scrollContainer) return;
    setMarqueePortalHost(scrollContainer);

    return attachGridMarquee(scrollContainer, {
      latestSelectionRef,
      itemRefs,
      anchorFileKey: anchorFileKeyRef,
      suppressNextClickRef,
      cancelPendingClick: () => undefined,
      scheduleClearSuppressClick,
      setFocusedKey,
      setMarqueeBox,
    });
  }, [hasMarqueeCanvas, scheduleClearSuppressClick]);

  useEffect(() => {
    setSelectionPortalHost(
      (canvasRef.current?.closest('[data-stage-column="true"]') as HTMLElement | null) ??
        (canvasRef.current?.closest("main") as HTMLElement | null) ??
        null,
    );
    void api
      .getQuickUploadConfig()
      .then((res) => {
        quickUploadDefaultRef.current = {
          connectionId: res.config.connectionId || undefined,
          bucket: res.config.bucket || undefined,
          directory: res.config.prefix || undefined,
        };
      })
      .catch(() => {
        // Optional hint only.
      });
  }, []);

  useEffect(() => {
    return () => {
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, []);

  // Focus inline rename input cleanly
  useEffect(() => {
    if (!inlineRenamePath) return;
    const frame = requestAnimationFrame(() => {
      const input = inlineRenameInputRef.current;
      if (!input) return;
      input.focus();
      const dot = input.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [inlineRenamePath]);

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

  const handleImportFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const items = Array.from(fileList);
      if (items.length === 0) return;
      setImporting(true);
      let okCount = 0;
      try {
        for (const file of items) {
          await api.importLocalFile(space.id, subpath, file);
          okCount += 1;
        }
        invalidateLocalFolderPreview(space.id, subpath || undefined);
        notify(`已导入 ${okCount} 个文件到「${space.name}」`, "success");
        void load(true);
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setImporting(false);
      }
    },
    [load, space.id, space.name, subpath],
  );

  // Paste clipboard image/file directly into local folder (Cmd+V)
  useEffect(() => {
    function handlePaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;
      const items = event.clipboardData?.items;
      if (!items || items.length === 0) return;

      const stamp = new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .replace("T", "-")
        .slice(0, 15);
      const files: File[] = [];
      let index = 0;
      for (const item of Array.from(items)) {
        if (item.kind !== "file") continue;
        const raw = item.getAsFile();
        if (!raw) continue;
        index += 1;
        const isGeneric =
          !raw.name || /^image\.(png|jpe?g|webp|gif)$/i.test(raw.name);
        const ext =
          raw.type.split("/")[1]?.replace("jpeg", "jpg") ||
          raw.name.split(".").pop() ||
          "png";
        const name = isGeneric
          ? `pasted-${stamp}${index > 1 ? `-${index}` : ""}.${ext}`
          : raw.name;
        files.push(
          isGeneric
            ? new File([raw], name, { type: raw.type || "application/octet-stream" })
            : raw,
        );
      }
      if (files.length === 0) return;
      event.preventDefault();
      void handleImportFiles(files);
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [handleImportFiles]);

  const toggleSelect = (relPath: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const handleFileSelectClick = (
    file: LocalFileEntry,
    index: number,
    event: ReactMouseEvent,
  ) => {
    if (suppressNextClickRef.current || wasContextMenuJustClosed()) return;
    const rowId = `file:${file.relativePath}`;
    setFocusedKey(rowId);

    if (event.shiftKey && anchorFileKeyRef.current) {
      const anchorIdx = filteredFiles.findIndex(
        (f) => f.relativePath === anchorFileKeyRef.current,
      );
      if (anchorIdx >= 0) {
        const [start, end] = anchorIdx < index ? [anchorIdx, index] : [index, anchorIdx];
        const next = new Set(event.metaKey || event.ctrlKey ? selected : []);
        for (let i = start; i <= end; i += 1) {
          next.add(filteredFiles[i]!.relativePath);
        }
        setSelected(next);
        return;
      }
    }

    if (event.metaKey || event.ctrlKey) {
      toggleSelect(file.relativePath);
      anchorFileKeyRef.current = file.relativePath;
      return;
    }

    setSelected(new Set([file.relativePath]));
    anchorFileKeyRef.current = file.relativePath;
  };

  const handleFileContext = (_file: LocalFileEntry) => {
    // Keep left-click selection completely separate from right-click context menu.
  };

  const openRename = (relativePath: string, name: string) => {
    if (viewMode === "list") {
      setInlineRenamePath(relativePath);
      setInlineRenameDraft(name);
      return;
    }
    setActionError(null);
    setRenameTarget({ relativePath, name });
  };

  const commitInlineRename = async (relativePath: string, originalName: string) => {
    const trimmed = inlineRenameDraft.trim();
    if (!trimmed || trimmed === originalName) {
      setInlineRenamePath(null);
      return;
    }
    setInlineRenameBusy(true);
    try {
      await api.renameLocalEntry(space.id, relativePath, trimmed);
      invalidateLocalFolderPreview(space.id);
      setInlineRenamePath(null);
      void load(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setInlineRenameBusy(false);
    }
  };

  const openMoveDialog = (paths: string[]) => {
    if (paths.length === 0) return;
    setMoveTargetPaths(paths);
    setMoveDestination(subpath);
    setLoadingFolders(true);
    void api
      .listLocalFolders(space.id)
      .then((res) => setAllSpaceFolders(res.folders))
      .catch(() => setAllSpaceFolders([]))
      .finally(() => setLoadingFolders(false));
  };

  const moveEntriesTo = useCallback(
    async (paths: string[], targetSubpath: string) => {
      if (paths.length === 0 || busyAction) return;
      setBusyAction(true);
      try {
        const res = await api.moveLocalEntries(space.id, paths, targetSubpath);
        if (res.moved.length > 0) {
          invalidateLocalFolderPreview(space.id);
          const targetName = targetSubpath ? targetSubpath.split("/").pop() || targetSubpath : "根目录";
          notify(`已移动 ${res.moved.length} 项到「${targetName}」`, "success");
          setSelected(new Set());
          void load(true);
        }
        if (res.errors.length > 0) {
          notify(res.errors[0]!.message, "error");
        }
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setBusyAction(false);
      }
    },
    [busyAction, load, space.id],
  );

  const duplicateEntry = useCallback(
    async (relativePath: string) => {
      if (busyAction) return;
      setBusyAction(true);
      try {
        const res = await api.duplicateLocalEntry(space.id, relativePath);
        invalidateLocalFolderPreview(space.id, subpath || undefined);
        notify(`已创建本地副本：${res.name}`, "success");
        void load(true);
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setBusyAction(false);
      }
    },
    [busyAction, load, space.id, subpath],
  );

  const fileByPath = useMemo(() => {
    const map = new Map<string, LocalFileEntry>();
    for (const file of listing?.files ?? []) {
      map.set(file.relativePath, file);
    }
    return map;
  }, [listing?.files]);

  const openPromoteDialog = useCallback(
    (paths: string[], mode: "upload" | "link" = "upload") => {
      if (paths.length === 0) return;
      const quick = quickUploadDefaultRef.current;
      let cid = "";
      let defaultBkt = "";
      let defaultDir = "";

      if (mode === "link" && quick?.connectionId && quick?.bucket) {
        const quickConn = connections.find((c) => c.id === quick.connectionId);
        const quickBuckets = quickConn ? bucketsByConnection[quickConn.id] ?? [] : [];
        if (quickConn && quickBuckets.some((b) => b.name === quick.bucket)) {
          cid = quickConn.id;
          defaultBkt = quick.bucket;
          defaultDir = quick.directory?.trim() ?? "";
        }
      }

      if (!cid) {
        const defaultConn =
          connections.find((c) => c.id === activeConnectionId) ?? connections[0] ?? null;
        cid = defaultConn?.id ?? "";
        const bucketList = cid ? bucketsByConnection[cid] ?? [] : [];
        const publicBucket =
          mode === "link" && defaultConn
            ? bucketList.find((b) => Boolean(resolvePublicBaseUrl(defaultConn, b.name)))?.name
            : undefined;
        defaultBkt = publicBucket || defaultConn?.bucket || bucketList[0]?.name || "";
      }

      setPromoteMode(mode);
      setPromoteConnId(cid);
      setPromoteBucket(defaultBkt);
      setPromoteDir(defaultDir);
      setPromoteTrashLocal(false);
      setPromotePaths(paths);
    },
    [activeConnectionId, bucketsByConnection, connections],
  );

  const handleCopyCloudLink = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0 || busyAction) return;
      const localOnly = paths.filter((p) => (fileByPath.get(p)?.uploads.length ?? 0) === 0);

      // Never upload local-only files silently behind the user's back:
      // prompt clearly and let the user pick the target R2 bucket first.
      if (localOnly.length > 0) {
        openPromoteDialog(paths, "link");
        return;
      }

      setBusyAction(true);
      try {
        const res = await api.promoteLocalFiles({
          spaceId: space.id,
          relativePaths: paths,
          reuseExistingLink: true,
          copyClipboard: true,
        });
        await reportPromotion(res);
        if (res.errors.length) void load(true);
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setBusyAction(false);
      }
    },
    [busyAction, fileByPath, load, openPromoteDialog, space.id],
  );

  const confirmPromote = async () => {
    if (!promotePaths || promotePaths.length === 0 || busyAction) return;
    if (!promoteConnId || !promoteBucket) {
      notify("请先选择目标连接与存储桶。", "error");
      return;
    }
    setBusyAction(true);
    try {
      const target = {
        connectionId: promoteConnId,
        bucket: promoteBucket,
        directory: promoteDir.trim(),
      };

      const reusePaths = promoteMode === "link"
        ? promotePaths.filter((path) => (fileByPath.get(path)?.uploads.length ?? 0) > 0)
        : [];
      const res = await api.promoteLocalFiles({
        spaceId: space.id,
        relativePaths: promotePaths,
        target,
        trashLocalAfter: promoteMode === "upload" && promoteTrashLocal,
        reusePaths,
        copyClipboard: true,
      });
      await reportPromotion(res);
      setPromotePaths(null);
      setSelected(new Set(res.errors.map((error) => error.path)));
      if (res.items.some((item) => !item.reusedExisting)) onRemoteMutated();
      if (res.items.some((item) => item.trashedLocal)) {
        invalidateLocalFolderPreview(space.id);
        setPreviewIndex(null);
      }
      void load(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBusyAction(false);
    }
  };

  const requestDeleteFiles = useCallback(
    (files: LocalFileEntry[]) => {
      if (files.length === 0) return;
      const allReceipts: UploadReceipt[] = [];
      const seen = new Set<string>();
      for (const file of files) {
        for (const u of file.uploads) {
          const sig = `${u.connectionId}::${u.bucket}::${u.key}`;
          if (!seen.has(sig)) {
            seen.add(sig);
            allReceipts.push(u);
          }
        }
      }
      // Single file with zero cloud receipts: move straight to macOS Trash (recoverable!) without friction.
      if (files.length === 1 && allReceipts.length === 0) {
        void (async () => {
          try {
            const res = await api.deleteLocalEntries(space.id, [files[0]!.relativePath]);
            if (!res.trashed.includes(files[0]!.relativePath)) {
              throw new Error(res.localErrors[0]?.message ?? "本地文件未移入废纸篓。");
            }
            invalidateLocalFolderPreview(space.id);
            notify(`已移入废纸篓：${files[0]!.name}`, "success");
            setSelected((prev) => {
              const next = new Set(prev);
              next.delete(files[0]!.relativePath);
              return next;
            });
            setPreviewIndex(null);
            void load(true);
          } catch (cause) {
            notify(messageOf(cause), "error");
          }
        })();
        return;
      }
      setAlsoDeleteRemote(false);
      setDeleteTarget({
        paths: files.map((f) => f.relativePath),
        names: files.map((f) => f.name),
        receipts: allReceipts,
      });
    },
    [load, space.id],
  );

  const requestDeleteFolder = (folder: LocalFolderEntry) => {
    setAlsoDeleteRemote(false);
    setDeleteTarget({
      paths: [folder.relativePath],
      names: [folder.name],
      receipts: [],
      isFolder: true,
    });
  };

  const confirmDelete = async () => {
    if (!deleteTarget || busyAction) return;
    setBusyAction(true);
    try {
      const remotes = alsoDeleteRemote
        ? deleteTarget.receipts.map((r) => ({
            connectionId: r.connectionId,
            bucket: r.bucket,
            key: r.key,
          }))
        : [];
      const res = await api.deleteLocalEntries(space.id, deleteTarget.paths, remotes);
      invalidateLocalFolderPreview(space.id);
      if (res.remoteDeleted > 0) {
        onRemoteMutated();
        notify(
          `已将 ${res.trashed.length} 项移入废纸篓，并同步删除 ${res.remoteDeleted} 个云端副本`,
          "success",
        );
      } else if (res.trashed.length > 0) {
        notify(`已将 ${res.trashed.length} 项移入废纸篓`, "success");
      }
      if (res.remoteErrors.length > 0) {
        notify(`有 ${res.remoteErrors.length} 个云端副本删除失败`, "error");
      }
      if (res.localErrors.length > 0) {
        notify(`${res.localErrors.length} 项本地文件未移除。 ${res.localErrors[0]!.message}`, "warning");
      }
      setDeleteTarget(null);
      setSelected(new Set(res.localErrors.map((item) => item.path)));
      setPreviewIndex(null);
      void load(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteRemoteOnly = async (receipt: UploadReceipt) => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await api.deleteLocalRemoteOnly(receipt.connectionId, receipt.bucket, receipt.key);
      notify(`已删除云端副本：${receipt.bucket} / ${receipt.key}`, "success");
      onRemoteMutated();
      await load(true);
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBusyAction(false);
    }
  };

  const isInternalLocalDrag = (dt: DataTransfer) =>
    dt.types.includes(LOCAL_DRAG_MIME) || dt.types.includes(LOCAL_FOLDER_DRAG_MIME);

  const handleDropZoneDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes("Files") && !isInternalLocalDrag(event.dataTransfer)) {
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    }
  };

  const handleDropZoneDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes("Files") && !isInternalLocalDrag(event.dataTransfer)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDropZoneDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes("Files") && !isInternalLocalDrag(event.dataTransfer)) {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDropActive(false);
    }
  };

  const handleDropZoneDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDropActive(false);
    if (isInternalLocalDrag(event.dataTransfer)) return;
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      void handleImportFiles(event.dataTransfer.files);
    }
  };

  const fullSortedFileNames = useMemo(
    () =>
      filterAndSortLocalFiles(listing?.files ?? [], {
        query: "",
        sort,
        cloudFilter: "all",
        manualOrder,
      }).map((f) => f.name),
    [listing?.files, manualOrder, sort],
  );

  const commitReorder = useCallback(
    (draggedPathList: string[], targetFile: LocalFileEntry, position: "before" | "after") => {
      const draggedNames = draggedPathList
        .map((p) => fileByPath.get(p)?.name)
        .filter((name): name is string => Boolean(name));
      const nextOrder = computeReorderedNames(
        fullSortedFileNames,
        draggedNames,
        targetFile.name,
        position,
      );
      if (!nextOrder) return;

      captureFlipRects();
      setManualOrder(nextOrder);

      const switchedToManual = sort.field !== "manual";
      if (switchedToManual) {
        const nextSort: LocalSortState = { field: "manual", dir: "asc" };
        setSortState(nextSort);
        writeStoredLocalSort(nextSort);
        notify("已切换为「手动排序」，顺序已自动保存", "success");
      }

      setReorderStatus(
        `已将 ${draggedNames.length} 项移动到「${targetFile.name}」${position === "before" ? "之前" : "之后"}`,
      );

      void api.saveLocalOrder(space.id, subpath, nextOrder).catch((cause) => {
        notify(messageOf(cause), "error");
        void load(true);
      });
    },
    [captureFlipRects, fileByPath, fullSortedFileNames, load, sort.field, space.id, subpath],
  );

  const startLocalDrag = (event: DragEvent, file: LocalFileEntry) => {
    const paths = selected.has(file.relativePath)
      ? Array.from(selected)
      : [file.relativePath];
    setDraggingPaths(new Set(paths));
    setReorderDropTarget(null);
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData(
      LOCAL_DRAG_MIME,
      JSON.stringify({ spaceId: space.id, relativePaths: paths }),
    );
    event.dataTransfer.setData("text/plain", file.name);
  };

  const endLocalDrag = useCallback(() => {
    setDraggingPaths(new Set());
    setReorderDropTarget(null);
    setDropFolderTarget(null);
  }, []);

  const handleFileDragOver = useCallback(
    (event: DragEvent, targetFile: LocalFileEntry, axis: "vertical" | "horizontal") => {
      if (!event.dataTransfer.types.includes(LOCAL_DRAG_MIME) || draggingPaths.size === 0) {
        return;
      }
      if (draggingPaths.has(targetFile.relativePath)) {
        if (reorderDropTarget?.path === targetFile.relativePath) {
          setReorderDropTarget(null);
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";

      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const position: "before" | "after" =
        axis === "vertical"
          ? event.clientY < rect.top + rect.height / 2
            ? "before"
            : "after"
          : event.clientX < rect.left + rect.width / 2
            ? "before"
            : "after";

      const draggedNames = Array.from(draggingPaths)
        .map((p) => fileByPath.get(p)?.name)
        .filter((name): name is string => Boolean(name));
      const wouldChange = computeReorderedNames(
        fullSortedFileNames,
        draggedNames,
        targetFile.name,
        position,
      );
      if (!wouldChange) {
        if (reorderDropTarget?.path === targetFile.relativePath) {
          setReorderDropTarget(null);
        }
        return;
      }

      if (
        reorderDropTarget?.path !== targetFile.relativePath ||
        reorderDropTarget.position !== position
      ) {
        setReorderDropTarget({ path: targetFile.relativePath, position });
      }
    },
    [draggingPaths, fileByPath, fullSortedFileNames, reorderDropTarget],
  );

  const handleFileDragLeave = useCallback((relativePath: string) => {
    setReorderDropTarget((prev) => (prev?.path === relativePath ? null : prev));
  }, []);

  const handleFileDrop = useCallback(
    (event: DragEvent, targetFile: LocalFileEntry) => {
      if (!event.dataTransfer.types.includes(LOCAL_DRAG_MIME)) return;
      event.preventDefault();
      event.stopPropagation();

      const dropPos =
        reorderDropTarget?.path === targetFile.relativePath
          ? reorderDropTarget.position
          : "before";

      let paths = Array.from(draggingPaths);
      if (paths.length === 0) {
        const raw = event.dataTransfer.getData(LOCAL_DRAG_MIME);
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { spaceId?: string; relativePaths?: string[] };
            if (parsed.spaceId === space.id && Array.isArray(parsed.relativePaths)) {
              paths = parsed.relativePaths;
            }
          } catch {
            // Ignore malformed payload.
          }
        }
      }

      setDraggingPaths(new Set());
      setReorderDropTarget(null);

      if (paths.length > 0) {
        commitReorder(paths, targetFile, dropPos);
      }
    },
    [commitReorder, draggingPaths, reorderDropTarget, space.id],
  );

  const startLocalFolderDrag = (event: DragEvent, folder: LocalFolderEntry) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      LOCAL_FOLDER_DRAG_MIME,
      JSON.stringify({ spaceId: space.id, relativePaths: [folder.relativePath] }),
    );
    event.dataTransfer.setData("text/plain", folder.name);
  };

  const handleFolderDragOver = (event: DragEvent, targetSub: string) => {
    if (!isInternalLocalDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (reorderDropTarget !== null) setReorderDropTarget(null);
    if (dropFolderTarget !== targetSub) setDropFolderTarget(targetSub);
  };

  const handleFolderDragLeave = (targetSub: string) => {
    if (dropFolderTarget === targetSub) setDropFolderTarget(null);
  };

  const handleFolderDrop = (event: DragEvent, targetSub: string) => {
    if (!isInternalLocalDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropFolderTarget(null);
    setDraggingPaths(new Set());
    setReorderDropTarget(null);
    const raw =
      event.dataTransfer.getData(LOCAL_DRAG_MIME) ||
      event.dataTransfer.getData(LOCAL_FOLDER_DRAG_MIME);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { spaceId?: string; relativePaths?: string[] };
      if (parsed.spaceId === space.id && Array.isArray(parsed.relativePaths)) {
        const movable = parsed.relativePaths.filter(
          (p) => p !== targetSub && !targetSub.startsWith(`${p}/`),
        );
        if (movable.length > 0) {
          void moveEntriesTo(movable, targetSub);
        }
      }
    } catch {
      // Ignore malformed payload.
    }
  };

  const selectedFiles = useMemo(
    () => filteredFiles.filter((f) => selected.has(f.relativePath)),
    [filteredFiles, selected],
  );

  // Keep the unified Right Inspector Drawer synced with current local selection.
  const inspectorCallbacksRef = useRef({
    onPreview: (_file: LocalFileEntry) => {},
    onCopyCloudLink: (_paths: string[]) => {},
    onPromote: (_paths: string[]) => {},
    onMove: (_paths: string[]) => {},
    onDuplicate: (_path: string) => {},
    onRename: (_path: string, _name: string) => {},
    onReveal: (_path: string) => {},
    onDelete: (_files: LocalFileEntry[]) => {},
    onOpenRemoteLocation: (_conn: string, _bkt: string, _key: string) => {},
    onDeleteRemoteOnly: (_receipt: UploadReceipt) => {},
    onReceiptMutated: () => {},
  });
  inspectorCallbacksRef.current = {
    onPreview: (file) => {
      const idx = filteredFiles.findIndex((f) => f.relativePath === file.relativePath);
      if (idx >= 0) setPreviewIndex(idx);
    },
    onCopyCloudLink: (paths) => void handleCopyCloudLink(paths),
    onPromote: (paths) => openPromoteDialog(paths, "upload"),
    onMove: (paths) => openMoveDialog(paths),
    onDuplicate: (path) => void duplicateEntry(path),
    onRename: (path, name) => openRename(path, name),
    onReveal: (path) => void api.revealLocalEntry(space.id, path),
    onDelete: (files) => requestDeleteFiles(files),
    onOpenRemoteLocation,
    onDeleteRemoteOnly: (receipt) => void handleDeleteRemoteOnly(receipt),
    onReceiptMutated: () => {
      void load(true);
    },
  };

  useEffect(() => {
    if (!onInspectorTargetChange) return;
    const compactRoot = space.rootPath.replace(/^\/Users\/[^/]+/, "~");
    const folderPath = subpath ? `${compactRoot}/${subpath}` : compactRoot;
    onInspectorTargetChange({
      kind: "local",
      spaceId: space.id,
      spaceName: space.name,
      folderPath,
      onRevealFolder: () => void api.revealLocalEntry(space.id, subpath),
      showThumbnail: viewMode === "list",
      files: selectedFiles,
      statusByPath,
      busyAction,
      onPreview: (f) => inspectorCallbacksRef.current.onPreview(f),
      onCopyCloudLink: (p) => inspectorCallbacksRef.current.onCopyCloudLink(p),
      onPromote: (p) => inspectorCallbacksRef.current.onPromote(p),
      onMove: (p) => inspectorCallbacksRef.current.onMove(p),
      onDuplicate: (p) => inspectorCallbacksRef.current.onDuplicate(p),
      onRename: (p, n) => inspectorCallbacksRef.current.onRename(p, n),
      onReveal: (p) => inspectorCallbacksRef.current.onReveal(p),
      onDelete: (fs) => inspectorCallbacksRef.current.onDelete(fs),
      onOpenRemoteLocation: (c, b, k) =>
        inspectorCallbacksRef.current.onOpenRemoteLocation(c, b, k),
      onDeleteRemoteOnly: (r) => inspectorCallbacksRef.current.onDeleteRemoteOnly(r),
      onReceiptMutated: () => inspectorCallbacksRef.current.onReceiptMutated(),
    });
  }, [busyAction, onInspectorTargetChange, selectedFiles, statusByPath, space.id, space.name, space.rootPath, subpath, viewMode]);

  useEffect(() => () => onInspectorTargetChange?.(null), [onInspectorTargetChange]);

  // Desktop file manager keyboard shortcuts
  const keyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyDownRef.current = (event: KeyboardEvent) => {
    if (previewIndex !== null) return;
    if (inlineRenamePath) return;
    if (document.querySelector('[data-slot="dialog-content"]')) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      if (filteredFiles.length > 0) {
        event.preventDefault();
        setSelected(new Set(filteredFiles.map((f) => f.relativePath)));
      }
      return;
    }

    if (event.key === "/") {
      event.preventDefault();
      localSearchInputRef.current?.focus();
      return;
    }

    if (event.key === "Escape") {
      if (selected.size > 0 || focusedKey) {
        setSelected(new Set());
        setFocusedKey(null);
      }
      return;
    }

    if (
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      (event.key === "ArrowDown" || event.key === "ArrowUp") &&
      (viewMode === "list" || inspectorOpen) &&
      filteredFiles.length > 0
    ) {
      const currentIdx =
        selectedFiles.length === 1
          ? filteredFiles.findIndex((f) => f.relativePath === selectedFiles[0]!.relativePath)
          : focusedKey?.startsWith("file:")
            ? filteredFiles.findIndex((f) => f.relativePath === focusedKey.slice(5))
            : -1;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const nextIdx =
        currentIdx < 0
          ? step > 0
            ? 0
            : filteredFiles.length - 1
          : Math.max(0, Math.min(filteredFiles.length - 1, currentIdx + step));
      const nextFile = filteredFiles[nextIdx];
      if (nextFile) {
        event.preventDefault();
        anchorFileKeyRef.current = nextFile.relativePath;
        setFocusedKey(`file:${nextFile.relativePath}`);
        setSelected(new Set([nextFile.relativePath]));
      }
      return;
    }

    const activeFile =
      focusedKey?.startsWith("file:")
        ? filteredFiles.find((f) => f.relativePath === focusedKey.slice(5))
        : selectedFiles.length === 1
          ? selectedFiles[0]
          : undefined;
    const activeFolder = focusedKey?.startsWith("folder:")
      ? filteredFolders.find((f) => f.relativePath === focusedKey.slice(7))
      : undefined;

    if (event.key === " ") {
      if (activeFile) {
        event.preventDefault();
        const idx = filteredFiles.findIndex((f) => f.relativePath === activeFile.relativePath);
        if (idx >= 0) setPreviewIndex(idx);
      }
      return;
    }

    if (event.key === "Enter") {
      if (activeFolder) {
        event.preventDefault();
        onSubpathChange(activeFolder.relativePath);
      } else if (activeFile) {
        event.preventDefault();
        const idx = filteredFiles.findIndex((f) => f.relativePath === activeFile.relativePath);
        if (idx >= 0) setPreviewIndex(idx);
      }
      return;
    }

    if (event.key === "F2") {
      if (activeFile) {
        event.preventDefault();
        openRename(activeFile.relativePath, activeFile.name);
      } else if (activeFolder) {
        event.preventDefault();
        openRename(activeFolder.relativePath, activeFolder.name);
      }
      return;
    }

    if (
      event.altKey &&
      activeFile &&
      (event.key === "ArrowLeft" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowRight" ||
        event.key === "ArrowDown")
    ) {
      const idx = filteredFiles.findIndex((f) => f.relativePath === activeFile.relativePath);
      if (idx >= 0) {
        const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
        const neighborIdx = backward ? idx - 1 : idx + 1;
        const neighbor = filteredFiles[neighborIdx];
        if (neighbor) {
          event.preventDefault();
          commitReorder([activeFile.relativePath], neighbor, backward ? "before" : "after");
        }
      }
      return;
    }

    if (event.key === "Backspace" || event.key === "Delete") {
      if (selectedFiles.length > 0) {
        event.preventDefault();
        requestDeleteFiles(selectedFiles);
      } else if (activeFolder) {
        event.preventDefault();
        requestDeleteFolder(activeFolder);
      }
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyDownRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const promoteBuckets = promoteConnId ? bucketsByConnection[promoteConnId] ?? [] : [];
  const promoteConn = useMemo(
    () => connections.find((c) => c.id === promoteConnId) ?? null,
    [connections, promoteConnId],
  );
  const promoteSelectedPublicUrl = useMemo(
    () => resolvePublicBaseUrl(promoteConn, promoteBucket),
    [promoteConn, promoteBucket],
  );
  const promoteLinkStats = useMemo(() => {
    if (!promotePaths) return { total: 0, reused: 0, toUpload: 0 };
    let reused = 0;
    for (const p of promotePaths) {
      if ((fileByPath.get(p)?.uploads.length ?? 0) > 0) reused += 1;
    }
    return {
      total: promotePaths.length,
      reused,
      toUpload: promotePaths.length - reused,
    };
  }, [fileByPath, promotePaths]);
  const allSelectedUploaded = useMemo(
    () => selectedFiles.length > 0 && selectedFiles.every((f) => f.uploads.length > 0),
    [selectedFiles],
  );
  const hasPublicHostReceipt = Boolean(
    deleteTarget?.receipts.some((r) => r.isPublicHost),
  );
  const hasActiveFilter = query.trim().length > 0 || cloudFilter !== "all";
  const allSelected =
    filteredFiles.length > 0 && filteredFiles.every((f) => selected.has(f.relativePath));
  const someSelected = filteredFiles.some((f) => selected.has(f.relativePath));

  const renderFileContextMenu = (file: LocalFileEntry, idx: number) => {
    const isMulti = selected.has(file.relativePath) && selected.size > 1;
    if (isMulti) {
      return (
        <ContextMenuContent className="w-56 whitespace-nowrap">
          <ContextMenuItem onSelect={() => void handleCopyCloudLink(Array.from(selected))}>
            <LinkIcon />{" "}
            {allSelectedUploaded
              ? `复制 ${selected.size} 条云端链接`
              : `获取 ${selected.size} 项云端链接…`}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => openPromoteDialog(Array.from(selected), "upload")}>
            <CloudUpload /> 上传 {selected.size} 项到 R2 桶…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => openMoveDialog(Array.from(selected))}>
            <FolderInput /> 移动到文件夹…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onSelect={() => requestDeleteFiles(selectedFiles)}
          >
            <Trash2 /> 将 {selected.size} 项移到废纸篓
            <ContextMenuShortcut>⌫</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      );
    }

    return (
      <ContextMenuContent className="w-56 whitespace-nowrap">
        <ContextMenuItem onSelect={() => setPreviewIndex(idx)}>
          <Eye /> 预览
          <ContextMenuShortcut>Space</ContextMenuShortcut>
        </ContextMenuItem>
        {onOpenInspector ? (
          <ContextMenuItem
            onSelect={() => {
              setSelected(new Set([file.relativePath]));
              onOpenInspector();
            }}
          >
            <Info /> 查看详情
            <ContextMenuShortcut>⌘I</ContextMenuShortcut>
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => void handleCopyCloudLink([file.relativePath])}>
          <LinkIcon /> {file.uploads.length > 0 ? "复制云端链接" : "上传并获取云端链接…"}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openPromoteDialog([file.relativePath], "upload")}>
          <CloudUpload /> 上传 / 归档到 R2 桶…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => openMoveDialog([file.relativePath])}>
          <FolderInput /> 移动到文件夹…
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void duplicateEntry(file.relativePath)}>
          <CopyPlus /> 创建本地副本
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => openRename(file.relativePath, file.name)}>
          <Pencil /> 重命名
          <ContextMenuShortcut>F2</ContextMenuShortcut>
        </ContextMenuItem>
        {file.sourcePageUrl ? (
          <ContextMenuItem onSelect={() => void openExternalUrl(file.sourcePageUrl!)}>
            <ExternalLink /> 打开来源网页
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem
          onSelect={() => void api.revealLocalEntry(space.id, file.relativePath)}
        >
          <FolderOpen /> 在 Finder 中显示
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => requestDeleteFiles([file])}>
          <Trash2 /> 移到废纸篓
          <ContextMenuShortcut>⌫</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    );
  };

  const renderFolderContextMenu = (folder: LocalFolderEntry) => (
    <ContextMenuContent className="w-52 whitespace-nowrap">
      <ContextMenuItem onSelect={() => onSubpathChange(folder.relativePath)}>
        <FolderOpen /> 打开
        <ContextMenuShortcut>↵</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => openMoveDialog([folder.relativePath])}>
        <FolderInput /> 移动到文件夹…
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void duplicateEntry(folder.relativePath)}>
        <CopyPlus /> 创建副本
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => openRename(folder.relativePath, folder.name)}>
        <Pencil /> 重命名
        <ContextMenuShortcut>F2</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => void api.revealLocalEntry(space.id, folder.relativePath)}
      >
        <ExternalLink /> 在 Finder 中打开
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={() => requestDeleteFolder(folder)}>
        <Trash2 /> 移到废纸篓
        <ContextMenuShortcut>⌫</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  );

  const sortArrow = (field: LocalSortField) => {
    if (sort.field !== field) return null;
    return sort.dir === "asc" ? (
      <ArrowUp className="size-3 shrink-0" />
    ) : (
      <ArrowDown className="size-3 shrink-0" />
    );
  };

  const availableMoveFolders = useMemo(() => {
    const moving = moveTargetPaths ?? [];
    return allSpaceFolders.filter((folderPath) => {
      for (const m of moving) {
        if (folderPath === m || folderPath.startsWith(`${m}/`)) return false;
      }
      return true;
    });
  }, [allSpaceFolders, moveTargetPaths]);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      onDragEnter={handleDropZoneDragEnter}
      onDragOver={handleDropZoneDragOver}
      onDragLeave={handleDropZoneDragLeave}
      onDrop={handleDropZoneDrop}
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
        onNewFolder={() => { setActionError(null); setNewFolderOpen(true); }}
        loading={loading}
        onRefresh={() => { invalidateLocalFolderPreview(space.id); void load(); }}
        importing={importing}
        onImport={() => fileInputRef.current?.click()}
        sortLabels={SORT_LABELS}
      />

      {/* External Finder drag-and-drop frosted overlay (exact match to FileBrowserView) */}
      {dropActive
        ? createPortal(
            <div
              data-drag-overlay="true"
              aria-live="polite"
              className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/72 p-6 backdrop-blur-md animate-in fade-in-0 duration-150 motion-reduce:animate-none"
            >
              <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[var(--brand)]/60 bg-card/95 px-10 py-8 text-center shadow-xl animate-in zoom-in-[0.97] duration-200 ease-[var(--ease-out-strong)] motion-reduce:animate-none">
                <span className="flex size-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
                  <Upload className="size-5" />
                </span>
                <div>
                  <p className="text-sm font-medium text-foreground">
                    松手即可保存到「{subpath ? subpath.split("/").pop() : space.name}」
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    仅保存在本机磁盘文件夹，不会自动上传到云端
                  </p>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Scrollable file canvas strictly below the pinned toolbar */}
      <ScrollArea
        provideMainContext
        className="min-h-0 flex-1"
        viewportClassName="app-scroll relative"
        viewportProps={{
          onScroll: (event) => setIsScrolled(event.currentTarget.scrollTop > 4),
        }}
      >
        <div className="app-stage-rail flex min-h-full w-full flex-col px-5 pt-1 pb-20 md:px-7">
      {/* Main file canvas with background right-click ContextMenu */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={canvasRef}
            className="flex flex-1 flex-col select-none"
            onClick={(event) => {
              if (suppressNextClickRef.current || wasContextMenuJustClosed()) return;
              const target = event.target as HTMLElement | null;
              if (
                target?.closest(
                  '[data-grid-item="true"], tr, button, a, input, [role="checkbox"], [role="menu"], [role="menuitem"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"], [data-selection-bar="true"]',
                )
              ) {
                return;
              }
              setFocusedKey(null);
              anchorFileKeyRef.current = null;
              if (selected.size > 0) setSelected(new Set());
            }}
          >
            {listing && !listing.exists ? (
              <div className="flex min-h-[320px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
                  <FolderOpen className="size-5" />
                </span>
                <p className="text-sm font-medium text-foreground">本地文件夹路径不存在</p>
                <p className="max-w-md font-mono text-xs text-muted-foreground">
                  {space.rootPath}
                </p>
                <p className="max-w-sm text-xs text-muted-foreground">
                  文件夹可能已在 Finder 中被移动或删除，你可以从侧边栏右键取消关联。
                </p>
              </div>
            ) : error ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
                {error}
              </div>
            ) : loading && !listing ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="aspect-[4/3] animate-pulse rounded-xl bg-muted/60"
                  />
                ))}
              </div>
            ) : filteredFiles.length === 0 && filteredFolders.length === 0 ? (
              /* Clean desktop empty canvas — matches R2 BucketEmptyState (no giant dashed box) */
              <div className="flex min-h-[340px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <FolderIcon size={18} aria-hidden="true" />
                </span>
                <p className="text-sm font-medium text-foreground">
                  {hasActiveFilter ? "没有匹配的项目" : "这里还是空的"}
                </p>
                <p className="max-w-80 text-xs leading-relaxed text-muted-foreground">
                  {hasActiveFilter
                    ? "换个关键词或重置筛选范围试试。"
                    : "拖入文件、按 ⌘V 粘贴，或用浏览器插件 Option+右键采集到此本地目录。"}
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {hasActiveFilter ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setQuery("");
                        setCloudFilter("all");
                      }}
                    >
                      清除筛选
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload className="size-3.5" />
                        导入文件
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setActionError(null);
                          setNewFolderOpen(true);
                        }}
                      >
                        <FolderPlus className="size-3.5" />
                        新建文件夹
                      </Button>
                      {subpath ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onSubpathChange(parentSubpathOf(subpath))}
                        >
                          <ChevronLeft className="size-3.5" />
                          返回上一级
                        </Button>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ) : viewMode === "grid" ? (
              /* ==================== MODE A: Finder / R2 Jewel Grid ==================== */
              <>
                <LocalFolderClipDefs />
                <div
                  ref={gridContainerRef}
                  className="relative -mx-2 grid grid-cols-[repeat(auto-fill,116px)] justify-start gap-x-4 gap-y-5"
                >
                  {filteredFolders.map((folder) => {
                    const rowId = `folder:${folder.relativePath}`;
                    const isFocused = focusedKey === rowId;
                    const isDropTarget = dropFolderTarget === folder.relativePath;
                    return (
                      <ContextMenu key={folder.relativePath}>
                        <ContextMenuTrigger asChild>
                          <div
                            ref={(el) => {
                              if (el) itemRefs.current.set(rowId, el);
                              else itemRefs.current.delete(rowId);
                            }}
                            data-grid-item="true"
                            role="button"
                            tabIndex={0}
                            draggable
                            onDragStart={(e) => startLocalFolderDrag(e, folder)}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (wasContextMenuJustClosed()) return;
                              setFocusedKey(rowId);
                              setSelected(new Set());
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              onSubpathChange(folder.relativePath);
                            }}
                            onContextMenu={() => {
                              // Right-click opens folder context menu without altering file selection.
                            }}
                            onDragOver={(e) => handleFolderDragOver(e, folder.relativePath)}
                            onDragLeave={() => handleFolderDragLeave(folder.relativePath)}
                            onDrop={(e) => handleFolderDrop(e, folder.relativePath)}
                            className={cn(
                              "group/item flex cursor-default flex-col items-center rounded-xl px-1.5 pt-2 pb-2 text-center outline-none transition-colors",
                              isDropTarget
                                ? "bg-[var(--brand-soft)] ring-2 ring-inset ring-[var(--brand)]/60"
                                : isFocused
                                  ? "bg-muted/70"
                                  : "hover:bg-muted/40",
                            )}
                          >
                            <div className="flex h-[92px] w-[92px] items-center justify-center">
                              <LocalFolderArt
                                spaceId={space.id}
                                relativePath={folder.relativePath}
                              />
                            </div>
                            <p
                              className={cn(
                                "mt-1.5 line-clamp-2 w-full break-all rounded-[5px] px-1.5 py-0.5 text-[12px] leading-[1.3] font-medium",
                                isFocused
                                  ? "bg-[var(--brand)] text-white"
                                  : "text-foreground/95",
                              )}
                            >
                              {folder.name}
                            </p>
                          </div>
                        </ContextMenuTrigger>
                        {renderFolderContextMenu(folder)}
                      </ContextMenu>
                    );
                  })}

                  {filteredFiles.map((file, idx) => {
                    const rowId = `file:${file.relativePath}`;
                    const isSelected = selected.has(file.relativePath);
                    const isFocused = focusedKey === rowId;
                    const latestUpload = file.uploads[0] ?? null;
                    const materialStatus =
                      statusByPath.get(file.relativePath) ?? localMaterialStatus(file);
                    const isDragging = draggingPaths.has(file.relativePath);
                    const dropPos =
                      reorderDropTarget?.path === file.relativePath
                        ? reorderDropTarget.position
                        : null;
                    return (
                      <ContextMenu key={file.relativePath}>
                        <ContextMenuTrigger asChild>
                          <div
                            ref={(el) => {
                              if (el) itemRefs.current.set(rowId, el);
                              else itemRefs.current.delete(rowId);
                            }}
                            data-grid-item="true"
                            draggable
                            onDragStart={(e) => startLocalDrag(e, file)}
                            onDragEnd={endLocalDrag}
                            onDragOver={(e) => handleFileDragOver(e, file, "horizontal")}
                            onDragLeave={() => handleFileDragLeave(file.relativePath)}
                            onDrop={(e) => handleFileDrop(e, file)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFileSelectClick(file, idx, e);
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              setPreviewIndex(idx);
                            }}
                            onContextMenu={() => handleFileContext(file)}
                            className={cn(
                              "group/item relative flex cursor-default flex-col items-center rounded-xl px-1.5 pt-2 pb-2 text-center outline-none transition-[background-color,opacity,transform]",
                              isDragging && "scale-95 opacity-40",
                              isSelected
                                ? "bg-[var(--brand-soft)]/70"
                                : isFocused
                                  ? "bg-muted/60"
                                  : "hover:bg-muted/40",
                            )}
                          >
                            {dropPos ? (
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "pointer-events-none absolute inset-y-2 z-20 w-[2.5px] rounded-full bg-[var(--brand)] shadow-[0_0_8px_var(--brand)]",
                                  dropPos === "before" ? "-left-[7px]" : "-right-[7px]",
                                )}
                              />
                            ) : null}
                            <div
                              className={cn(
                                "rounded-xl p-1 transition-colors",
                                isSelected && "bg-foreground/[0.06] dark:bg-white/[0.08]",
                              )}
                            >
                              <LocalFinderFileArt spaceId={space.id} file={file} />
                            </div>

                            <div className="mt-1.5 w-full min-w-0 px-0.5">
                              <div
                                className={cn(
                                  "rounded-[5px] px-1 py-0.5",
                                  isSelected
                                    ? "bg-[var(--brand)] text-white"
                                    : "text-foreground/95",
                                )}
                              >
                                <MiddleTruncate
                                  text={file.name}
                                  className="justify-center text-[12px] leading-[1.3] font-medium"
                                />
                              </div>
                              <p className="mt-0.5 truncate text-[10.5px] tabular-nums text-muted-foreground/80">
                                {formatBytes(file.size)}
                              </p>
                              <div className="mt-1 flex justify-center">
                                <LocalStatusBadge
                                  status={materialStatus}
                                  onClick={
                                    materialStatus === "uploaded" && latestUpload
                                      ? (event) => {
                                          event.stopPropagation();
                                          void copyReceiptLink(
                                            space.id,
                                            file.relativePath,
                                            latestUpload,
                                          );
                                        }
                                      : undefined
                                  }
                                  actionLabel={
                                    materialStatus === "uploaded"
                                      ? "点击复制云端链接。"
                                      : undefined
                                  }
                                />
                              </div>
                            </div>
                          </div>
                        </ContextMenuTrigger>
                        {renderFileContextMenu(file, idx)}
                      </ContextMenu>
                    );
                  })}
                </div>
              </>
            ) : viewMode === "gallery" ? (
              /* ==================== MODE B: Stepless Justified Waterfall ==================== */
              <LocalMasonryWall
                spaceId={space.id}
                folders={filteredFolders}
                files={filteredFiles}
                targetRowHeight={masonrySize}
                selected={selected}
                focusedKey={focusedKey}
                dropFolderTarget={dropFolderTarget}
                draggingPaths={draggingPaths}
                reorderDropTarget={reorderDropTarget}
                itemRefs={itemRefs}
                onOpenFolder={onSubpathChange}
                onStartFolderDrag={startLocalFolderDrag}
                onFolderDragOver={handleFolderDragOver}
                onFolderDragLeave={handleFolderDragLeave}
                onFolderDrop={handleFolderDrop}
                onStartFileDrag={startLocalDrag}
                onEndFileDrag={endLocalDrag}
                onFileDragOver={handleFileDragOver}
                onFileDragLeave={handleFileDragLeave}
                onFileDrop={handleFileDrop}
                onSelectFileClick={handleFileSelectClick}
                onToggleSelect={toggleSelect}
                onContextFile={handleFileContext}
                onPreview={setPreviewIndex}
                renderFolderContextMenu={renderFolderContextMenu}
                renderFileContextMenu={renderFileContextMenu}
                statusByPath={statusByPath}
              />
            ) : (
              /* ==================== MODE C: Finder Sortable List Table ==================== */
              <div className="rounded-xl border border-border/80 bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-border/60 bg-muted/25 hover:bg-muted/25">
                      <TableHead className="w-11 pl-3.5 text-xs font-medium text-muted-foreground">
                        <Checkbox
                          checked={allSelected ? true : someSelected ? "indeterminate" : false}
                          onCheckedChange={(value) => {
                            if (value === true) {
                              setSelected(new Set(filteredFiles.map((f) => f.relativePath)));
                            } else {
                              setSelected(new Set());
                            }
                          }}
                          aria-label="全选当前文件"
                        />
                      </TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">
                        <button
                          type="button"
                          onClick={() => updateSortField("name")}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                            sort.field === "name" && "text-foreground",
                          )}
                        >
                          名称
                          {sortArrow("name")}
                        </button>
                      </TableHead>
                      <TableHead className="hidden w-28 text-xs font-medium text-muted-foreground lg:table-cell">
                        <button
                          type="button"
                          onClick={() => updateSortField("type")}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                            sort.field === "type" && "text-foreground",
                          )}
                        >
                          类型
                          {sortArrow("type")}
                        </button>
                      </TableHead>
                      <TableHead className="hidden w-32 text-xs font-medium text-muted-foreground md:table-cell">
                        素材状态
                      </TableHead>
                      <TableHead className="w-24 text-right text-xs font-medium text-muted-foreground">
                        <button
                          type="button"
                          onClick={() => updateSortField("size")}
                          className={cn(
                            "ml-auto inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                            sort.field === "size" && "text-foreground",
                          )}
                        >
                          {sortArrow("size")}
                          大小
                        </button>
                      </TableHead>
                      <TableHead className="hidden w-32 text-xs font-medium text-muted-foreground sm:table-cell">
                        <button
                          type="button"
                          onClick={() => updateSortField("modified")}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground",
                            sort.field === "modified" && "text-foreground",
                          )}
                        >
                          修改时间
                          {sortArrow("modified")}
                        </button>
                      </TableHead>
                      <TableHead className="w-24 pr-3" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {/* Return to parent folder row (also works as drag-drop target!) */}
                    {subpath ? (
                      <TableRow
                        onDoubleClick={() => onSubpathChange(parentSubpathOf(subpath))}
                        onClick={() => onSubpathChange(parentSubpathOf(subpath))}
                        onDragOver={(e) => handleFolderDragOver(e, parentSubpathOf(subpath))}
                        onDragLeave={() => handleFolderDragLeave(parentSubpathOf(subpath))}
                        onDrop={(e) => handleFolderDrop(e, parentSubpathOf(subpath))}
                        className={cn(
                          "cursor-pointer border-b border-border/45 text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground",
                          dropFolderTarget === parentSubpathOf(subpath) &&
                            "bg-[var(--brand-soft)]/75 ring-1 ring-inset ring-[var(--brand)]/50",
                        )}
                      >
                        <TableCell className="pl-3.5" />
                        <TableCell colSpan={6}>
                          <div className="flex items-center gap-2.5 text-xs font-medium">
                            <FolderIcon size={15} className="shrink-0 opacity-75" />
                            <span>.. 返回上一级</span>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : null}

                    {filteredFolders.map((folder) => {
                      const rowId = `folder:${folder.relativePath}`;
                      const isFocused = focusedKey === rowId;
                      const isDropTarget = dropFolderTarget === folder.relativePath;
                      const isRenaming = inlineRenamePath === folder.relativePath;
                      return (
                        <ContextMenu key={folder.relativePath}>
                          <ContextMenuTrigger asChild>
                            <TableRow
                              draggable={!isRenaming}
                              onDragStart={(e) => startLocalFolderDrag(e, folder)}
                              onClick={() => {
                                if (wasContextMenuJustClosed()) return;
                                setFocusedKey(rowId);
                                setSelected(new Set());
                              }}
                              onDoubleClick={() => {
                                if (!isRenaming) onSubpathChange(folder.relativePath);
                              }}
                              onContextMenu={() => {
                                // Right-click opens folder context menu without altering file selection.
                              }}
                              onDragOver={(e) => handleFolderDragOver(e, folder.relativePath)}
                              onDragLeave={() => handleFolderDragLeave(folder.relativePath)}
                              onDrop={(e) => handleFolderDrop(e, folder.relativePath)}
                              className={cn(
                                "group/row select-none border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35",
                                isFocused && "bg-muted/45",
                                isDropTarget &&
                                  "bg-[var(--brand-soft)]/75 ring-1 ring-inset ring-[var(--brand)]/50",
                              )}
                            >
                              <TableCell className="pl-3.5" />
                              <TableCell>
                                {isRenaming ? (
                                  <div
                                    className="flex min-w-0 items-center gap-2.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <FolderIcon size={16} className="shrink-0 text-[var(--brand)]" />
                                    <input
                                      ref={inlineRenameInputRef}
                                      value={inlineRenameDraft}
                                      disabled={inlineRenameBusy}
                                      onChange={(e) => setInlineRenameDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          void commitInlineRename(folder.relativePath, folder.name);
                                        } else if (e.key === "Escape") {
                                          e.preventDefault();
                                          setInlineRenamePath(null);
                                        }
                                      }}
                                      onBlur={() =>
                                        void commitInlineRename(folder.relativePath, folder.name)
                                      }
                                      className="h-6 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground outline-none ring-2 ring-ring/30"
                                      aria-label="重命名文件夹"
                                    />
                                  </div>
                                ) : (
                                  <div className="flex w-full min-w-0 items-center gap-2.5">
                                    <FolderIcon size={16} className="shrink-0 text-[var(--brand)]" />
                                    <span className="truncate text-sm font-medium">{folder.name}</span>
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                                文件夹
                              </TableCell>
                              <TableCell className="hidden text-xs text-muted-foreground/60 md:table-cell">
                                —
                              </TableCell>
                              <TableCell className="text-right text-xs text-muted-foreground">
                                —
                              </TableCell>
                              <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                                —
                              </TableCell>
                              <TableCell className="pr-3" onClick={(e) => e.stopPropagation()}>
                                <div className="flex items-center justify-end opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className="text-muted-foreground hover:text-foreground"
                                        aria-label={`操作 ${folder.name}`}
                                      >
                                        <MoreHorizontal />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-48">
                                      <DropdownMenuItem
                                        onSelect={() => onSubpathChange(folder.relativePath)}
                                      >
                                        <FolderOpen /> 打开
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => openMoveDialog([folder.relativePath])}
                                      >
                                        <FolderInput /> 移动到文件夹…
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => openRename(folder.relativePath, folder.name)}
                                      >
                                        <Pencil /> 重命名
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onSelect={() => requestDeleteFolder(folder)}
                                      >
                                        <Trash2 /> 移到废纸篓
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          </ContextMenuTrigger>
                          {renderFolderContextMenu(folder)}
                        </ContextMenu>
                      );
                    })}

                    {filteredFiles.map((file, idx) => {
                      const rowId = `file:${file.relativePath}`;
                      const isSelected = selected.has(file.relativePath);
                      const isFocused = focusedKey === rowId;
                      const isRenaming = inlineRenamePath === file.relativePath;
                      const latestUpload = file.uploads[0] ?? null;
                      const isDragging = draggingPaths.has(file.relativePath);
                      const dropPos =
                        reorderDropTarget?.path === file.relativePath
                          ? reorderDropTarget.position
                          : null;

                      return (
                        <ContextMenu key={file.relativePath}>
                          <ContextMenuTrigger asChild>
                            <TableRow
                              draggable={!isRenaming}
                              onDragStart={(e) => startLocalDrag(e, file)}
                              onDragEnd={endLocalDrag}
                              onDragOver={(e) => handleFileDragOver(e, file, "vertical")}
                              onDragLeave={() => handleFileDragLeave(file.relativePath)}
                              onDrop={(e) => handleFileDrop(e, file)}
                              onClick={(e) => handleFileSelectClick(file, idx, e)}
                              onDoubleClick={() => {
                                if (!isRenaming) setPreviewIndex(idx);
                              }}
                              onContextMenu={() => handleFileContext(file)}
                              data-state={isSelected ? "selected" : undefined}
                              className={cn(
                                "group/row select-none border-b border-border/45 transition-colors last:border-0 hover:bg-muted/35 data-[state=selected]:bg-[var(--brand-soft)]/55",
                                isDragging && "opacity-40",
                                isFocused && !isSelected && "bg-muted/45",
                                dropPos === "before" &&
                                  "shadow-[inset_0_2px_0_0_var(--brand)]",
                                dropPos === "after" &&
                                  "shadow-[inset_0_-2px_0_0_var(--brand)]",
                              )}
                            >
                              <TableCell
                                className="pl-3.5"
                                onClick={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                              >
                                <Checkbox
                                  checked={isSelected}
                                  onCheckedChange={() => {
                                    anchorFileKeyRef.current = file.relativePath;
                                    toggleSelect(file.relativePath);
                                  }}
                                  aria-label={`选择 ${file.name}`}
                                />
                              </TableCell>
                              <TableCell>
                                {isRenaming ? (
                                  <div
                                    className="flex min-w-0 items-center gap-2.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <FileTypeIcon name={file.name} size={16} />
                                    <input
                                      ref={inlineRenameInputRef}
                                      value={inlineRenameDraft}
                                      disabled={inlineRenameBusy}
                                      onChange={(e) => setInlineRenameDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          void commitInlineRename(file.relativePath, file.name);
                                        } else if (e.key === "Escape") {
                                          e.preventDefault();
                                          setInlineRenamePath(null);
                                        }
                                      }}
                                      onBlur={() =>
                                        void commitInlineRename(file.relativePath, file.name)
                                      }
                                      className="h-6 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground outline-none ring-2 ring-ring/30"
                                      aria-label="重命名文件"
                                    />
                                  </div>
                                ) : (
                                  <div className="flex min-w-0 flex-col items-start gap-1">
                                    <div className="flex w-full min-w-0 items-center gap-2.5">
                                      <FileTypeIcon name={file.name} size={16} />
                                      <MiddleTruncate text={file.name} className="text-sm" />
                                    </div>
                                    <LocalStatusBadge
                                      className="md:hidden"
                                      status={
                                        statusByPath.get(file.relativePath) ??
                                        localMaterialStatus(file)
                                      }
                                    />
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                                {localFileTypeLabel(file)}
                              </TableCell>
                              <TableCell className="hidden md:table-cell">
                                <LocalStatusBadge
                                  status={
                                    statusByPath.get(file.relativePath) ?? localMaterialStatus(file)
                                  }
                                />
                              </TableCell>
                              <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                                {formatBytes(file.size)}
                              </TableCell>
                              <TableCell className="hidden text-xs text-muted-foreground tabular-nums sm:table-cell">
                                {formatDate(file.lastModified)}
                              </TableCell>
                              <TableCell
                                className="pr-3"
                                onClick={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                              >
                                <div
                                  className={cn(
                                    "flex items-center justify-end gap-0.5 transition-opacity duration-150",
                                    isFocused
                                      ? "opacity-100"
                                      : "opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100",
                                  )}
                                >
                                  {onOpenInspector ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                                      aria-label="查看详情"
                                      onClick={() => {
                                        setFocusedKey(rowId);
                                        setSelected(new Set([file.relativePath]));
                                        onOpenInspector();
                                      }}
                                    >
                                      <Info />
                                    </Button>
                                  ) : null}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                                    aria-label={latestUpload ? "复制云端链接" : "上传并复制链接"}
                                    onClick={() => void handleCopyCloudLink([file.relativePath])}
                                  >
                                    <LinkIcon />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
                                    aria-label="上传到 R2 桶"
                                    onClick={() => openPromoteDialog([file.relativePath], "upload")}
                                  >
                                    <CloudUpload />
                                  </Button>
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className="text-muted-foreground hover:text-foreground"
                                        aria-label={`操作 ${file.name}`}
                                      >
                                        <MoreHorizontal />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-52 whitespace-nowrap">
                                      <DropdownMenuItem onSelect={() => setPreviewIndex(idx)}>
                                        <Eye /> 预览
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => openMoveDialog([file.relativePath])}
                                      >
                                        <FolderInput /> 移动到文件夹…
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => void duplicateEntry(file.relativePath)}
                                      >
                                        <CopyPlus /> 创建本地副本
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => openRename(file.relativePath, file.name)}
                                      >
                                        <Pencil /> 重命名
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          void api.revealLocalEntry(space.id, file.relativePath)
                                        }
                                      >
                                        <FolderOpen /> 在 Finder 中显示
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onSelect={() => requestDeleteFiles([file])}
                                      >
                                        <Trash2 /> 移到废纸篓
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          </ContextMenuTrigger>
                          {renderFileContextMenu(file, idx)}
                        </ContextMenu>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}

            {/* Marquee drag-selection box portal */}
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
        </ContextMenuTrigger>

        {/* Blank canvas right-click menu */}
        <ContextMenuContent className="w-52 whitespace-nowrap">
          <ContextMenuItem
            onSelect={() => {
              setActionError(null);
              setNewFolderOpen(true);
            }}
          >
            <FolderPlus /> 新建文件夹
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => fileInputRef.current?.click()}>
            <Upload /> 导入文件…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuLabel className="text-[11px] font-medium text-muted-foreground">
            视图
          </ContextMenuLabel>
          <ContextMenuItem onSelect={() => setViewMode("grid")}>
            <LayoutGrid /> 图标网格
            {viewMode === "grid" ? <ContextMenuShortcut>✓</ContextMenuShortcut> : null}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setViewMode("gallery")}>
            <WaterfallIcon className="size-4" /> 瀑布流
            {viewMode === "gallery" ? <ContextMenuShortcut>✓</ContextMenuShortcut> : null}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setViewMode("list")}>
            <List /> 列表视图
            {viewMode === "list" ? <ContextMenuShortcut>✓</ContextMenuShortcut> : null}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuLabel className="text-[11px] font-medium text-muted-foreground">
            排序
          </ContextMenuLabel>
          {(["manual", "modified", "name", "size", "type"] as LocalSortField[]).map((field) => (
            <ContextMenuItem key={field} onSelect={() => updateSortField(field)}>
              {field === "manual" ? (
                <GripVertical />
              ) : sort.field === field && sort.dir === "asc" ? (
                <ArrowUp />
              ) : (
                <ArrowDown />
              )}
              {field === "manual" ? "手动排序（拖拽）" : `按${SORT_LABELS[field]}`}
              {sort.field === field ? (
                <ContextMenuShortcut>
                  {field === "manual" ? "✓" : sort.dir === "asc" ? "↑" : "↓"}
                </ContextMenuShortcut>
              ) : null}
            </ContextMenuItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => void api.revealLocalEntry(space.id, subpath)}>
            <FolderOpen /> 在 Finder 中打开
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              invalidateLocalFolderPreview(space.id);
              void load();
            }}
          >
            <RefreshCw /> 刷新
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
        </div>
      </ScrollArea>

      {/* Multi-select floating pill bar (hidden while floating Inspector sheet is open) */}
      {selected.size > 0 && !inspectorOpen && selectionPortalHost
        ? createPortal(
            <div
              data-selection-bar="true"
              className="pointer-events-none absolute inset-x-3 bottom-5 z-40 flex justify-center"
            >
              <div className="glass-pill pointer-events-auto flex max-w-full select-none items-center gap-0.5 overflow-x-auto rounded-full p-1.5 pl-4 text-foreground shadow-[0_10px_32px_rgba(15,23,42,0.14),inset_0_1px_1px_var(--glass-rim)] dark:shadow-[0_12px_36px_rgba(0,0,0,0.48),inset_0_1px_0_var(--glass-rim)]">
                <span
                  data-optical-align="text-center"
                  className="shrink-0 whitespace-nowrap pr-2 text-xs font-medium tabular-nums text-foreground"
                >
                  已选 {selected.size} 项
                </span>
                <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
                  disabled={busyAction}
                  onClick={() => openMoveDialog(Array.from(selected))}
                >
                  <FolderInput className="size-3.5 shrink-0" />
                  移动
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
                  disabled={busyAction}
                  onClick={() => void handleCopyCloudLink(Array.from(selected))}
                >
                  <LinkIcon className="size-3.5 shrink-0" />
                  {allSelectedUploaded ? "复制链接" : "获取链接"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
                  disabled={busyAction}
                  onClick={() => openPromoteDialog(Array.from(selected), "upload")}
                >
                  <CloudUpload className="size-3.5 shrink-0" />
                  上传到桶
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs text-destructive hover:text-destructive"
                  disabled={busyAction}
                  onClick={() => requestDeleteFiles(selectedFiles)}
                >
                  <Trash2 className="size-3.5 shrink-0" />
                  移到废纸篓
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-7 text-muted-foreground"
                  onClick={() => setSelected(new Set())}
                  aria-label="取消选择"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>,
            selectionPortalHost,
          )
        : null}

      <LocalSpaceDialogs
        space={space}
        subpath={subpath}
        connections={connections}
        bucketsByConnection={bucketsByConnection}
        newFolderOpen={newFolderOpen}
        setNewFolderOpen={setNewFolderOpen}
        renameTarget={renameTarget}
        setRenameTarget={setRenameTarget}
        moveTargetPaths={moveTargetPaths}
        setMoveTargetPaths={setMoveTargetPaths}
        moveDestination={moveDestination}
        setMoveDestination={setMoveDestination}
        availableMoveFolders={availableMoveFolders}
        loadingFolders={loadingFolders}
        busyAction={busyAction}
        setBusyAction={setBusyAction}
        actionError={actionError}
        setActionError={setActionError}
        load={load}
        moveEntriesTo={moveEntriesTo}
        deleteTarget={deleteTarget}
        setDeleteTarget={setDeleteTarget}
        alsoDeleteRemote={alsoDeleteRemote}
        setAlsoDeleteRemote={setAlsoDeleteRemote}
        hasPublicHostReceipt={hasPublicHostReceipt}
        confirmDelete={confirmDelete}
        previewEntry={previewEntry}
        previewEntries={previewEntries}
        previewFile={previewFile}
        previewIndex={previewIndex}
        setPreviewIndex={setPreviewIndex}
        filteredFiles={filteredFiles}
        setSelected={setSelected}
        onOpenInspector={onOpenInspector}
        openPromoteDialog={openPromoteDialog}
        handleCopyCloudLink={handleCopyCloudLink}
        promotePaths={promotePaths}
        setPromotePaths={setPromotePaths}
        promoteMode={promoteMode}
        promoteConnId={promoteConnId}
        setPromoteConnId={setPromoteConnId}
        promoteBucket={promoteBucket}
        setPromoteBucket={setPromoteBucket}
        promoteDir={promoteDir}
        setPromoteDir={setPromoteDir}
        promoteTrashLocal={promoteTrashLocal}
        setPromoteTrashLocal={setPromoteTrashLocal}
        promoteBuckets={promoteBuckets}
        promoteConn={promoteConn}
        promoteSelectedPublicUrl={promoteSelectedPublicUrl}
        promoteLinkStats={promoteLinkStats}
        confirmPromote={confirmPromote}
      />
    </div>
  );
}
