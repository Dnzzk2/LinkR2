import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";

import { collectDroppedEntries, type FsEntry, type UploadCandidate } from "@/lib/droppedEntries";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";

function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

type UploadInputHandlersProps = {
  canDrop: boolean;
  uploadFiles: (input: UploadCandidate[], emptyDirs?: string[]) => Promise<void>;
  t: Translate;
};

export function useUploadInputs({ canDrop, uploadFiles, t }: UploadInputHandlersProps) {
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void uploadFiles(files.map((file) => ({ file, path: file.name })));
  }

  function handleFolderInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const candidates = files.map((file) => ({
      file,
      path:
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    }));
    void uploadFiles(candidates);
  }

  async function handleZipInput(event: ChangeEvent<HTMLInputElement>) {
    const archive = event.target.files?.[0];
    event.target.value = "";
    if (!archive) return;
    if (archive.size > 200 * 1024 * 1024) {
      notify(t("ZIP 超过 200 MB，暂不导入。"), "warning");
      return;
    }

    try {
      const { unzipSync } = await import("fflate");
      const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
      const root =
        archive.name.replace(/\.zip$/i, "").replace(/[\\/]+/g, "-").trim() || "import";
      const candidates: UploadCandidate[] = [];
      const emptyDirs: string[] = [];
      let total = 0;

      for (const [rawPath, data] of Object.entries(entries)) {
        const clean = rawPath.replace(/^\/+/, "");
        if (!clean || clean.split("/").includes("..")) continue;
        total += data.byteLength;
        if (total > 512 * 1024 * 1024) {
          notify(t("ZIP 解压后超过 512 MB，暂不导入。"), "warning");
          return;
        }
        if (clean.endsWith("/")) {
          emptyDirs.push(`${root}/${clean}`);
          continue;
        }
        const parts = clean.split("/");
        const name = parts.pop() ?? clean;
        const dir = parts.length > 0 ? `${parts.join("/")}/` : "";
        candidates.push({
          file: new File([data], name, { type: "application/octet-stream" }),
          path: `${root}/${dir}${name}`,
        });
      }

      if (candidates.length === 0 && emptyDirs.length === 0) {
        notify(t("这个 ZIP 里没有文件。"), "warning");
        return;
      }
      notify(t("正在导入 {name}…", { name: archive.name }), "info");
      await uploadFiles(candidates, emptyDirs);
    } catch (cause) {
      notify(t("ZIP 导入失败：{message}", { message: messageOf(cause) }), "error");
    }
  }

  useEffect(() => {
    if (!canDrop) {
      dragDepth.current = 0;
      setDragging(false);
    }
    const clearDrag = () => {
      dragDepth.current = 0;
      setDragging(false);
    };
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("blur", clearDrag);
    return () => {
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("blur", clearDrag);
    };
  }, [canDrop]);

  function handleDragEnter(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (!canDrop) return;
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (!canDrop) {
      event.dataTransfer.dropEffect = "none";
      return;
    }
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    const nextTarget = event.relatedTarget as Node | null;
    const leftContainer = !nextTarget || !event.currentTarget.contains(nextTarget);
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (leftContainer || dragDepth.current === 0) {
      dragDepth.current = 0;
      setDragging(false);
    }
  }

  async function handleDroppedEntries(entries: FsEntry[]) {
    try {
      const result = await collectDroppedEntries(entries);
      await uploadFiles(result.candidates, result.emptyDirs);
    } catch (cause) {
      notify(t("读取拖入的文件夹失败：{message}", { message: messageOf(cause) }), "error");
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (!canDrop) return;

    const entries = Array.from(event.dataTransfer.items)
      .map((item) =>
        (item as unknown as { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.(),
      )
      .filter((entry): entry is FsEntry => Boolean(entry));

    if (entries.length > 0) {
      void handleDroppedEntries(entries);
      return;
    }

    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void uploadFiles(files.map((file) => ({ file, path: file.name })));
    }
  }

  return {
    dragging,
    fileInput,
    folderInput,
    zipInput,
    handleFileInput,
    handleFolderInput,
    handleZipInput,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  };
}
