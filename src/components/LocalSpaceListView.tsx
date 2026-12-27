import { useRef } from "react";
import { useLocalWindow } from "@/hooks/useLocalWindow";
import {
  CloudUpload,
  CopyPlus,
  Eye,
  FolderInput,
  FolderOpen,
  Info,
  Link as LinkIcon,
  Pencil,
  Trash2,
} from "lucide-react";

import {
  FILE_LIST_ROW,
  FOLDER_DROP_TARGET,
  FOLDER_LIST_ROW,
  FileListCells,
  FileListTable,
  FolderListCells,
  ParentFolderRow,
} from "@/components/FileList";
import { FileListActions } from "@/components/FileListActions";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { FolderIcon } from "@/components/Icons";
import { LocalFileContextMenu, LocalFolderContextMenu } from "@/components/LocalSpaceContextMenus";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { useLocalSpaceWorkspace } from "@/components/LocalSpaceWorkspaceContext";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { TableRow } from "@/components/ui/table";
import { LIST_ROW_HEIGHT } from "@/lib/localWindow";
import { parentLocalSubpath } from "@/lib/localPaths";
import { localMaterialStatus } from "@/lib/localStatus";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Finder-style sortable table view. */
export function LocalSpaceListView() {
  const { t } = useI18n();
  const { content, view, selection, drag, canvas, actions } = useLocalSpaceWorkspace();
  const { space, subpath, files, folders, statusByPath } = content;
  const {
    selected,
    focusedKey,
    allSelected,
    someSelected,
    inlineRenamePath,
    inlineRenameDraft,
    inlineRenameBusy,
    setSelected,
    setInlineRenamePath,
    setInlineRenameDraft,
    toggleSelect,
    cancelPendingClick,
    prepareForDoubleClick,
    handleFileSelectClick,
    handleFolderSelectClick,
    commitInlineRename,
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
  const { sort } = view;
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const range = useLocalWindow(bodyRef, canvas.windowRef, files, folders, focusedKey, "list");
  const firstFile = Math.max(0, range.from - folders.length);
  const spacer = (height: number) => height > 0 ? (
    <tr aria-hidden="true"><td colSpan={7} style={{ height, padding: 0, border: 0 }} /></tr>
  ) : null;

  const parentSubpath = parentLocalSubpath(subpath);

  return (
    <FileListTable
      label={space.name}
      rowCount={folders.length + files.length + (subpath ? 2 : 1)}
      bodyRef={bodyRef}
      sort={sort}
      onSort={view.updateSortField}
      checked={allSelected || (someSelected ? "indeterminate" : false)}
      onToggleAll={(next) => setSelected(new Set(next ? files.map(file => file.relativePath) : []))}
    >
      {subpath ? (
        <ParentFolderRow
          onOpen={() => actions.onSubpathChange(parentSubpath)}
          isDropTarget={dropFolderTarget === parentSubpath}
          onDragOver={(event) => handleFolderDragOver(event, parentSubpath)}
          onDragLeave={() => handleFolderDragLeave(parentSubpath)}
          onDrop={(event) => handleFolderDrop(event, parentSubpath)}
        />
      ) : null}

      {spacer(range.before)}
      {folders.slice(range.from, range.to).map((folder, offset) => {
        const folderIndex = range.from + offset;
        const rowId = `folder:${folder.relativePath}`;
        const isFocused = focusedKey === rowId;
        const isDropTarget = dropFolderTarget === folder.relativePath;
        const isRenaming = inlineRenamePath === folder.relativePath;
        return (
          <ContextMenu key={folder.relativePath}>
            <ContextMenuTrigger asChild>
              <TableRow
                data-local-row={rowId}
                data-local-index={folderIndex}
                tabIndex={range.tabStop === rowId ? 0 : -1}
                onFocus={(event) => {
                  if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
                    selection.setFocusedKey(rowId);
                  }
                }}
                aria-selected={isFocused}
                aria-rowindex={folderIndex + (subpath ? 3 : 2)}
                style={range.virtual ? { height: LIST_ROW_HEIGHT } : undefined}
                draggable={!isRenaming}
                onDragStart={(event) => startLocalFolderDrag(event, folder)}
                onClick={(event) => handleFolderSelectClick(folder, event.detail)}
                onDoubleClick={() => {
                  if (!isRenaming) {
                    cancelPendingClick();
                    actions.onSubpathChange(folder.relativePath);
                  }
                }}
                onContextMenu={() => {
                  cancelPendingClick();
                }}
                onDragOver={(event) => handleFolderDragOver(event, folder.relativePath)}
                onDragLeave={() => handleFolderDragLeave(folder.relativePath)}
                onDrop={(event) => handleFolderDrop(event, folder.relativePath)}
                className={cn(
                  FOLDER_LIST_ROW,
                  isFocused && "bg-muted/45",
                  isDropTarget && FOLDER_DROP_TARGET,
                )}
              >
                <FolderListCells
                  name={folder.name}
                  editor={isRenaming ? (
                    <div
                      className="flex min-w-0 items-center gap-2.5"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <FolderIcon size={16} className="shrink-0 text-[var(--brand)]" />
                      <input
                        ref={canvas.inlineRenameInputRef}
                        value={inlineRenameDraft}
                        disabled={inlineRenameBusy}
                        onChange={(event) => setInlineRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void commitInlineRename(folder.relativePath, folder.name);
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            setInlineRenamePath(null);
                          }
                        }}
                        onBlur={() => void commitInlineRename(folder.relativePath, folder.name)}
                        className="h-6 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground outline-none ring-2 ring-ring/30"
                        aria-label={t("重命名文件夹")}
                      />
                    </div>
                  ) : null}
                >
                  <FileListActions name={folder.name} tabStop={range.tabStop === rowId}>
                    <DropdownMenuContent align="end" className="w-max min-w-48 whitespace-nowrap">
                      <DropdownMenuItem
                        onSelect={() => actions.onSubpathChange(folder.relativePath)}
                      >
                        <FolderOpen /> {t("打开")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          actions.openMoveDialog([folder.relativePath])
                        }
                      >
                        <FolderInput /> {t("移动到文件夹…")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          actions.openRename(folder.relativePath, folder.name)
                        }
                      >
                        <Pencil /> {t("重命名")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => actions.requestDeleteFolder(folder)}
                      >
                        <Trash2 /> {t("移到废纸篓")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </FileListActions>
                </FolderListCells>
              </TableRow>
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
        const isRenaming = inlineRenamePath === file.relativePath;
        const latestUpload = file.uploads[0] ?? null;
        const isDragging = draggingPaths.has(file.relativePath);
        const dropPosition =
          reorderDropTarget?.path === file.relativePath
            ? reorderDropTarget.position
            : null;

        return (
          <ContextMenu key={file.relativePath}>
            <ContextMenuTrigger asChild>
              <TableRow
                data-local-row={rowId}
                data-local-index={folders.length + index}
                tabIndex={range.tabStop === rowId ? 0 : -1}
                onFocus={(event) => {
                  if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
                    selection.setFocusedKey(rowId);
                  }
                }}
                aria-selected={isSelected}
                aria-rowindex={folders.length + index + (subpath ? 3 : 2)}
                style={range.virtual ? { height: LIST_ROW_HEIGHT } : undefined}
                data-local-check={file.metadataPending || file.uploads.length ? file.relativePath : undefined}
                draggable={!isRenaming}
                onDragStart={(event) => startLocalDrag(event, file)}
                onDragEnd={endLocalDrag}
                onDragOver={(event) => handleFileDragOver(event, file, "vertical")}
                onDragLeave={() => handleFileDragLeave(file.relativePath)}
                onDrop={(event) => handleFileDrop(event, file)}
                onClick={(event) => handleFileSelectClick(file, index, event)}
                onDoubleClick={() => {
                  if (!isRenaming) {
                    prepareForDoubleClick(file.relativePath);
                    view.setPreviewIndex(index);
                  }
                }}
                onContextMenu={() => {
                  cancelPendingClick();
                }}
                data-state={isSelected ? "selected" : undefined}
                className={cn(
                  FILE_LIST_ROW,
                  isDragging && "opacity-40",
                  isFocused && !isSelected && "bg-muted/45",
                  dropPosition === "before" &&
                    "shadow-[inset_0_2px_0_0_var(--brand)]",
                  dropPosition === "after" &&
                    "shadow-[inset_0_-2px_0_0_var(--brand)]",
                )}
              >
                <FileListCells
                  file={file}
                  tabStop={range.tabStop === rowId}
                  selected={isSelected}
                  focused={isFocused}
                  onToggle={() => {
                    canvas.anchorFileKeyRef.current = file.relativePath;
                    toggleSelect(file.relativePath);
                  }}
                  renderStatus={(className) => (
                    <LocalStatusBadge
                      tabIndex={range.tabStop === rowId ? 0 : -1}
                      className={className}
                      status={statusByPath.get(file.relativePath) ?? localMaterialStatus(file)}
                    />
                  )}
                  editor={isRenaming ? (
                    <div
                      className="flex min-w-0 items-center gap-2.5"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <FileTypeIcon name={file.name} size={16} />
                      <input
                        ref={canvas.inlineRenameInputRef}
                        value={inlineRenameDraft}
                        disabled={inlineRenameBusy}
                        onChange={(event) => setInlineRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void commitInlineRename(file.relativePath, file.name);
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            setInlineRenamePath(null);
                          }
                        }}
                        onBlur={() => void commitInlineRename(file.relativePath, file.name)}
                        className="h-6 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground outline-none ring-2 ring-ring/30"
                        aria-label={t("重命名文件")}
                      />
                    </div>
                  ) : null}
                >
                  <FileListActions
                    name={file.name}
                    tabStop={range.tabStop === rowId}
                    quick={[
                      actions.openInspector && {
                        icon: Info, label: t("查看详情"), run: () => actions.inspectFile(file),
                      },
                      {
                        icon: LinkIcon,
                        label: t(latestUpload ? "复制云端链接" : "上传并复制链接"),
                        run: () => void actions.handleCopyCloudLink([file.relativePath]),
                      },
                      {
                        icon: CloudUpload, label: t("上传到 R2 桶"),
                        run: () => actions.openPromoteDialog([file.relativePath], "upload"),
                      },
                    ]}
                  >
                    <DropdownMenuContent
                      align="end"
                      className="w-max min-w-52 whitespace-nowrap"
                    >
                      <DropdownMenuItem
                        onSelect={() => view.setPreviewIndex(index)}
                      >
                        <Eye /> {t("预览")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => actions.openMoveDialog([file.relativePath])}
                      >
                        <FolderInput /> {t("移动到文件夹…")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => void actions.duplicateEntry(file.relativePath)}
                      >
                        <CopyPlus /> {t("创建本地副本")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => actions.openRename(file.relativePath, file.name)}
                      >
                        <Pencil /> {t("重命名")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          void actions.revealLocalEntry(
                            space.id,
                            file.relativePath,
                          )
                        }
                      >
                        <FolderOpen /> {t("在 Finder 中显示")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => actions.requestDeleteFiles([file])}
                      >
                        <Trash2 /> {t("移到废纸篓")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </FileListActions>
                </FileListCells>
              </TableRow>
            </ContextMenuTrigger>
            <LocalFileContextMenu file={file} index={index} />
          </ContextMenu>
        );
      })}
      {spacer(range.after)}
    </FileListTable>
  );
}
