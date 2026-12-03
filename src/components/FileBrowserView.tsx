import { useEffect, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  AlertCircle,
  ArrowLeft,
  FolderOpen,
  FolderPlus,
  Globe2,
  Search,
  Upload,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { FileListSkeleton } from "@/components/FileListSkeleton";
import { BucketUsageStrip } from "@/components/BucketUsageStrip";
import { UsageMetricsPanel } from "@/components/UsageMetricsPanel";
import { preloadPreview } from "@/lib/preload";
import { GlobalSearchResults } from "@/components/GlobalSearchResults";
import { ObjectsGrid } from "@/components/ObjectsGrid";
import { ObjectsTable } from "@/components/ObjectsTable";
import { PageHeader } from "@/components/PageHeader";
import { SegmentedControl } from "@/components/SegmentedControl";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { bucketDisplayName } from "@/lib/paths";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import type { UseGlobalSearchApi } from "@/hooks/useGlobalSearch";
import type { UseListingApi } from "@/hooks/useListing";
import type { UseUploadsApi } from "@/hooks/useUploads";
import type { ConnectionInfo, FileEntry } from "@/types";

type SelectionApi = {
  selected: Set<string>;
  setSelected: (next: Set<string>) => void;
  toggleSelected: (key: string, isSelected: boolean) => void;
  toggleAllSelected: (isSelected: boolean, keys: string[]) => void;
};

type FileBrowserViewProps = {
  connectionId: string;
  activeConnection?: ConnectionInfo | null;
  bucketTab: "files" | "usage";
  onBucketTabChange: (next: "files" | "usage") => void;
  browser: UseListingApi;
  search: UseGlobalSearchApi;
  uploads: UseUploadsApi;
  actions: UseFileActionsApi;
  publicBaseUrl?: string;
  selection: SelectionApi;
  searchInput: RefObject<HTMLInputElement | null>;
  onOpenFolder: (prefix: string) => void;
  onPreview: (file: FileEntry, list?: FileEntry[]) => void;
  onDetails: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onDownloadMany: (files: FileEntry[], zipPrefix: string) => void;
  onDownloadSelected: () => void;
  onOpenUsageSettings?: () => void;
};

/**
 * The bucket screen: header actions, drop target, search results, bucket-level
 * usage metrics, and the file table/grid with its upload queue rows.
 */
export function FileBrowserView({
  connectionId,
  activeConnection = null,
  bucketTab,
  onBucketTabChange,
  browser,
  search,
  uploads,
  actions,
  publicBaseUrl,
  selection,
  searchInput,
  onOpenFolder,
  onPreview,
  onDetails,
  onDownload,
  onDownloadMany,
  onDownloadSelected,
  onOpenUsageSettings,
}: FileBrowserViewProps) {
  const { t } = useI18n();
  const [viewMode, setViewMode] = useState<"list" | "grid">(() => {
    try {
      return localStorage.getItem("linkr2:file-view") === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const [searchFocused, setSearchFocused] = useState(false);

  function changeViewMode(next: "list" | "grid") {
    if (next === viewMode) return;
    try {
      localStorage.setItem("linkr2:file-view", next);
    } catch {
      // Ignore storage failures
    }
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished?: Promise<unknown>;
      };
    };
    if (supportsViewTransition && !prefersReducedMotion && doc.startViewTransition) {
      const root = document.documentElement;
      root.classList.remove("folder-nav-in", "folder-nav-out", "view-mode-swap");
      root.classList.add("view-mode-swap");
      try {
        const transition = doc.startViewTransition(() => {
          flushSync(() => setViewMode(next));
        });
        transition?.finished?.finally(() => {
          root.classList.remove("view-mode-swap");
        });
        return;
      } catch {
        root.classList.remove("view-mode-swap");
      }
    }
    setViewMode(next);
  }

  const {
    bucket,
    prefix,
    query,
    setQuery,
    listing,
    loading,
    loadingMore,
    error,
    loadMore,
    loadMoreRef,
    showFileSkeleton,
    refresh,
  } = browser;
  const {
    state: globalSearch,
    exit: exitGlobalSearch,
    stop: stopGlobalSearch,
    selected: searchSelected,
    setSelected: setSearchSelected,
    toggleSelected: toggleSearchSelected,
    toggleAllSelected: toggleAllSearchSelected,
    selectedFiles: searchSelectedFiles,
    setConfirmOpen: setGlobalSearchConfirm,
    startPrefixSearch,
  } = search;
  const {
    visibleUploads,
    resumableCount,
    dragging,
    fileInput,
    folderInput,
    zipInput,
    uploadFiles,
    handleFileInput,
    handleFolderInput,
    handleZipInput,
    cancelUpload,
    retryUpload,
    setUploads,
  } = uploads;

  useEffect(() => {
    if (bucketTab !== "files") return;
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
      const candidates: Array<{ file: File; path: string }> = [];
      let index = 0;

      for (const item of Array.from(items)) {
        if (item.kind !== "file") continue;
        const rawFile = item.getAsFile();
        if (!rawFile) continue;
        index += 1;
        const isGeneric =
          !rawFile.name || /^image\.(png|jpe?g|webp|gif)$/i.test(rawFile.name);
        const ext =
          rawFile.type.split("/")[1]?.replace("jpeg", "jpg") ||
          rawFile.name.split(".").pop() ||
          "bin";
        const name = isGeneric
          ? `pasted-${stamp}${index > 1 ? `-${index}` : ""}.${ext}`
          : rawFile.name;
        const file = isGeneric
          ? new File([rawFile], name, { type: rawFile.type || "application/octet-stream" })
          : rawFile;
        candidates.push({ file, path: name });
      }

      if (candidates.length === 0) return;
      event.preventDefault();
      notify(
        t("正在上传剪贴板中的 {count} 个文件", { count: candidates.length }),
        "info",
      );
      void uploadFiles(candidates);
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [bucketTab, uploadFiles, t]);
  const {
    openMove,
    openCopy,
    openShare,
    renameInline,
    moveFilesToFolder,
    busyKeys,
    setBatchTransfer,
    copyMarkdown,
    setPendingDelete,
    openBatchDelete,
    setPendingFolderDelete,
    openFolderDialog,
    deleteSearchSelected,
  } = actions;
  const { selected, setSelected, toggleSelected, toggleAllSelected } = selection;

  // The markup uses the app-level names for these callbacks.
  const setPreview = onPreview;
  const setDetailsFile = onDetails;
  const downloadFile = onDownload;
  const downloadFiles = onDownloadMany;
  const openFolder = onOpenFolder;

  const quota = activeConnection?.quota ?? {
    storageGB: 10,
    classA: 1_000_000,
    classB: 10_000_000,
  };
  const displayBucket = bucketDisplayName(activeConnection, bucket);
  // Bucket usage subtitle: the account label adds context, but not when it is
  // the same string as the bucket itself ("Mem · Mem" says nothing).
  const usageSubtitle = (() => {
    const label = activeConnection?.accountLabel?.trim() || activeConnection?.name || "";
    return label && label !== displayBucket ? `${label} · ${displayBucket}` : displayBucket;
  })();

  return (
    <>
          <PageHeader
            title={t(bucketTab === "usage" ? "桶内用量" : "文件")}
            description={
              bucketTab === "usage" ? (
                usageSubtitle
              ) : listing && listing.prefix === prefix ? (
                `${t(
                  listing.folders.length === 1 ? "{count} folder" : "{count} folders",
                  { count: listing.folders.length },
                )} · ${t(
                  listing.files.length === 1 ? "{count} file" : "{count} files",
                  { count: listing.files.length },
                )}`
              ) : (
                <span
                  className="inline-block h-3.5 w-28 animate-pulse rounded-full bg-muted align-middle"
                  aria-label={t("读取中…")}
                />
              )
            }
          >
              {bucketTab === "files" ? (
                <>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchInput}
                  value={query}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => window.setTimeout(() => setSearchFocused(false), 150)}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    if (globalSearch) exitGlobalSearch();
                  }}
                  placeholder={t("筛选或搜索…")}
                  aria-label={t("搜索文件")}
                  className="h-8 w-40 pr-7 pl-8 text-xs md:w-52"
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      setSearchFocused(false);
                      void startPrefixSearch();
                    } else if (event.key === "Escape") {
                      setSearchFocused(false);
                      searchInput.current?.blur();
                    }
                  }}
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      if (globalSearch) exitGlobalSearch();
                    }}
                    aria-label={t("清除筛选")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}

                {searchFocused && query.trim() ? (
                  <div className="absolute top-full right-0 z-30 mt-1.5 w-64 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs shadow-md">
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSearchFocused(false);
                        void startPrefixSearch();
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-muted"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Search className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">
                          {t("按前缀搜索 “{q}”", { q: query.trim() })}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">↵</span>
                    </button>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSearchFocused(false);
                        setGlobalSearchConfirm(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground hover:bg-muted"
                    >
                      <Globe2 className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        {t("全桶递归搜索 “{q}”", { q: query.trim() })}
                      </span>
                    </button>
                  </div>
                ) : null}
              </div>

              <SegmentedControl
                value={viewMode}
                options={[
                  { value: "list", label: t("列表") },
                  { value: "grid", label: t("网格") },
                ]}
                onChange={changeViewMode}
                ariaLabel={t("视图切换")}
              />

              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                className="h-8 w-8"
                aria-label={t("新建文件夹")}
                title={t("新建文件夹")}
                onClick={openFolderDialog}
              >
                <FolderPlus className="size-4" />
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
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onBucketTabChange("files")}
                >
                  <ArrowLeft />
                  {t("返回文件")}
                </Button>
              )}
          </PageHeader>

          {bucketTab === "usage" ? (
            <div className="space-y-6">
              <BucketUsageStrip
                connectionId={connectionId}
                bucket={bucket}
                quota={quota}
                mode="expanded"
                onConfigure={onOpenUsageSettings}
              />
              <UsageMetricsPanel
                connectionId={connectionId}
                buckets={[bucket]}
                lockedBucket={bucket}
                quotaStorage={quota.storageGB * 1024 * 1024 * 1024}
                onConfigure={onOpenUsageSettings}
              />
            </div>
          ) : (
            <>

          {dragging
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
                        {t("松手即可上传到 {target}", {
                          target: prefix ? prefix.replace(/\/$/, "") : t("根目录"),
                        })}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("支持多文件与整个文件夹直接拖入")}
                      </p>
                    </div>
                  </div>
                </div>,
                document.body,
              )
            : null}

          {resumableCount > 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">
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
              <span className="min-w-0 flex-1 select-text">{error}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => refresh()}>
                {t("重试")}
              </Button>
            </div>
          ) : listing && listing.prefix === prefix ? (
            <div
              key={`${connectionId}:${bucket}:${prefix}`}
              aria-busy={loading}
              onPointerEnter={preloadPreview}
              className={cn(
                "file-list mt-4 flex flex-1 flex-col",
                (!supportsViewTransition || prefersReducedMotion) &&
                  "animate-list-enter",
              )}
            >
              {viewMode === "grid" ? (
                <ObjectsGrid
                  connectionId={connectionId}
                  bucket={bucket}
                  publicBaseUrl={publicBaseUrl}
                  folders={listing.folders}
                  files={listing.files}
                  query={query}
                  hasPrefix={prefix.length > 0}
                  selected={selected}
                  onSelectSet={setSelected}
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
                  onCopyMarkdown={(file) => void copyMarkdown(file, publicBaseUrl)}
                  onDelete={setPendingDelete}
                  onDownloadSelected={onDownloadSelected}
                  onShareSelected={() =>
                    openShare(listing.files.filter((file) => selected.has(file.key)))
                  }
                  onMoveSelected={() =>
                    setBatchTransfer({
                      mode: "move",
                      files: listing.files.filter((file) => selected.has(file.key)),
                    })
                  }
                  onCopySelected={() =>
                    setBatchTransfer({
                      mode: "copy",
                      files: listing.files.filter((file) => selected.has(file.key)),
                    })
                  }
                  onDeleteSelected={openBatchDelete}
                  onMoveToFolder={moveFilesToFolder}
                  busyKeys={busyKeys}
                  onClearQuery={() => setQuery("")}
                  uploads={visibleUploads}
                  onCancelUpload={cancelUpload}
                  onRetryUpload={(upload) => void retryUpload(upload)}
                  onDismissUpload={(id) =>
                    setUploads((current) => current.filter((item) => item.id !== id))
                  }
                />
              ) : (
                <ObjectsTable
                  folders={listing.folders}
                  files={listing.files}
                  query={query}
                  hasPrefix={prefix.length > 0}
                  selected={selected}
                  onSelectSet={setSelected}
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
                  onCopyMarkdown={(file) => void copyMarkdown(file, publicBaseUrl)}
                  onDelete={setPendingDelete}
                  onDeleteSelected={openBatchDelete}
                  onRenameInline={renameInline}
                  onMoveToFolder={moveFilesToFolder}
                  busyKeys={busyKeys}
                  onClearQuery={() => setQuery("")}
                  uploads={visibleUploads}
                  onCancelUpload={cancelUpload}
                  onRetryUpload={(upload) => void retryUpload(upload)}
                  onDismissUpload={(id) =>
                    setUploads((current) => current.filter((item) => item.id !== id))
                  }
                />
              )}
            </div>
          ) : loading ? (
            <FileListSkeleton rows={showFileSkeleton ? 6 : 0} viewMode={viewMode} />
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
          )}    </>
  );
}
