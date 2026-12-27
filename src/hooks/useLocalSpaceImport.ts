import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { isInternalLocalDrag } from "@/lib/localDrag";
import { notify } from "@/lib/notify";

type LocalSpaceImportOptions = {
  spaceId: string;
  spaceName: string;
  subpath: string;
  reload: (silent?: boolean) => Promise<void>;
};

/**
 * Imports files into the local folder from the picker, clipboard paste,
 * and external Finder drops. Also owns the drop-overlay visibility state.
 */
export function useLocalSpaceImport({
  spaceId,
  spaceName,
  subpath,
  reload,
}: LocalSpaceImportOptions) {
  const { t } = useI18n();
  const [importing, setImporting] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const dragDepthRef = useRef(0);

  const handleImportFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const items = Array.from(fileList);
      if (items.length === 0) return;
      setImporting(true);
      let okCount = 0;
      try {
        for (const file of items) {
          await api.importLocalFile(spaceId, subpath, file);
          okCount += 1;
        }
        notify(t(okCount === 1 ? "已导入 1 个文件到「{name}」" : "已导入 {count} 个文件到「{name}」",
          { count: okCount, name: spaceName }), "success");
        void reload(true);
      } catch (cause) {
        notify(messageOf(cause), "error");
      } finally {
        setImporting(false);
      }
    },
    [reload, spaceId, spaceName, subpath, t],
  );

  // Paste clipboard image/file directly into local folder (Cmd+V)
  useEffect(() => {
    function handlePaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector('[data-stage-preview="true"], [data-slot="dialog-content"]')) return;
      const items = event.clipboardData?.items;
      if (!items || items.length === 0) return;

      const stamp = new Date()
        .toISOString()
        .replace(/[-:]/g, "")
        .replace("T", "-")
        .slice(0, 15);
      const files: File[] = [];
      let index = 0;
      for (const item of Array.from(items)) {
        if (item.kind !== "file") continue;
        const raw = item.getAsFile();
        if (!raw) continue;
        index += 1;
        const isGeneric =
          !raw.name || /^image\.(png|jpe?g|webp|gif)$/i.test(raw.name);
        const ext =
          raw.type.split("/")[1]?.replace("jpeg", "jpg") ||
          raw.name.split(".").pop() ||
          "png";
        const name = isGeneric
          ? `pasted-${stamp}${index > 1 ? `-${index}` : ""}.${ext}`
          : raw.name;
        files.push(
          isGeneric
            ? new File([raw], name, { type: raw.type || "application/octet-stream" })
            : raw,
        );
      }
      if (files.length === 0) return;
      event.preventDefault();
      void handleImportFiles(files);
    }

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [handleImportFiles]);

  const handleDropZoneDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.dataTransfer.types.includes("Files") &&
      !isInternalLocalDrag(event.dataTransfer)
    ) {
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    }
  };

  const handleDropZoneDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.dataTransfer.types.includes("Files") &&
      !isInternalLocalDrag(event.dataTransfer)
    ) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  };

  const handleDropZoneDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.dataTransfer.types.includes("Files") &&
      !isInternalLocalDrag(event.dataTransfer)
    ) {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDropActive(false);
    }
  };

  const handleDropZoneDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDropActive(false);
    if (isInternalLocalDrag(event.dataTransfer)) return;
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      void handleImportFiles(event.dataTransfer.files);
    }
  };

  return {
    importing,
    dropActive,
    handleImportFiles,
    dropZoneHandlers: {
      onDragEnter: handleDropZoneDragEnter,
      onDragOver: handleDropZoneDragOver,
      onDragLeave: handleDropZoneDragLeave,
      onDrop: handleDropZoneDrop,
    },
  };
}
