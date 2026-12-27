import { useLocalWindow } from "@/hooks/useLocalWindow";
import { PreviewImage, PreviewVideo } from "@/components/PreviewMedia";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Check, Film, Folder } from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { LocalFileContextMenu, LocalFolderContextMenu } from "@/components/LocalSpaceContextMenus";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import {
  computeJustifiedRows,
  isMasonryImage,
  isMasonryVideo,
  resolveMasonryAspect,
} from "@/lib/localMasonry";
import { cancelGridMove, playGridMoves, skipGridMotion } from "@/lib/motion";
import { localFileTypeLabel } from "@/lib/localSort";
import { localMaterialStatus } from "@/lib/localStatus";
import { copyReceiptLink } from "@/lib/localPromotion";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

const JUSTIFIED_GAP_PX = 10;

/**
 * Pure, distraction-free Justified Waterfall (Google Photos / Eagle style):
 * - Stepless row-height zoom with zero dead zones and zero aspect-ratio cropping.
 * - Clean artwork surface: no cluttered buttons on top of images; only a subtle
 *   top-right cloud indicator dot at rest and a minimal top-left selection checkbox on hover.
 * - All metadata & actions live in the unified Right Inspector Drawer, Context Menu, and Selection Bar.
 */
export function LocalMasonryWall() {
  const { t } = useI18n();
  const { content, view, selection, drag, canvas, actions } = useLocalSpaceWorkspace();
  const { space: { id: spaceId }, folders, files, statusByPath } = content;
  const { masonrySize: targetRowHeight, setPreviewIndex: onPreview } = view;
  const {
    selected,
    focusedKey,
    handleFileSelectClick: onSelectFileClick,
    handleFolderSelectClick,
    toggleSelect: onToggleSelect,
    cancelPendingClick,
    prepareForDoubleClick,
  } = selection;
  const {
    dropFolderTarget,
    draggingPaths,
    reorderDropTarget,
    handleFolderDragOver: onFolderDragOver,
    handleFolderDragLeave: onFolderDragLeave,
    handleFolderDrop: onFolderDrop,
    startLocalDrag: onStartFileDrag,
    endLocalDrag: onEndFileDrag,
    handleFileDragOver: onFileDragOver,
    handleFileDragLeave: onFileDragLeave,
    handleFileDrop: onFileDrop,
    startLocalFolderDrag: onStartFolderDrag,
  } = drag;
  const { itemRefs } = canvas;
  const { onSubpathChange: onOpenFolder } = actions;
  const renderFolderContextMenu = (folder: LocalFolderEntry) => (
    <LocalFolderContextMenu folder={folder} />
  );
  const renderFileContextMenu = (file: LocalFileEntry, index: number) => (
    <LocalFileContextMenu file={file} index={index} />
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [measuredRatios, setMeasuredRatios] = useState<Record<string, number>>({});

  const recordMeasuredRatio = useCallback((relativePath: string, w: number, h: number) => {
    if (!w || !h || w <= 0 || h <= 0) return;
    const nextRatio = w / h;
    setMeasuredRatios((prev) => {
      const existing = prev[relativePath];
      if (existing !== undefined && Math.abs(existing - nextRatio) < 0.01) return prev;
      return { ...prev, [relativePath]: nextRatio };
    });
  }, []);

  const layout = useCallback((containerWidth: number) => {
    const rows = computeJustifiedRows(
      files, containerWidth, targetRowHeight, JUSTIFIED_GAP_PX,
      (file) => resolveMasonryAspect(file, measuredRatios[file.relativePath]).ratio,
    );
    const folderColumns = Math.max(1, Math.floor(((containerWidth || 720) + 8) / 156));
    const folderRows = Math.ceil(folders.length / folderColumns);
    const offsets = [0];
    const starts = [0];
    for (let i = 1; i <= folderRows; i++) {
      offsets.push(i * 40);
      starts.push(Math.min(folders.length, i * folderColumns));
    }
    for (const row of rows) {
      offsets.push(offsets[offsets.length - 1] + row.height + JUSTIFIED_GAP_PX);
      starts.push(starts[starts.length - 1] + row.items.length);
    }
    return { offsets, starts, rows, folderRows };
  }, [files, targetRowHeight, measuredRatios, folders.length]);
  const beforeResize = useRef<Map<string, DOMRect> | null>(null);
  const captureTiles = useCallback((from: number, to: number) => {
    beforeResize.current = null;
    if (skipGridMotion() || to - from > 80) return;
    const snapshot = new Map<string, DOMRect>();
    const end = Math.min(to - folders.length, files.length);
    for (let i = Math.max(0, from - folders.length); i < end; i++) {
      const key = `file:${files[i].relativePath}`;
      const tile = itemRefs.current.get(key)?.parentElement;
      if (tile) snapshot.set(key, tile.getBoundingClientRect());
    }
    beforeResize.current = snapshot;
  }, [files, folders.length, itemRefs]);

  const range = useLocalWindow(
    containerRef, canvas.windowRef, files, folders, focusedKey, layout,
    view.inspectorKey ?? focusedKey, captureTiles,
  );
  const { rows, folderRows } = range.gallery!;
  useLayoutEffect(() => {
    const previous = beforeResize.current;
    beforeResize.current = null;
    if (!previous) return;
    // Read the new layout without any remaining translation/scale from an
    // interrupted drawer glide. The snapshot already includes that motion.
    for (const key of previous.keys()) {
      const tile = itemRefs.current.get(key)?.parentElement;
      if (tile) cancelGridMove(tile);
    }
    if (skipGridMotion()) return;
    const moves = [];
    for (const [key, rect] of previous) {
      const tile = itemRefs.current.get(key)?.parentElement;
      if (!tile?.animate) continue;
      const bounds = tile.getBoundingClientRect();
      if (!bounds.width || !rect.width) continue;
      const dx = rect.left - bounds.left;
      const dy = rect.top - bounds.top;
      const scale = rect.width / bounds.width;
      if (Math.hypot(dx, dy) > 0.5 || Math.abs(rect.width - bounds.width) > 0.5) {
        moves.push({ el: tile, dx, dy, scale });
      }
    }
    playGridMoves(moves);
  }, [rows, itemRefs]);
  const firstRow = Math.max(0, range.first - folderRows);
  const lastRow = Math.max(0, range.last - folderRows);
  return (
    <div
      ref={containerRef}
      role="listbox"
      aria-label={content.space.name}
      aria-multiselectable="true"
      className="space-y-2"
      style={{ paddingTop: range.before, paddingBottom: range.after, overflowAnchor: "none" }}
    >
      {/* Compact horizontal folder strip */}
      {range.from < folders.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-2">
          {folders.slice(range.from, range.to).map((folder, offset) => {
            const folderIndex = range.from + offset;
            const rowId = `folder:${folder.relativePath}`;
            const isDropTarget = dropFolderTarget === folder.relativePath;
            const isFocused = focusedKey === rowId;
            return (
              <ContextMenu key={folder.relativePath}>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    data-local-row={rowId}
                    data-local-index={folderIndex}
                    tabIndex={range.tabStop === rowId ? 0 : -1}
                    onFocus={(event) => {
                      if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
                        selection.setFocusedKey(rowId);
                      }
                    }}
                    aria-selected={isFocused}
                    role="option"
                    aria-label={folder.name}
                    aria-posinset={folderIndex + 1}
                    aria-setsize={folders.length + files.length}
                    data-grid-item="true"
                    draggable
                    onDragStart={(e) => onStartFolderDrag(e, folder)}
                    onDragOver={(e) => onFolderDragOver(e, folder.relativePath)}
                    onDragLeave={() => onFolderDragLeave(folder.relativePath)}
                    onDrop={(e) => onFolderDrop(e, folder.relativePath)}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleFolderSelectClick(folder, e.detail);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      cancelPendingClick();
                      onOpenFolder(folder.relativePath);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenFolder(folder.relativePath);
                      }
                    }}
                    onContextMenu={() => {
                      cancelPendingClick();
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

      {/* One keyed sibling list keeps decoded photos and video nodes alive across row breaks. */}
      {rows.length > 0 ? (
        <div className="grid grid-cols-1" style={{ rowGap: JUSTIFIED_GAP_PX }}>
          {rows.slice(firstRow, lastRow).flatMap((row, rowIdx) =>
            row.items.map(({ item: file, index: idx, left, width, height }) => {
              const rowId = `file:${file.relativePath}`;
              const isSelected = selected.has(file.relativePath);
              const isImg = isMasonryImage(file.contentType, file.name);
              const isVid = !isImg && isMasonryVideo(file.contentType, file.name);
              const latestUpload = file.uploads[0] ?? null;
              const materialStatus = statusByPath.get(file.relativePath) ?? localMaterialStatus(file);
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
                  className="relative origin-top-left"
                  style={{ gridRow: rowIdx + 1, gridColumn: 1, marginLeft: left, width, height }}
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
                        data-local-row={rowId}
                        data-local-index={folders.length + idx}
                        tabIndex={range.tabStop === rowId ? 0 : -1}
                        onFocus={(event) => {
                          if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
                            selection.setFocusedKey(rowId);
                          }
                        }}
                        aria-selected={isSelected}
                        role="option"
                        aria-label={file.name}
                        aria-posinset={folders.length + idx + 1}
                        aria-setsize={folders.length + files.length}
                        data-local-check={file.metadataPending || file.uploads.length ? file.relativePath : undefined}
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
                          prepareForDoubleClick(file.relativePath);
                          onPreview(idx);
                        }}
                        onContextMenu={() => {
                          cancelPendingClick();
                        }}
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
                            <PreviewImage
                              data-preview-key={file.relativePath}
                              src={api.localThumbUrl(spaceId, file.relativePath, 640)}
                              alt={file.name}
                              width={file.width}
                              height={file.height}
                              loading={idx < 14 ? "eager" : "lazy"}
                              decoding="async"
                              draggable={false}
                              onLoad={(event) => {
                                const img = event.currentTarget;
                                img.dataset.loaded = "true";
                                if (!hasBackendDims) {
                                  recordMeasuredRatio(file.relativePath, img.naturalWidth, img.naturalHeight);
                                }
                              }}
                              className={cn(
                                "block size-full object-cover motion-safe:data-[loaded=true]:animate-[motion-fade-in_200ms_var(--ease-out)_backwards]",
                                aspect.clampedTall && "object-top",
                              )}
                            />
                            {aspect.clampedTall ? (
                              <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[9.5px] font-medium text-white/90 backdrop-blur-sm">
                                {t("长图")}
                              </span>
                            ) : null}
                          </>
                        ) : isVid ? (
                          <>
                            <PreviewVideo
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
                              <span>{t("视频")}</span>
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
                                {localFileTypeLabel(file, t)} · {formatBytes(file.size)}
                              </p>
                            ) : null}
                          </div>
                        )}

                        {/* Minimal top-left selection checkbox (only control on hover) */}
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={t(isSelected ? "取消选择" : "选择")}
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

                        {file.uploads.length > 0 || file.metadataPending ? (
                          <LocalStatusBadge tabIndex={-1}
                            status={materialStatus}
                            onClick={
                              materialStatus === "uploaded" && latestUpload
                                ? (event: ReactMouseEvent<HTMLButtonElement>) => {
                                    event.stopPropagation();
                                    void copyReceiptLink(spaceId, file.relativePath, latestUpload, t);
                                  }
                                : undefined
                            }
                            actionLabel={
                              materialStatus === "uploaded" ? t("点击复制云端链接。") : undefined
                            }
                            className="absolute top-1.5 right-1.5 z-10 bg-card/90 shadow-xs backdrop-blur-sm dark:bg-zinc-900/90"
                          />
                        ) : null}
                      </div>
                    </ContextMenuTrigger>
                    {renderFileContextMenu(file, idx)}
                  </ContextMenu>
                </div>
              );
            }),
          )}
        </div>
      ) : null}
    </div>
  );
}
