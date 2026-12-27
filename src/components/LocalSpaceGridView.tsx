import { useI18n } from "@/lib/i18n";
import { useLocalWindow } from "@/hooks/useLocalWindow";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  LocalFinderFileArt,
  LocalFolderArt,
  LocalFolderClipDefs,
} from "@/components/LocalSpaceFolderArt";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { LocalFileContextMenu, LocalFolderContextMenu } from "@/components/LocalSpaceContextMenus";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import { formatBytes } from "@/lib/format";
import { copyReceiptLink } from "@/lib/localPromotion";
import { localMaterialStatus } from "@/lib/localStatus";
import { cn } from "@/lib/utils";

/** Finder-style icon grid for folders and files. */
export function LocalSpaceGridView() {
  const { t } = useI18n();
  const { content, view, selection, drag, canvas, actions } = useLocalSpaceWorkspace();
  const { space, files, folders, statusByPath } = content;
  const {
    selected,
    focusedKey,
    handleFileSelectClick,
    handleFolderSelectClick,
    cancelPendingClick,
    prepareForDoubleClick,
  } = selection;
  const {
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
  } = drag;

  const range = useLocalWindow(
    canvas.gridContainerRef, canvas.windowRef, files, folders, focusedKey, "grid",
    view.inspectorKey ?? focusedKey,
  );
  const firstFile = Math.max(0, range.from - folders.length);
  return (
    <>
      <LocalFolderClipDefs />
      <div
        ref={canvas.gridContainerRef}
        role="listbox"
        aria-label={space.name}
        aria-multiselectable="true"
        style={range.virtual ? {
          paddingTop: range.before, paddingBottom: range.after, gridAutoRows: "190px",
          gridTemplateColumns: `repeat(${range.columns}, 116px)`, overflowAnchor: "none",
        } : undefined}
        className="relative -mx-2 grid grid-cols-[repeat(auto-fill,116px)] justify-start gap-x-4 gap-y-5"
      >
        {folders.slice(range.from, range.to).map((folder, offset) => {
          const folderIndex = range.from + offset;
          const rowId = `folder:${folder.relativePath}`;
          const isFocused = focusedKey === rowId;
          const isDropTarget = dropFolderTarget === folder.relativePath;
          return (
            <ContextMenu key={folder.relativePath}>
              <ContextMenuTrigger asChild>
                <div
                  ref={(element) => {
                    if (element) canvas.itemRefs.current.set(rowId, element);
                    else canvas.itemRefs.current.delete(rowId);
                  }}
                  data-grid-item="true"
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
                  draggable
                  onDragStart={(event) => startLocalFolderDrag(event, folder)}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleFolderSelectClick(folder, event.detail);
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    cancelPendingClick();
                    actions.onSubpathChange(folder.relativePath);
                  }}
                  onContextMenu={() => {
                    cancelPendingClick();
                  }}
                  onDragOver={(event) => handleFolderDragOver(event, folder.relativePath)}
                  onDragLeave={() => handleFolderDragLeave(folder.relativePath)}
                  onDrop={(event) => handleFolderDrop(event, folder.relativePath)}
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
                    <LocalFolderArt />
                  </div>
                  <p
                    className={cn(
                      "mt-1.5 line-clamp-2 w-full break-all rounded-[5px] px-1.5 py-0.5 text-[12.5px] leading-4 font-medium",
                      isFocused
                        ? "bg-[var(--brand)] text-white"
                        : "text-foreground/95",
                    )}
                  >
                    {folder.name}
                  </p>
                </div>
              </ContextMenuTrigger>
              <LocalFolderContextMenu folder={folder} />
            </ContextMenu>
          );
        })}

        {files.slice(firstFile, Math.max(0, range.to - folders.length)).map((file, offset) => {
          const index = firstFile + offset;
          const rowId = `file:${file.relativePath}`;
          const isSelected = selected.has(file.relativePath);
          const isFocused = focusedKey === rowId;
          const latestUpload = file.uploads[0] ?? null;
          const materialStatus =
            statusByPath.get(file.relativePath) ?? localMaterialStatus(file);
          const isDragging = draggingPaths.has(file.relativePath);
          const dropPosition =
            reorderDropTarget?.path === file.relativePath
              ? reorderDropTarget.position
              : null;
          return (
            <ContextMenu key={file.relativePath}>
              <ContextMenuTrigger asChild>
                <div
                  ref={(element) => {
                    if (element) canvas.itemRefs.current.set(rowId, element);
                    else canvas.itemRefs.current.delete(rowId);
                  }}
                  data-local-row={rowId}
                  data-local-index={folders.length + index}
                  tabIndex={range.tabStop === rowId ? 0 : -1}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
                      selection.setFocusedKey(rowId);
                    }
                  }}
                  aria-selected={isSelected}
                  role="option"
                  aria-label={file.name}
                  aria-posinset={folders.length + index + 1}
                  aria-setsize={folders.length + files.length}
                  data-local-check={file.metadataPending || file.uploads.length ? file.relativePath : undefined}
                  data-grid-item="true"
                  draggable
                  onDragStart={(event) => startLocalDrag(event, file)}
                  onDragEnd={endLocalDrag}
                  onDragOver={(event) => handleFileDragOver(event, file, "horizontal")}
                  onDragLeave={() => handleFileDragLeave(file.relativePath)}
                  onDrop={(event) => handleFileDrop(event, file)}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleFileSelectClick(file, index, event);
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    prepareForDoubleClick(file.relativePath);
                    view.setPreviewIndex(index);
                  }}
                  onContextMenu={() => {
                    cancelPendingClick();
                  }}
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
                  {dropPosition ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute inset-y-2 z-20 w-[2.5px] rounded-full bg-[var(--brand)] shadow-[0_0_8px_var(--brand)]",
                        dropPosition === "before" ? "-left-[7px]" : "-right-[7px]",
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
                        className="justify-center text-[12.5px] leading-4 font-medium"
                      />
                    </div>
                    <p className="mt-0.5 truncate text-xs leading-4 tabular-nums text-muted-foreground">
                      {formatBytes(file.size)}
                    </p>
                    {materialStatus !== "local_only" ? (
                      <div className="mt-1 flex justify-center">
                        <LocalStatusBadge tabIndex={-1}
                          status={materialStatus}
                          onClick={
                            materialStatus === "uploaded" && latestUpload
                              ? (event) => {
                                  event.stopPropagation();
                                  void copyReceiptLink(
                                    space.id,
                                    file.relativePath,
                                    latestUpload,
                                    t,
                                  );
                                }
                              : undefined
                          }
                          actionLabel={
                            materialStatus === "uploaded"
                              ? t("点击复制云端链接。")
                              : undefined
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              </ContextMenuTrigger>
              <LocalFileContextMenu file={file} index={index} />
            </ContextMenu>
          );
        })}
      </div>
    </>
  );
}
