import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";

import type { RoutingStrategy } from "@/components/UsageCenter";
import { logActivity } from "@/lib/activity";
import { api } from "@/lib/api";
import { collectDroppedEntries, type FsEntry, type UploadCandidate } from "@/lib/droppedEntries";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { baseOf, folderAncestors, parentOf } from "@/lib/paths";
import { notify, notifyDesktop } from "@/lib/notify";
import { countResumable, isMultipartFile, uploadFile } from "@/lib/upload";
import { useLastValue } from "@/hooks/useLastValue";
import type { ConnectionInfo, Listing, UploadItem } from "@/types";

export type UploadConflictPolicy = "overwrite" | "skip" | "rename";

export type PendingUpload = {
  candidates: UploadCandidate[];
  emptyDirs: string[];
  target: { connection: ConnectionInfo; bucket: string };
  targetPrefix: string;
  existing: Map<string, Set<string>>;
  conflicts: string[];
};

type UploadInput = {
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  listing: Listing | null;
  routingStrategy: RoutingStrategy;
  canDrop?: boolean;
  chooseUploadTarget: (
    totalBytes: number,
  ) => Promise<{ connection: ConnectionInfo; bucket: string } | null>;
  refresh: () => void;
  t: Translate;
};

function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

/**
 * Upload queue: single PUT and 8 MiB multipart with retry/resume, conflict
 * resolution before the batch starts, ZIP import, and drag-and-drop of file or
 * directory trees. Bytes go straight from the browser to R2.
 */
