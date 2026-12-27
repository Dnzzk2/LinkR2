import { useCallback, useMemo, useState, type DragEvent } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import {
  isInternalLocalDrag,
  LOCAL_DRAG_MIME,
  LOCAL_FOLDER_DRAG_MIME,
} from "@/lib/localDrag";
import {
  computeReorderedNames,
  filterAndSortLocalFiles,
  writeStoredLocalSort,
  type LocalSortState,
} from "@/lib/localSort";
import { notify } from "@/lib/notify";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

type LocalSpaceDragOptions = {
  spaceId: string;
  subpath: string;
  files: LocalFileEntry[];
  manualOrder: string[];
  setManualOrder: (order: string[]) => void;
  sort: LocalSortState;
  setSort: (sort: LocalSortState) => void;
  selected: Set<string>;
  fileByPath: ReadonlyMap<string, LocalFileEntry>;
  captureFlipRects: () => void;
  reload: (silent?: boolean) => Promise<void>;
  moveEntriesTo: (paths: string[], targetSubpath: string) => void | Promise<void>;
};

/**
 * Internal drag-and-drop for local entries: reordering within the current
 * folder, auto-switching to manual sort, and dropping files onto folders.
 */
export function useLocalSpaceDrag({
  spaceId,
  subpath,
  files,
  manualOrder,
  setManualOrder,
  sort,
  setSort,
  selected,
  fileByPath,
  captureFlipRects,
  reload,
  moveEntriesTo,
}: LocalSpaceDragOptions) {
  const { t } = useI18n();
  const [dropFolderTarget, setDropFolderTarget] = useState<string | null>(null);
  const [draggingPaths, setDraggingPaths] = useState<Set<string>>(() => new Set());
  const [reorderDropTarget, setReorderDropTarget] = useState<{
    path: string;
    position: "before" | "after";
  } | null>(null);
  const [reorderStatus, setReorderStatus] = useState("");

  const fullSortedFileNames = useMemo(
    () =>
      filterAndSortLocalFiles(files, {
        query: "",
        sort,
        cloudFilter: "all",
        manualOrder,
      }).map((file) => file.name),
    [files, manualOrder, sort],
  );

  const commitReorder = useCallback(
    (draggedPathList: string[], targetFile: LocalFileEntry, position: "before" | "after") => {
      const draggedNames = draggedPathList
        .map((path) => fileByPath.get(path)?.name)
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
        setSort(nextSort);
        writeStoredLocalSort(nextSort);
      }

      setReorderStatus(t(
        position === "before" ? "已移至「{name}」之前，共 {count} 项" : "已移至「{name}」之后，共 {count} 项",
        { count: draggedNames.length, name: targetFile.name },
      ));

      void api.saveLocalOrder(spaceId, subpath, nextOrder).then(() => {
        if (switchedToManual) notify(t("已切换为手动排序并保存顺序"), "success");
      }).catch((cause) => {
        setReorderStatus("");
        notify(messageOf(cause), "error");
        void reload(true);
      });
    },
    [
      captureFlipRects,
      fileByPath,
      fullSortedFileNames,
      reload,
      setManualOrder,
      setSort,
      sort.field,
      spaceId,
      subpath,
      t,
    ],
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
      JSON.stringify({
        spaceId,
        relativePaths: paths,
        files: paths.slice(0, 20).map((relativePath) => {
          const item = fileByPath.get(relativePath);
          return { relativePath, version: item?.version, size: item?.size };
        }),
      }),
    );
    event.dataTransfer.setData("text/plain", file.name);
  };

  const endLocalDrag = useCallback(() => {
    setDraggingPaths(new Set());
    setReorderDropTarget(null);
    setDropFolderTarget(null);
  }, []);

  const resetDragState = useCallback(() => {
    setDraggingPaths(new Set());
    setReorderDropTarget(null);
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
        .map((path) => fileByPath.get(path)?.name)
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
    setReorderDropTarget((previous) =>
      previous?.path === relativePath ? null : previous,
    );
  }, []);

  const handleFileDrop = useCallback(
    (event: DragEvent, targetFile: LocalFileEntry) => {
      if (!event.dataTransfer.types.includes(LOCAL_DRAG_MIME)) return;
      event.preventDefault();
      event.stopPropagation();

      const dropPosition =
        reorderDropTarget?.path === targetFile.relativePath
          ? reorderDropTarget.position
          : "before";

      let paths = Array.from(draggingPaths);
      if (paths.length === 0) {
        const raw = event.dataTransfer.getData(LOCAL_DRAG_MIME);
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { spaceId?: string; relativePaths?: string[] };
            if (parsed.spaceId === spaceId && Array.isArray(parsed.relativePaths)) {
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
        commitReorder(paths, targetFile, dropPosition);
      }
    },
    [commitReorder, draggingPaths, reorderDropTarget, spaceId],
  );

  const startLocalFolderDrag = (event: DragEvent, folder: LocalFolderEntry) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      LOCAL_FOLDER_DRAG_MIME,
      JSON.stringify({ spaceId, relativePaths: [folder.relativePath] }),
    );
    event.dataTransfer.setData("text/plain", folder.name);
  };

  const handleFolderDragOver = (event: DragEvent, targetSubpath: string) => {
    if (!isInternalLocalDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (reorderDropTarget !== null) setReorderDropTarget(null);
    if (dropFolderTarget !== targetSubpath) setDropFolderTarget(targetSubpath);
  };

  const handleFolderDragLeave = (targetSubpath: string) => {
    if (dropFolderTarget === targetSubpath) setDropFolderTarget(null);
  };

  const handleFolderDrop = (event: DragEvent, targetSubpath: string) => {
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
      if (parsed.spaceId === spaceId && Array.isArray(parsed.relativePaths)) {
        const movable = parsed.relativePaths.filter(
          (path) => path !== targetSubpath && !targetSubpath.startsWith(`${path}/`),
        );
        if (movable.length > 0) {
          void moveEntriesTo(movable, targetSubpath);
        }
      }
    } catch {
      // Ignore malformed payload.
    }
  };

  return {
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
  };
}
