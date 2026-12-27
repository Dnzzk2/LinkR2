import { useI18n } from "@/lib/i18n";
import { ChevronLeft, FolderOpen, FolderPlus, Upload } from "lucide-react";

import { FileTableSkeleton } from "@/components/FileListSkeleton";
import { FolderIcon } from "@/components/Icons";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parentLocalSubpath } from "@/lib/localPaths";
import type { LocalViewMode } from "@/lib/localSort";

/** The linked folder is no longer present on disk. */
export function LocalSpaceMissingFolder() {
  const { t } = useI18n();
  const { content } = useLocalSpaceWorkspace();
  return (
    <div className="flex min-h-[320px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400">
        <FolderOpen className="size-5" />
      </span>
      <p className="text-sm font-medium text-foreground">{t("本地文件夹路径不存在")}</p>
      <p className="max-w-md font-mono text-xs text-muted-foreground">
        {content.space.rootPath}
      </p>
      <p className="max-w-sm text-xs text-muted-foreground">
        {t("文件夹可能已在 Finder 中被移动或删除，你可以从侧边栏右键取消关联。")}
      </p>
    </div>
  );
}

/** Listing failed for a reason other than a missing folder. */
export function LocalSpaceLoadError() {
  const { content } = useLocalSpaceWorkspace();
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      {content.error}
    </div>
  );
}

const MASONRY_SKELETON_ROWS: ReadonlyArray<readonly number[]> = [
  [1.15, 0.85, 1.45, 0.95],
  [0.85, 1.35, 1.05, 1.15],
  [1.4, 0.9, 1.1],
];

/** Initial load skeleton before the first listing arrives, matching each view mode. */
export function LocalSpaceLoadingSkeleton({
  viewMode = "grid",
}: {
  viewMode?: LocalViewMode;
}) {
  const { t } = useI18n();
  if (viewMode === "gallery") {
    return (
      <div
        className="data-placeholder space-y-3.5"
        role="status"
        aria-label={t("加载本地素材…")}
        aria-busy="true"
      >
        <span className="sr-only">{t("加载中…")}</span>
        <div className="flex flex-wrap items-center gap-2" aria-hidden="true">
          <Skeleton className="h-8 w-24 rounded-lg" />
          <Skeleton className="h-8 w-28 rounded-lg" />
        </div>
        <div className="flex flex-col gap-2.5" aria-hidden="true">
          {MASONRY_SKELETON_ROWS.map((row, rowIndex) => (
            <div key={rowIndex} className="flex h-40 items-stretch gap-2.5 sm:h-44">
              {row.map((weight, itemIndex) => (
                <Skeleton
                  key={itemIndex}
                  className="h-full min-w-0 rounded-[10px]"
                  style={{ flexGrow: weight, flexBasis: 0 }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (viewMode === "list") {
    return <FileTableSkeleton label={t("加载本地素材…")} rows={7} />;
  }

  return (
    <div
      className="data-placeholder -mx-2 grid grid-cols-[repeat(auto-fill,116px)] justify-start gap-x-4 gap-y-5"
      role="status"
      aria-label={t("加载本地素材…")}
      aria-busy="true"
    >
      <span className="sr-only">{t("加载中…")}</span>
      {Array.from({ length: 10 }, (_, index) => (
        <div
          key={index}
          className="flex flex-col items-center px-1.5 pt-2 pb-2"
          aria-hidden="true"
        >
          <Skeleton className="size-[92px] rounded-xl" />
          <div className="mt-2 flex w-full flex-col items-center gap-1.5 px-1">
            <Skeleton
              className="h-3.5 rounded"
              style={{ width: `${48 + ((index * 13) % 38)}%` }}
            />
            <Skeleton className="h-2.5 w-10 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Empty directory, or empty filter result. */
export function LocalSpaceEmptyState() {
  const { t } = useI18n();
  const { content, view, actions } = useLocalSpaceWorkspace();
  return (
    <div className="data-empty-in flex min-h-[340px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <FolderIcon size={18} aria-hidden="true" />
      </span>
      <p className="text-sm font-medium text-foreground">
        {t(content.hasActiveFilter ? "没有匹配的项目" : "这里还是空的")}
      </p>
      <p className="max-w-80 text-xs leading-relaxed text-muted-foreground">
        {t(content.hasActiveFilter
          ? "换个关键词或重置筛选范围试试。"
          : "拖入文件、按 ⌘V 粘贴，或用浏览器插件 Option+右键采集到此本地目录。")}
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        {content.hasActiveFilter ? (
          <Button type="button" variant="secondary" size="sm" onClick={view.clearFilters}>
            {t("清除筛选")}
          </Button>
        ) : (
          <>
            <Button type="button" size="sm" onClick={view.openImportPicker}>
              <Upload className="size-3.5" />
              {t("导入文件")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={view.openNewFolder}>
              <FolderPlus className="size-3.5" />
              {t("新建文件夹")}
            </Button>
            {content.subpath ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  actions.onSubpathChange(parentLocalSubpath(content.subpath))
                }
              >
                <ChevronLeft className="size-3.5" />
                {t("返回上一级")}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
