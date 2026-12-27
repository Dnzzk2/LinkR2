import { nextItem } from "@/lib/localWindow";
import type { WindowController } from "./useLocalWindow";
import { useEffect, useRef, type MutableRefObject, type RefObject } from "react";

import type { LocalViewMode } from "@/lib/localSort";
import type { LocalFileEntry, LocalFolderEntry } from "@/types";

type LocalSpaceShortcutsOptions = {
  previewIndex: number | null;
  inlineRenamePath: string | null;
  filteredFiles: LocalFileEntry[];
  filteredFolders: LocalFolderEntry[];
  selectedFiles: LocalFileEntry[];
  selected: Set<string>;
  focusedKey: string | null;
  viewMode: LocalViewMode;
  inspectorOpen: boolean;
  canvasRef: RefObject<HTMLDivElement | null>;
  windowRef: RefObject<WindowController | null>;
  localSearchInputRef: RefObject<HTMLInputElement | null>;
  anchorFileKeyRef: MutableRefObject<string | null>;
  cancelPendingClick: () => void;
  setSelected: (selected: Set<string>) => void;
  setFocusedKey: (key: string | null) => void;
  setPreviewIndex: (index: number) => void;
  onSubpathChange: (subpath: string) => void;
  openRename: (relativePath: string, name: string) => void;
  requestDeleteFiles: (files: LocalFileEntry[]) => void;
  requestDeleteFolder: (folder: LocalFolderEntry) => void;
  commitReorder: (
    draggedPathList: string[],
    targetFile: LocalFileEntry,
    position: "before" | "after",
  ) => void;
};

/**
 * Desktop file-manager keyboard shortcuts for the local space.
 * The listener is installed once; handlers read the latest render's values
 * through a ref so they never go stale.
 */
export function useLocalSpaceShortcuts(options: LocalSpaceShortcutsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const {
        previewIndex,
        inlineRenamePath,
        cancelPendingClick,
        filteredFiles,
        filteredFolders,
        selectedFiles,
        selected,
        focusedKey,
        windowRef,
        canvasRef,
        localSearchInputRef,
        anchorFileKeyRef,
        setSelected,
        setFocusedKey,
        setPreviewIndex,
        onSubpathChange,
        openRename,
        requestDeleteFiles,
        requestDeleteFolder,
        commitReorder,
      } = optionsRef.current;

      if (event.defaultPrevented || event.isComposing || previewIndex !== null) return;
      if (inlineRenamePath) return;
      if (document.querySelector('[data-slot="dialog-content"], [role="menu"], [role="combobox"][aria-expanded="true"]')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!target?.matches("[data-local-row]") && target?.closest("button, a, [role=checkbox], [role=tab]")) return;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        if (filteredFiles.length > 0) {
          event.preventDefault();
          setSelected(new Set(filteredFiles.map((file) => file.relativePath)));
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

      if (!event.altKey && !event.metaKey && !event.ctrlKey &&
          ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
        const total = filteredFolders.length + filteredFiles.length;
        if (!total) return;
        const current = focusedKey?.startsWith("folder:")
          ? filteredFolders.findIndex(f => f.relativePath === focusedKey.slice(7))
          : filteredFiles.findIndex(f => f.relativePath === (focusedKey?.slice(5) ?? selectedFiles[0]?.relativePath));
        const index = current < 0 || focusedKey?.startsWith("folder:") ? current : current + filteredFolders.length;
        const next = nextItem(index, total, event.key, windowRef.current?.map);
        const folder = filteredFolders[next];
        const fileIndex = next - filteredFolders.length;
        const file = filteredFiles[fileIndex];
        if (!folder && !file) return;
        event.preventDefault();
        cancelPendingClick();
        const rowId = folder ? `folder:${folder.relativePath}` : `file:${file.relativePath}`;
        setFocusedKey(rowId);
        if (folder) {
          if (!event.shiftKey) setSelected(new Set());
        } else {
          const anchor = event.shiftKey ? filteredFiles.findIndex(f => f.relativePath === anchorFileKeyRef.current) : -1;
          if (anchor >= 0) {
            const start = Math.min(anchor, fileIndex);
            const end = Math.max(anchor, fileIndex);
            setSelected(new Set(filteredFiles.slice(start, end + 1).map(f => f.relativePath)));
          } else {
            anchorFileKeyRef.current = file.relativePath;
            setSelected(new Set([file.relativePath]));
          }
        }
        const canvas = canvasRef.current;
        const move = () => {
          const el = canvas?.querySelector<HTMLElement>(`[data-local-index="${next}"]`);
          if (!el || !el.isConnected) return false;
          el.focus({ preventScroll: true });
          el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          return true;
        };
        if (!move()) windowRef.current?.reveal(next);
        return;
      }

      const activeFile =
        focusedKey?.startsWith("file:")
          ? filteredFiles.find((file) => file.relativePath === focusedKey.slice(5))
          : selectedFiles.length === 1
            ? selectedFiles[0]
            : undefined;
      const activeFolder = focusedKey?.startsWith("folder:")
        ? filteredFolders.find((folder) => folder.relativePath === focusedKey.slice(7))
        : undefined;

      if (event.key === " ") {
        if (activeFile) {
          event.preventDefault();
          const index = filteredFiles.findIndex(
            (file) => file.relativePath === activeFile.relativePath,
          );
          if (index >= 0) setPreviewIndex(index);
        }
        return;
      }

      if (event.key === "Enter") {
        if (activeFolder) {
          event.preventDefault();
          onSubpathChange(activeFolder.relativePath);
        } else if (activeFile) {
          event.preventDefault();
          const index = filteredFiles.findIndex(
            (file) => file.relativePath === activeFile.relativePath,
          );
          if (index >= 0) setPreviewIndex(index);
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
        const index = filteredFiles.findIndex(
          (file) => file.relativePath === activeFile.relativePath,
        );
        if (index >= 0) {
          const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
          const neighborIndex = backward ? index - 1 : index + 1;
          const neighbor = filteredFiles[neighborIndex];
          if (neighbor) {
            event.preventDefault();
            commitReorder(
              [activeFile.relativePath],
              neighbor,
              backward ? "before" : "after",
            );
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
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
