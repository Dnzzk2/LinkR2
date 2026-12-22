import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { Check, CloudCheck, Film, Folder } from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import {
  computeJustifiedRows,
  isMasonryImage,
  isMasonryVideo,
  resolveMasonryAspect,
} from "@/lib/localMasonry";
import { localFileTypeLabel } from "@/lib/localSort";
import { copyReceiptLink } from "@/lib/localPromotion";
import { cn } from "@/lib/utils";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

const JUSTIFIED_GAP_PX = 10;

type LocalMasonryWallProps = {
  spaceId: string;
  folders: LocalFolderEntry[];
  files: LocalFileEntry[];
  /** Stepless target row height (px) driven directly by the bottom zoom slider. */
  targetRowHeight: number;
  selected: Set<string>;
  focusedKey: string | null;
  dropFolderTarget: string | null;
  draggingPaths: Set<string>;
  reorderDropTarget: { path: string; position: "before" | "after" } | null;
  itemRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  onOpenFolder: (relativePath: string) => void;
  onStartFolderDrag: (event: DragEvent, folder: LocalFolderEntry) => void;
  onFolderDragOver: (event: DragEvent, targetSub: string) => void;
  onFolderDragLeave: (targetSub: string) => void;
  onFolderDrop: (event: DragEvent, targetSub: string) => void;
  onStartFileDrag: (event: DragEvent, file: LocalFileEntry) => void;
  onEndFileDrag: () => void;
  onFileDragOver: (
    event: DragEvent,
    file: LocalFileEntry,
    axis: "vertical" | "horizontal",
  ) => void;
  onFileDragLeave: (relativePath: string) => void;
  onFileDrop: (event: DragEvent, file: LocalFileEntry) => void;
  onSelectFileClick: (file: LocalFileEntry, index: number, event: ReactMouseEvent) => void;
  onToggleSelect: (relativePath: string) => void;
  onContextFile: (file: LocalFileEntry) => void;
  onPreview: (index: number) => void;
  renderFolderContextMenu: (folder: LocalFolderEntry) => ReactNode;
  renderFileContextMenu: (file: LocalFileEntry, idx: number) => ReactNode;
};

/**
 * Pure, distraction-free Justified Waterfall (Google Photos / Eagle style):
 * - Stepless row-height zoom with zero dead zones and zero aspect-ratio cropping.
 * - Clean artwork surface: no cluttered buttons on top of images; only a subtle
 *   top-right cloud indicator dot at rest and a minimal top-left selection checkbox on hover.
 * - All metadata & actions live in the unified Right Inspector Drawer, Context Menu, and Selection Bar.
 */
