import { useCallback, useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  FolderOpen,
  FolderPlus,
  Globe2,
  RefreshCw,
  Search,
  Settings2,
  Upload,
  X,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FileListSkeleton } from "@/components/FileListSkeleton";
import { BucketUsageStrip } from "@/components/BucketUsageStrip";
import { UsageMetricsPanel } from "@/components/UsageMetricsPanel";
import { preloadPreview } from "@/lib/preload";
import { GlobalSearchResults } from "@/components/GlobalSearchResults";
import { ObjectsGrid } from "@/components/ObjectsGrid";
import { PageHeader } from "@/components/PageHeader";
import { useI18n } from "@/lib/i18n";
import { bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import type { UseGlobalSearchApi } from "@/hooks/useGlobalSearch";
import type { UseListingApi } from "@/hooks/useListing";
import type { UseUploadsApi } from "@/hooks/useUploads";
import type { ConnectionInfo, FileEntry, Usage } from "@/types";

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
  usageRevision?: number;
};

/**
 * The bucket screen: header actions, drop target, search results, bucket-level
 * usage metrics, and the file table/grid with its upload queue rows.
 */
export function FileBrowserView({
  connectionId,
  activeConnection = null,
  bucketTab,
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
  usageRevision = 0,
}: FileBrowserViewProps) {
  const { t } = useI18n();
  const [searchFocused, setSearchFocused] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const [usageRefreshTick, setUsageRefreshTick] = useState(0);
  const [usageMeta, setUsageMeta] = useState<{
    source?: Usage["source"];
    loading: boolean;
  }>({ loading: false });
  const handleUsageStateChange = useCallback(
    (next: { source?: Usage["source"]; loading: boolean }) => {
      setUsageMeta((prev) =>
        prev.source === next.source && prev.loading === next.loading ? prev : next,
      );
    },
    [],
  );

  const {
    bucket,
    prefix,
    query,
    setQuery,
    listing,
    navDirection,
    loading,
    loadingMore,
    error,
    loadMore,
    loadMoreRef,
    showFileSkeleton,
    refresh,
  } = browser;

  useEffect(() => {
    setIsScrolled(false);
  }, [connectionId, bucket, prefix]);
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
    dismissUpload,
    reportVisibleUploads,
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
      void uploadFiles(candidates);
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [bucketTab, uploadFiles, t]);
  const {
    openMove,
    openCopy,
    openShare,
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
  const usageSubtitle = (() => {
    const label = activeConnection?.accountLabel?.trim() || activeConnection?.name || "";
    const parts = [label && label !== displayBucket ? label : null];
    if (usageMeta.source === "cloudflare") {
      parts.push(t("Cloudflare Analytics"));
    } else if (usageMeta.source === "local") {
      parts.push(t("本地扫描 + 账本"));
    }
    return parts.filter(Boolean).join(" · ");
  })();

  return (
    <>
      {bucketTab === "usage" ? (
        <>
          <PageHeader
            metaIcon={<Activity className="size-3.5" />}
            meta={usageSubtitle || undefined}
          >
            {onOpenUsageSettings ? (
              <button
                type="button"
                onClick={onOpenUsageSettings}
                className="btn-toolbar-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors"
              >
                <Settings2 className="size-3.5 text-muted-foreground" />
                <span>{t("设置")}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setUsageRefreshTick((n) => n + 1)}
              disabled={usageMeta.loading}
              className="btn-toolbar-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50"
            >
              <RefreshCw
                className={cn("size-3.5", usageMeta.loading && "animate-spin")}
              />
              <span>{t("刷新")}</span>
            </button>
          </PageHeader>
          <div className="mt-5 space-y-5">
            <BucketUsageStrip
              connectionId={connectionId}
              bucket={bucket}
              quota={quota}
              mode="expanded"
              refreshRevision={usageRefreshTick + usageRevision}
              onStateChange={handleUsageStateChange}
            />
            <UsageMetricsPanel
              connectionId={connectionId}
              buckets={[bucket]}
              lockedBucket={bucket}
              quotaStorage={quota.storageGB * 1024 * 1024 * 1024}
              refreshRevision={usageRefreshTick + usageRevision}
              onConfigure={onOpenUsageSettings}
            />
          </div>
        </>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            className={cn(
              "app-stage-rail relative z-20 shrink-0 px-5 pt-4 pb-3 transition-[border-color] duration-150 md:px-7",
              isScrolled ? "border-b border-border/55" : "border-b border-transparent",
            )}
          >
            <PageHeader
              left={
                <div className="relative h-8 w-full min-w-[128px] max-w-[260px]">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInput}
                    value={query}
                    onFocus={() => setSearchFocused(true)}
                    onBlur={() =>
                      window.setTimeout(() => {
                        setSearchFocused(false);
                      }, 150)
                    }
                    onChange={(event) => {
                      setQuery(event.target.value);
                      if (globalSearch) exitGlobalSearch();
                    }}
                    placeholder={t("筛选或搜索…")}
                    aria-label={t("搜索文件")}
                    className="h-8 w-full rounded-lg bg-card/80 py-0 pr-7 pl-8 text-xs leading-none shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:bg-white/[0.04]"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        setSearchFocused(false);
                        void startPrefixSearch();
                      } else if (event.key === "Escape") {
                        setQuery("");
                        setSearchFocused(false);
                        searchInput.current?.blur();
                      }
                    }}
                  />
                  {query ? (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setQuery("");
                        if (globalSearch) exitGlobalSearch();
                        searchInput.current?.blur();
                      }}
                      aria-label={t("清除筛选")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  ) : null}

                  {searchFocused && query.trim() ? (
                    <div className="absolute top-full left-0 z-30 mt-1.5 w-64 overflow-hidden rounded-lg border border-border bg-popover p-1 text-xs shadow-md">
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
              }
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("新建文件夹")}
                    onClick={openFolderDialog}
                    className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <FolderPlus className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("新建文件夹")}</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("刷新文件")}
                    aria-busy={loading}
                    onClick={() => refresh(true)}
                    className="btn-toolbar-secondary inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("刷新")}</TooltipContent>
              </Tooltip>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="btn-toolbar-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors"
                  >
                    <Upload className="size-3.5 shrink-0" />
                    <span>{t("上传")}</span>
                  </button>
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
          </div>

          <ScrollArea
            provideMainContext
            className="min-h-0 flex-1"
            viewportClassName="app-scroll relative"
            viewportProps={{
              onScroll: (event) => setIsScrolled(event.currentTarget.scrollTop > 4),
            }}
          >
            <div className="app-stage-rail flex min-h-full w-full flex-col px-5 pt-1 pb-20 md:px-7">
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

          <div
            className={cn(
              "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
              resumableCount > 0 ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
            )}
          >
            <div className="overflow-hidden">
              {resumableCount > 0 ? (
                <p className="mb-3 text-xs text-muted-foreground">
                  {t("有 {count} 个未完成的上传。重新选择同一个文件继续。", { count: resumableCount })}
                </p>
              ) : null}
            </div>
          </div>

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
            <ErrorState
              compact
              title={t("无法读取目录内容")}
              detail={error}
              className="overview-card min-h-60"
              actions={
                <Button type="button" variant="outline" size="sm" onClick={() => refresh()}>
                  {t("重试")}
                </Button>
              }
            />
          ) : listing && (listing.prefix === prefix || !showFileSkeleton) ? (
            <div
              key={`${connectionId}:${bucket}:${listing.prefix}`}
              data-nav={navDirection}
              aria-busy={loading || listing.prefix !== prefix}
              onPointerEnter={preloadPreview}
              className={cn(
                "file-list flex flex-1 flex-col transition-opacity duration-150",
                listing.prefix !== prefix && "pointer-events-none opacity-80",
              )}
            >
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
                onUploadClick={() => fileInput.current?.click()}
                onCreateFolderClick={openFolderDialog}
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
                onVisibleUploadsChange={reportVisibleUploads}
                onCancelUpload={cancelUpload}
                onRetryUpload={(upload) => void retryUpload(upload)}
                onDismissUpload={dismissUpload}
              />
            </div>
          ) : loading ? (
            <FileListSkeleton rows={showFileSkeleton ? 6 : 0} viewMode="grid" />
          ) : null}

          {listing?.nextToken ? (
            <div className="mt-3 flex flex-col items-center gap-2">
              <div ref={loadMoreRef} className="h-px w-full" aria-hidden />
              <AsyncButton
                type="button"
                variant="secondary"
                size="sm"
                busy={loadingMore}
                spinnerDelay={0}
                onClick={() => void loadMore()}
              >
                {t("加载更多")}
              </AsyncButton>
            </div>
          ) : null}
            </div>
          </ScrollArea>
        </div>
      )}
    </>
  );
}