export function useUploads({
  activeConnectionId,
  bucket,
  prefix,
  listing,
  routingStrategy,
  canDrop = true,
  chooseUploadTarget,
  refresh,
  t,
}: UploadInput) {
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(null);
  const lastPendingUpload = useLastValue(pendingUpload);
  const [resumableCount, setResumableCount] = useState(() => countResumable());
  const [dragging, setDragging] = useState(false);

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const activeKeys = useRef<Set<string>>(new Set());
  // Bumped whenever the queue is reset (lock/logout). A running batch compares
  // against it so it stops instead of starting the next file with a new
  // controller after the queue was cleared.
  const uploadRuns = useRef(0);
  const uploadRefreshTimer = useRef<number | null>(null);

  const scheduleUploadRefresh = useCallback(() => {
    if (uploadRefreshTimer.current !== null) {
      window.clearTimeout(uploadRefreshTimer.current);
    }
    uploadRefreshTimer.current = window.setTimeout(() => {
      uploadRefreshTimer.current = null;
      refresh();
    }, 400);
  }, [refresh]);

  useEffect(() => {
    if (!listing) return;
    setUploads((current) =>
      current.filter(
        (upload) =>
          !(
            upload.status === "done" &&
            upload.bucket === bucket &&
            upload.prefix === listing.prefix
          ),
      ),
    );
  }, [listing, bucket]);

  const performUpload = useCallback(
    async (pending: PendingUpload, policy: UploadConflictPolicy) => {
      const { target, targetPrefix } = pending;
      const targetBucket = target.bucket;
      const resolved: UploadCandidate[] = [];
      const run = uploadRuns.current;

      for (const candidate of pending.candidates) {
        const dir = parentOf(candidate.path);
        const name = baseOf(candidate.path);
        const existing = pending.existing.get(dir) ?? new Set<string>();
        pending.existing.set(dir, existing);
        const conflict = existing.has(name);

        if (conflict && policy === "skip") continue;

        let nextName = name;
        if (conflict && policy === "rename") {
          const dot = name.lastIndexOf(".");
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const extension = dot > 0 ? name.slice(dot) : "";
          let index = 1;
          do {
            nextName = `${stem} (${index})${extension}`;
            index += 1;
          } while (existing.has(nextName));
        }

        existing.add(nextName);
        resolved.push({
          file: candidate.file,
          path: `${dir}${nextName}`,
        });
      }

      if (policy === "skip" && pending.conflicts.length > 0) {
        notify(t("已跳过 {count} 个同名文件。", { count: pending.conflicts.length }), "warning");
      }
      if (policy === "rename" && pending.conflicts.length > 0) {
        notify(t("已重命名 {count} 个同名文件。", { count: pending.conflicts.length }), "success");
      }

      const succeeded: UploadCandidate[] = [];
      let failedCount = 0;
      let firstError = "";

      for (const candidate of resolved) {
        // Vault locked or queue reset while the previous file was in flight.
        if (run !== uploadRuns.current) return;
        const key = `${targetPrefix}${candidate.path}`;
        const activeKey = `${target.connection.id}:${targetBucket}:${key}`;
        if (activeKeys.current.has(activeKey)) {
          notify(t("{name} 正在上传，已跳过重复选择。", { name: candidate.path }), "warning");
          continue;
        }
        activeKeys.current.add(activeKey);

        const file = candidate.file;
        const contentType = file.type || "application/octet-stream";
        const id = crypto.randomUUID();
        const multipart = isMultipartFile(file);
        const controller = new AbortController();
        controllers.current.set(id, controller);

        setUploads((current) => [
          {
            id,
            name: candidate.path,
            key,
            progress: 0,
            startedAt: Date.now(),
            size: file.size,
            bucket: targetBucket,
            connectionId: target.connection.id,
            prefix: targetPrefix,
            file,
            status: "uploading",
            mode: multipart ? "multipart" : "single",
            detail: multipart ? t("准备分片…") : undefined,
          },
          ...current,
        ]);

        let lastProgressAt = 0;
        let lastProgressDetail: string | undefined;
        try {
          const result = await uploadFile({
            bucket: targetBucket,
            key,
            file,
            contentType,
            connectionId: target.connection.id,
            signal: controller.signal,
            onProgress: (progress, detail) => {
              const now = performance.now();
              if (
                progress > 0 &&
                progress < 1 &&
                detail === lastProgressDetail &&
                now - lastProgressAt < 80
              ) {
                return;
              }
              lastProgressAt = now;
              lastProgressDetail = detail;
              setUploads((current) =>
                current.map((item) =>
                  item.id === id ? { ...item, progress, detail } : item,
                ),
              );
            },
          });

          succeeded.push(candidate);
          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    progress: 1,
                    status: "done",
                    detail:
                      result.mode === "multipart"
                        ? result.resumedParts > 0
                          ? t("完成 · {parts} 片（恢复 {resumed} 片）", {
                              parts: result.parts,
                              resumed: result.resumedParts,
                            })
                          : t("完成 · {parts} 片", { parts: result.parts })
                        : undefined,
                  }
                : item,
            ),
          );
          logActivity({
            type: "upload",
            connectionId: target.connection.id,
            bucket: targetBucket,
            key,
            size: file.size,
          });
        } catch (cause) {
          const canceled = controller.signal.aborted;
          const errMsg = messageOf(cause);
          if (!canceled) {
            failedCount += 1;
            if (!firstError) firstError = errMsg;
          }
          setUploads((current) =>
            current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    status: canceled ? "canceled" : "error",
                    error: canceled ? t("已取消") : errMsg,
                  }
                : item,
            ),
          );
          if (!controller.signal.aborted) {
            logActivity({
              type: "upload",
              status: "failed",
              connectionId: target.connection.id,
              bucket: targetBucket,
              key,
              size: file.size,
              error: errMsg,
            });
          }
        } finally {
          controllers.current.delete(id);
          activeKeys.current.delete(activeKey);
        }
      }

      if (run !== uploadRuns.current) return;

      if (failedCount === 1) {
        notify(t("上传失败：{message}", { message: firstError }), "error");
        notifyDesktop("LinkR2", t("上传失败：{message}", { message: firstError }));
      } else if (failedCount > 1) {
        notify(
          t("{count} 个文件上传失败：{message}", { count: failedCount, message: firstError }),
          "error",
        );
        notifyDesktop(
          "LinkR2",
          t("{count} 个文件上传失败：{message}", { count: failedCount, message: firstError }),
        );
      } else if (succeeded.length > 0) {
        notifyDesktop(
          "LinkR2",
          succeeded.length === 1
            ? t("已上传 {name}", { name: succeeded[0].path })
            : t("已完成 {count} 个文件上传", { count: succeeded.length }),
        );
      }

      const folders = new Set(pending.emptyDirs);
      for (const candidate of succeeded) {
        for (const dir of folderAncestors(candidate.path)) folders.add(dir);
      }
      let folderErrorShown = false;
      for (const dir of folders) {
        const key = `${targetPrefix}${dir}`;
        try {
          await api.createFolder(target.bucket, key, target.connection.id);
        } catch (cause) {
          if (!folderErrorShown) {
            folderErrorShown = true;
            notify(t("创建空文件夹失败：{message}", { message: messageOf(cause) }), "error");
          }
        }
      }

      setResumableCount(countResumable());
      scheduleUploadRefresh();
    },
    [notify, refresh, t],
  );

  const uploadFiles = useCallback(
    async (input: UploadCandidate[], emptyDirs: string[] = []) => {
      const unique = new Map<string, UploadCandidate>();
      for (const candidate of input) {
        if (!candidate.path) continue;
        unique.set(candidate.path, candidate);
      }
      const candidates = [...unique.values()];
      if (candidates.length === 0 && emptyDirs.length === 0) return;

      const totalBytes = candidates.reduce((total, item) => total + item.file.size, 0);
      const target = await chooseUploadTarget(totalBytes);
      if (!target) {
        notify(
          routingStrategy === "headroom"
            ? t("没有余量足够的连接，先在用量与监控同步或调整额度。")
            : t("没有可用的桶。"),
        );
        return;
      }

      const targetPrefix =
        target.connection.id === activeConnectionId || target.bucket === bucket
          ? prefix
          : "";
      if (target.connection.id !== activeConnectionId) {
        notify(t("余量优先：上传到 {name}", { name: target.connection.name }), "info");
      }

      const existing = new Map<string, Set<string>>();
      const directories = new Set(candidates.map((candidate) => parentOf(candidate.path)));
      try {
        for (const dir of directories) {
          const listing = await api.objects(
            target.bucket,
            `${targetPrefix}${dir}`,
            undefined,
            target.connection.id,
            true,
          );
          existing.set(dir, new Set(listing.files.map((file) => file.name)));
        }
      } catch (cause) {
        notify(t("无法检查同名文件：{message}", { message: messageOf(cause) }), "error");
        return;
      }

      const conflicts = candidates
        .filter((candidate) => {
          const dir = parentOf(candidate.path);
          return existing.get(dir)?.has(baseOf(candidate.path));
        })
        .map((candidate) => candidate.path);

      const pending: PendingUpload = {
        candidates,
        emptyDirs,
        target,
        targetPrefix,
        existing,
        conflicts,
      };

      if (conflicts.length > 0) {
        setPendingUpload(pending);
        return;
      }

      await performUpload(pending, "overwrite");
    },
    [
      activeConnectionId,
      bucket,
      chooseUploadTarget,
      notify,
      performUpload,
      prefix,
      routingStrategy,
    ],
  );

  function cancelUpload(id: string) {
    controllers.current.get(id)?.abort();
  }

  async function retryUpload(upload: UploadItem) {
    if (!upload.file || !upload.bucket || !upload.connectionId) return;
    const controller = new AbortController();
    const activeKey = `${upload.connectionId}:${upload.bucket}:${upload.key}`;
    controllers.current.set(upload.id, controller);
    activeKeys.current.add(activeKey);
    setUploads((current) =>
      current.map((item) =>
        item.id === upload.id
          ? {
              ...item,
              progress: 0,
              startedAt: Date.now(),
              status: "uploading",
              error: undefined,
              detail: undefined,
            }
          : item,
      ),
    );

    try {
      const result = await uploadFile({
        bucket: upload.bucket,
        key: upload.key,
        file: upload.file,
        contentType: upload.file.type || "application/octet-stream",
        connectionId: upload.connectionId,
        signal: controller.signal,
        onProgress: (progress, detail) => {
          setUploads((current) =>
            current.map((item) =>
              item.id === upload.id ? { ...item, progress, detail } : item,
            ),
          );
        },
      });
      setUploads((current) =>
        current.map((item) =>
          item.id === upload.id
            ? {
                ...item,
                progress: 1,
                status: "done",
                detail:
                  result.mode === "multipart"
                    ? t("完成 · {parts} 片", { parts: result.parts })
                    : undefined,
              }
            : item,
        ),
      );
      scheduleUploadRefresh();
    } catch (cause) {
      const canceled = controller.signal.aborted;
      setUploads((current) =>
        current.map((item) =>
          item.id === upload.id
            ? {
                ...item,
                status: canceled ? "canceled" : "error",
                error: canceled ? t("已取消") : messageOf(cause),
              }
            : item,
        ),
      );
    } finally {
      controllers.current.delete(upload.id);
      activeKeys.current.delete(activeKey);
    }
  }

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
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name,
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
        archive.name.replace(/\.zip$/i, "").replace(/[\\/]+/g, "-").trim() ||
        "import";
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
        (
          item as unknown as {
            webkitGetAsEntry?: () => FsEntry | null;
          }
        ).webkitGetAsEntry?.(),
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

  function resolvePendingUpload(policy: UploadConflictPolicy) {
    const pending = pendingUpload;
    if (!pending) return;
    setPendingUpload(null);
    void performUpload(pending, policy);
  }

  const visibleUploads = uploads.filter(
    (upload) =>
      upload.connectionId === activeConnectionId &&
      upload.bucket === bucket &&
      upload.prefix === prefix &&
      !(
        upload.status === "done" &&
        listing?.files.some((file) => file.key === upload.key)
      ),
  );


  /** Abort in-flight uploads and drop the queue (used when locking the vault). */
  const resetUploads = useCallback(() => {
    // Invalidate running batches first: aborting only the current controller
    // would let the loop start the next candidate with a fresh one.
    uploadRuns.current += 1;
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    activeKeys.current.clear();
    setUploads([]);
    setResumableCount(0);
  }, []);

  return {
    resetUploads,
    uploads,
    setResumableCount,
    setUploads,
    pendingUpload,
    setPendingUpload,
    lastPendingUpload,
    resumableCount,
    dragging,
    fileInput,
    folderInput,
    zipInput,
    uploadFiles,
    cancelUpload,
    retryUpload,
    handleFileInput,
    handleFolderInput,
    handleZipInput,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    resolvePendingUpload,
    visibleUploads,
  };
}

export type UseUploadsApi = ReturnType<typeof useUploads>;