export function LocalMasonryWall({
  spaceId,
  folders,
  files,
  targetRowHeight,
  selected,
  focusedKey,
  dropFolderTarget,
  draggingPaths,
  reorderDropTarget,
  itemRefs,
  onOpenFolder,
  onStartFolderDrag,
  onFolderDragOver,
  onFolderDragLeave,
  onFolderDrop,
  onStartFileDrag,
  onEndFileDrag,
  onFileDragOver,
  onFileDragLeave,
  onFileDrop,
  onSelectFileClick,
  onToggleSelect,
  onContextFile,
  onPreview,
  renderFolderContextMenu,
  renderFileContextMenu,
}: LocalMasonryWallProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [measuredRatios, setMeasuredRatios] = useState<Record<string, number>>({});

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = (width: number) => {
      if (width > 0) setContainerWidth(width);
    };
    update(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      update(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const recordMeasuredRatio = useCallback((relativePath: string, w: number, h: number) => {
    if (!w || !h || w <= 0 || h <= 0) return;
    const nextRatio = w / h;
    setMeasuredRatios((prev) => {
      const existing = prev[relativePath];
      if (existing !== undefined && Math.abs(existing - nextRatio) < 0.01) return prev;
      return { ...prev, [relativePath]: nextRatio };
    });
  }, []);

  const rows = useMemo(
    () =>
      computeJustifiedRows(
        files,
        containerWidth,
        targetRowHeight,
        JUSTIFIED_GAP_PX,
        (file) => resolveMasonryAspect(file, measuredRatios[file.relativePath]).ratio,
      ),
    [files, containerWidth, targetRowHeight, measuredRatios],
  );

  return (
    <div ref={containerRef} className="space-y-3.5">
      {/* Compact horizontal folder strip */}
      {folders.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {folders.map((folder) => {
            const rowId = `folder:${folder.relativePath}`;
            const isDropTarget = dropFolderTarget === folder.relativePath;
            const isFocused = focusedKey === rowId;
            return (
              <ContextMenu key={folder.relativePath}>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    data-grid-item="true"
                    draggable
                    onDragStart={(e) => onStartFolderDrag(e, folder)}
                    onDragOver={(e) => onFolderDragOver(e, folder.relativePath)}
                    onDragLeave={() => onFolderDragLeave(folder.relativePath)}
                    onDrop={(e) => onFolderDrop(e, folder.relativePath)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenFolder(folder.relativePath);
                    }}
                    onContextMenu={() => {
                      // Keep existing file selection intact on folder right-click.
                    }}
                    className={cn(
                      "inline-flex h-8 max-w-[220px] cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                      isDropTarget
                        ? "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] ring-1 ring-[var(--brand)]/50"
                        : isFocused
                          ? "border-border bg-card text-foreground"
                          : "border-border/65 bg-card/75 text-foreground/90 hover:border-border hover:bg-card",
                    )}
                  >
                    <Folder className="size-3.5 shrink-0 text-[var(--brand)]" />
                    <span className="truncate">{folder.name}</span>
                  </button>
                </ContextMenuTrigger>
                {renderFolderContextMenu(folder)}
              </ContextMenu>
            );
          })}
        </div>
      ) : null}

      {/* Stepless Justified Waterfall Rows */}
      {rows.length > 0 ? (
        <div className="flex flex-col" style={{ gap: `${JUSTIFIED_GAP_PX}px` }}>
          {rows.map((row, rowIdx) => (
            <div
              key={rowIdx}
              className="flex items-stretch"
              style={{ gap: `${JUSTIFIED_GAP_PX}px` }}
            >
              {row.items.map(({ item: file, index: idx, width, height }) => {
                const rowId = `file:${file.relativePath}`;
                const isSelected = selected.has(file.relativePath);
                const isImg = isMasonryImage(file.contentType, file.name);
                const isVid = !isImg && isMasonryVideo(file.contentType, file.name);
                const latestUpload = file.uploads[0] ?? null;
                const aspect = resolveMasonryAspect(file, measuredRatios[file.relativePath]);
                const hasBackendDims = Boolean(file.width && file.height);
                const isDragging = draggingPaths.has(file.relativePath);
                const dropPosition =
                  reorderDropTarget?.path === file.relativePath
                    ? reorderDropTarget.position
                    : null;

                return (
                  <div
                    key={file.relativePath}
                    className="relative shrink-0"
                    style={{
                      width: `${width}px`,
                      height: `${height}px`,
                    }}
                  >
                    {dropPosition ? (
                      <div
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute inset-y-1 z-20 flex flex-col items-center",
                          dropPosition === "before" ? "-left-[6px]" : "-right-[6px]",
                        )}
                      >
                        <span className="size-2 shrink-0 rounded-full bg-[var(--brand)] shadow-[0_0_6px_var(--brand)]" />
                        <span className="w-[2.5px] flex-1 rounded-full bg-[var(--brand)] shadow-[0_0_8px_var(--brand)]" />
                      </div>
                    ) : null}

                    <ContextMenu>
                      <ContextMenuTrigger asChild>
                        <div
                          ref={(el) => {
                            if (el) itemRefs.current.set(rowId, el);
                            else itemRefs.current.delete(rowId);
                          }}
                          data-grid-item="true"
                          draggable
                          onDragStart={(e) => onStartFileDrag(e, file)}
                          onDragEnd={onEndFileDrag}
                          onDragOver={(e) => onFileDragOver(e, file, "horizontal")}
                          onDragLeave={() => onFileDragLeave(file.relativePath)}
                          onDrop={(e) => onFileDrop(e, file)}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectFileClick(file, idx, e);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onPreview(idx);
                          }}
                          onContextMenu={() => onContextFile(file)}
                          className={cn(
                            "group relative size-full cursor-pointer overflow-hidden rounded-[10px] bg-muted/45 transition-[box-shadow,opacity,transform] duration-150 ease-[var(--ease-out)]",
                            isDragging && "scale-[0.96] opacity-40",
                            isSelected
                              ? "ring-2 ring-[var(--brand)] ring-offset-2 ring-offset-background shadow-md"
                              : "ring-1 ring-black/[0.08] hover:shadow-[0_10px_24px_-10px_rgba(15,23,42,0.28)] dark:ring-white/[0.09] dark:hover:shadow-[0_12px_26px_-8px_rgba(0,0,0,0.6)]",
                          )}
                        >
                          {isImg ? (
                            <>
                              <img
                                src={api.localThumbUrl(spaceId, file.relativePath, 640)}
                                alt={file.name}
                                width={file.width}
                                height={file.height}
                                loading={idx < 14 ? "eager" : "lazy"}
                                decoding="async"
                                draggable={false}
                                onLoad={
                                  hasBackendDims
                                    ? undefined
                                    : (e) => {
                                        const img = e.currentTarget;
                                        recordMeasuredRatio(
                                          file.relativePath,
                                          img.naturalWidth,
                                          img.naturalHeight,
                                        );
                                      }
                                }
                                className={cn(
                                  "block size-full object-cover",
                                  aspect.clampedTall && "object-top",
                                )}
                              />
                              {aspect.clampedTall ? (
                                <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[9.5px] font-medium text-white/90 backdrop-blur-sm">
                                  长图
                                </span>
                              ) : null}
                            </>
                          ) : isVid ? (
                            <>
                              <video
                                src={api.localFileUrl(spaceId, file.relativePath)}
                                muted
                                playsInline
                                preload="metadata"
                                onLoadedMetadata={(e) => {
                                  const v = e.currentTarget;
                                  if (v.videoWidth && v.videoHeight) {
                                    recordMeasuredRatio(
                                      file.relativePath,
                                      v.videoWidth,
                                      v.videoHeight,
                                    );
                                  }
                                }}
                                className="block size-full bg-zinc-950/90 object-cover"
                              />
                              <span
                                data-optical-pill="compact"
                                className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[9.5px] font-medium text-white/95 backdrop-blur-md"
                              >
                                <Film className="size-2.5" />
                                <span>视频</span>
                              </span>
                            </>
                          ) : (
                            <div className="flex size-full flex-col items-center justify-center gap-1.5 bg-card/85 px-2.5 text-center">
                              <FileTypeIcon name={file.name} size={height < 130 ? 28 : 38} />
                              <p className="w-full truncate text-[11px] font-medium text-foreground">
                                {file.name}
                              </p>
                              {height >= 130 ? (
                                <p className="w-full truncate text-[10px] tabular-nums text-muted-foreground">
                                  {localFileTypeLabel(file)} · {formatBytes(file.size)}
                                </p>
                              ) : null}
                            </div>
                          )}

                          {/* Minimal top-left selection checkbox (only control on hover) */}
                          <button
                            type="button"
                            aria-label={isSelected ? "取消选择" : "选择"}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleSelect(file.relativePath);
                            }}
                            className={cn(
                              "absolute top-1.5 left-1.5 z-10 flex size-5 cursor-pointer items-center justify-center rounded-full border transition-all",
                              isSelected
                                ? "border-[var(--brand)] bg-[var(--brand)] text-white opacity-100 shadow-xs"
                                : "border-white/80 bg-black/35 text-white opacity-0 backdrop-blur-sm group-hover:opacity-100 hover:bg-black/55",
                            )}
                          >
                            {isSelected ? <Check className="size-3" /> : null}
                          </button>

                          {/* Consistent CloudCheck icon badge matching File Mode (click copies link) */}
                          {latestUpload ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={`已上传到 ${latestUpload.bucket}，点击复制链接`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void copyReceiptLink(spaceId, file.relativePath, latestUpload);
                                  }}
                                  className="absolute top-1.5 right-1.5 z-10 inline-flex size-5 cursor-pointer items-center justify-center rounded-full bg-card/90 text-emerald-600 shadow-xs ring-1 ring-black/[0.08] backdrop-blur-sm transition-colors hover:bg-card dark:bg-zinc-900/90 dark:text-emerald-400 dark:ring-white/12 dark:hover:bg-zinc-900"
                                >
                                  <CloudCheck className="size-3" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent>
                                已上云 · {latestUpload.bucket}（点击复制链接）
                              </TooltipContent>
                            </Tooltip>
                          ) : null}
                        </div>
                      </ContextMenuTrigger>
                      {renderFileContextMenu(file, idx)}
                    </ContextMenu>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
