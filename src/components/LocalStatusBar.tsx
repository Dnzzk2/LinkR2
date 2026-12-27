import { ZoomIn, ZoomOut } from "lucide-react";
import type { CSSProperties } from "react";

import { useI18n } from "@/lib/i18n";
import { formatBytes } from "@/lib/format";
import {
  MASONRY_MAX_ROW_HEIGHT,
  MASONRY_MIN_ROW_HEIGHT,
} from "@/lib/localMasonry";
import { formatLocalStatusSummary } from "@/lib/localStatus";
import type { LocalDirectoryStats } from "@/lib/localSort";

type LocalStatusBarProps = {
  localStats: LocalDirectoryStats | null;
  localMasonrySize: number;
  onLocalMasonrySizeChange: (size: number) => void;
};

/** Footer shown while a local space is open. */
export function LocalStatusBar({
  localStats,
  localMasonrySize,
  onLocalMasonrySizeChange,
}: LocalStatusBarProps) {
  const { t } = useI18n();
  const files = localStats?.fileCount ?? 0;
  const folders = localStats?.folderCount ?? 0;
  const summary = [
    folders && t(folders === 1 ? "{count} folder" : "{count} folders", { count: folders }),
    files && t(files === 1 ? "{count} file" : "{count} files", { count: files }),
  ].filter(Boolean).join(" · ");
  return (
    <footer className="h-12 shrink-0 border-t border-border/60 bg-transparent select-none">
      <div className="app-stage-rail flex h-full w-full items-center justify-between gap-3 px-5 text-xs text-muted-foreground md:px-7">
        <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap tabular-nums">
          {localStats ? (
            <>
              <span className="shrink-0 font-medium text-foreground">
                {localStats.filteredCount !== undefined
                  ? t("匹配 {count} / {total} 项", { count: localStats.filteredCount, total: folders + files })
                  : summary || t("空文件夹")}
              </span>
              {localStats.fileCount > 0 ? (
                <>
                  <span aria-hidden="true" className="shrink-0">·</span>
                  <span className="shrink-0">{formatBytes(localStats.totalBytes)}</span>
                  <span aria-hidden="true" className="shrink-0">·</span>
                  <span className="truncate">
                    {formatLocalStatusSummary(localStats.statusCounts, t)}
                  </span>
                </>
              ) : null}
            </>
          ) : null}
        </div>
        {localStats?.viewMode === "gallery" ? (
          <div className="flex shrink-0 items-center gap-2">
            <ZoomOut className="size-3.5 shrink-0 text-muted-foreground/65" />
            <input
              type="range"
              min={MASONRY_MIN_ROW_HEIGHT}
              max={MASONRY_MAX_ROW_HEIGHT}
              step={1}
              value={localMasonrySize}
              onChange={(event) => onLocalMasonrySizeChange(Number(event.target.value))}
              style={
                {
                  "--zoom-pct": `${(
                    ((localMasonrySize - MASONRY_MIN_ROW_HEIGHT) /
                      (MASONRY_MAX_ROW_HEIGHT - MASONRY_MIN_ROW_HEIGHT)) *
                    100
                  ).toFixed(1)}%`,
                } as CSSProperties
              }
              aria-label={t("调整瀑布流图片尺寸")}
              className="zoom-slider w-24"
            />
            <ZoomIn className="size-3.5 shrink-0 text-muted-foreground/85" />
          </div>
        ) : null}
      </div>
    </footer>
  );
}
