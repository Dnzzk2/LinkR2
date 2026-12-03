import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { BatchTransferResult } from "@/components/BatchTransferDialog";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { logActivity } from "@/lib/activity";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { buildPublicUrl } from "@/lib/paths";
import { holdAction, holdDeleteIndicator, settleSpinner } from "@/lib/timing";
import { useLastValue } from "@/hooks/useLastValue";
import type { FileEntry, FolderEntry, Listing } from "@/types";

type FileActionsInput = {
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  t: Translate;
  selected: Set<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setSearchSelected: (next: Set<string>) => void;
  patchListing: (mutate: (listing: Listing) => Listing) => void;
  patchResults: (mutate: (results: FileEntry[]) => FileEntry[]) => void;
  fileEntryFor: (key: string, size: number) => FileEntry;
  clearListingCache: () => void;
  searchSelectedFiles: () => FileEntry[];
};

/**
 * Single-file and batch mutations (delete, rename/move, copy, folder create and
 * empty-folder delete) plus the dialog state that drives them. Mutations patch
 * the current listing in place instead of re-listing the prefix.
 */
export function useFileActions({
  activeConnectionId,
  bucket,
  prefix,
  t,
  selected,
  setSelected,
  setSearchSelected,
  patchListing,
  patchResults: patchSearchResults,
  fileEntryFor,
  clearListingCache,
  searchSelectedFiles,
}: FileActionsInput) {
  const [shareTargets, setShareTargets] = useState<FileEntry[] | null>(null);
  const [moveBucket, setMoveBucket] = useState("");
  const [copyBucket, setCopyBucket] = useState("");
  const [batchTransfer, setBatchTransfer] = useState<{
    mode: "move" | "copy";
    files: FileEntry[];
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FileEntry | null>(null);
  const lastPendingDelete = useLastValue(pendingDelete);
  const [deleting, setDeleting] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<FileEntry | null>(null);
  const [copyTarget, setCopyTarget] = useState<FileEntry | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchKeys, setBatchKeys] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [pendingFolderDelete, setPendingFolderDelete] = useState<FolderEntry | null>(null);
  const lastPendingFolderDelete = useLastValue(pendingFolderDelete);
  const [folderDeleting, setFolderDeleting] = useState(false);
  const [folderDeleteError, setFolderDeleteError] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const busyKeysRef = useRef<Set<string>>(new Set());
  const busyFoldersRef = useRef<Set<string>>(new Set());

  function lockKeys(keys: string[]): string[] {
    const acquired: string[] = [];
    for (const k of keys) {
      if (!busyKeysRef.current.has(k)) {
        busyKeysRef.current.add(k);
        acquired.push(k);
      }
    }
    if (acquired.length > 0) {
      setBusyKeys(new Set(busyKeysRef.current));
    }
    return acquired;
  }

  function unlockKeys(keys: string[]) {
    let changed = false;
    for (const k of keys) {
      if (busyKeysRef.current.delete(k)) changed = true;
    }
    if (changed) {
      setBusyKeys(new Set(busyKeysRef.current));
    }
  }

  function requestFolderDelete(folder: FolderEntry | null) {
    if (folder && busyFoldersRef.current.has(folder.prefix)) {
      notify(t("有文件正在移入该文件夹，请稍后再试。"), "warning");
      return;
    }
    setPendingFolderDelete(folder);
  }

  useEffect(() => {
    setFolderDeleteError(null);
  }, [pendingFolderDelete]);

  async function copyMarkdown(file: FileEntry, publicBaseUrl?: string) {
    try {
      let url: string;
      if (publicBaseUrl) {
        url = buildPublicUrl(publicBaseUrl, file.key);
      } else {
        const presigned = await api.presignDownload(bucket, file.key, false, {
          expiresIn: 3600,
        });
        url = presigned.url;
      }
      await navigator.clipboard.writeText(`![${file.name}](${url})`);
      notify(
        publicBaseUrl
          ? t("已复制 Markdown 链接")
          : t("已复制 Markdown 链接（临时，配置公开域名后会变成永久链接）"),
        publicBaseUrl ? "success" : "warning",
      );
    } catch (cause) {
      notify(messageOf(cause), "error");
    }
  }

  function openShare(files: FileEntry[]) {
    if (files.length === 0) return;
    setShareTargets(files);
  }

  async function confirmDelete() {
    if (!pendingDelete || !bucket) return;

    const deletedKey = pendingDelete.key;
    const startedAt = performance.now();
    setDeleting(true);
    try {
      await api.deleteObject(bucket, deletedKey);
      await holdDeleteIndicator(startedAt);
      if (activeConnectionId) logActivity({ type: "delete", connectionId: activeConnectionId, bucket, key: deletedKey });
      notify(t("已删除 {name}", { name: pendingDelete.name }), "success");
      setPendingDelete(null);
      setSelected((current) => {
        const next = new Set(current);
        next.delete(deletedKey);
        return next;
      });
      const applyRemoval = () => {
        patchListing((listing) => ({
          ...listing,
          files: listing.files.filter((file) => file.key !== deletedKey),
        }));
        patchSearchResults((results) => results.filter((file) => file.key !== deletedKey));
      };
      if (supportsViewTransition && !prefersReducedMotion) {
        (document as Document & { startViewTransition: (cb: () => void) => void }).startViewTransition(
          applyRemoval,
        );
      } else {
        applyRemoval();
      }
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      notify(message, "error");
    } finally {
      setDeleting(false);
    }
  }


  function openFolderDialog() {
    setActionError(null);
    setFolderOpen(true);
  }

  async function handleCreateFolder(value: string) {
    if (!bucket) return;

    const name = value
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean)
      .join("/");

    if (!name) {
      setActionError(t("文件夹名不能为空。"));
      return;
    }
    if (name.split("/").some((segment) => segment === "..")) {
      setActionError(t("文件夹名不能包含 ..。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.createFolder(bucket, `${prefix}${name}/`);
      if (activeConnectionId) logActivity({ type: "mkdir", connectionId: activeConnectionId, bucket, key: `${prefix}${name}/` });
      setFolderOpen(false);
      notify(t("已创建文件夹 {name}/", { name }), "success");
      patchListing((listing) => {
        const topLevelName = name.split("/")[0] || name;
        const entry: FolderEntry = {
          prefix: `${prefix}${topLevelName}/`,
          name: topLevelName,
        };
        return {
          ...listing,
          folders: [...listing.folders.filter((item) => item.prefix !== entry.prefix), entry].sort(
            (left, right) => left.name.localeCompare(right.name),
          ),
        };
      });
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openMove(file: FileEntry) {
    setActionError(null);
    setMoveBucket(bucket);
    setMoveTarget(file);
  }

  async function handleMove(value: string) {
    if (!bucket || !moveTarget) return;

    const target = value.trim();
    if (!target) {
      setActionError(t("目标 key 不能为空。"));
      return;
    }
    const targetBucketName = moveBucket || bucket;
    if (targetBucketName === bucket && target === moveTarget.key) {
      setActionError(t("目标 key 和原 key 相同。"));
      return;
    }
    if (target.startsWith("/") || target.endsWith("/")) {
      setActionError(t("目标 key 不能以 / 开头或结尾。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.copyObject(bucket, moveTarget.key, target, true, targetBucketName);
      if (activeConnectionId) {
        logActivity({
          type: "move",
          connectionId: activeConnectionId,
          bucket: targetBucketName,
          key: target,
          size: moveTarget.size,
        });
      }
      await holdAction(startedAt, 700);
      notify(t("已移动 {name}", { name: moveTarget.name }), "success");
      setSelected((current) => {
        const next = new Set(current);
        next.delete(moveTarget.key);
        return next;
      });
      setMoveTarget(null);
      if (targetBucketName !== bucket) clearListingCache();
      patchListing((listing) => {
        const files = listing.files.filter((file) => file.key !== moveTarget.key);
        const direct =
          targetBucketName === bucket &&
          target.startsWith(prefix) &&
          !target.slice(prefix.length).includes("/");
        const next = direct
          ? [...files.filter((file) => file.key !== target), fileEntryFor(target, moveTarget.size)]
          : files;
        return { ...listing, files: next.sort((left, right) => left.name.localeCompare(right.name)) };
      });
      patchSearchResults((results) => results.filter((file) => file.key !== moveTarget.key));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openCopy(file: FileEntry) {
    setActionError(null);
    setCopyBucket(bucket);
    setCopyTarget(file);
  }

  async function handleCopy(value: string) {
    if (!bucket || !copyTarget) return;

    const target = value.trim();
    if (!target) {
      setActionError(t("目标 key 不能为空。"));
      return;
    }
    const copyBucketName = copyBucket || bucket;
    if (copyBucketName === bucket && target === copyTarget.key) {
      setActionError(t("目标 key 和原 key 相同。"));
      return;
    }
    if (target.startsWith("/") || target.endsWith("/")) {
      setActionError(t("目标 key 不能以 / 开头或结尾。"));
      return;
    }

    const startedAt = performance.now();
    setActionBusy(true);
    setActionError(null);
    try {
      await api.copyObject(bucket, copyTarget.key, target, false, copyBucketName);
      if (activeConnectionId) {
        logActivity({
          type: "copy",
          connectionId: activeConnectionId,
          bucket: copyBucketName,
          key: target,
          size: copyTarget.size,
        });
      }
      await holdAction(startedAt, 600);
      notify(t("已复制到 {target}", { target }), "success");
      setCopyTarget(null);
      if (copyBucketName !== bucket) clearListingCache();
      patchListing((listing) => {
        if (copyBucketName !== bucket) return listing;
        const direct = target.startsWith(prefix) && !target.slice(prefix.length).includes("/");
        if (!direct) return listing;
        const next = [
          ...listing.files.filter((file) => file.key !== target),
          fileEntryFor(target, copyTarget.size),
        ];
        return { ...listing, files: next.sort((left, right) => left.name.localeCompare(right.name)) };
      });
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openBatchDelete() {
    if (selected.size === 0) return;
    setBatchKeys([...selected]);
    setBatchDeleteOpen(true);
  }

  function deleteSearchSelected() {
    const keys = searchSelectedFiles().map((file) => file.key);
    if (keys.length === 0) return;
    setBatchKeys(keys);
    setBatchDeleteOpen(true);
  }

  async function confirmBatchDelete() {
    if (!bucket || batchKeys.length === 0) return;

    const keys = [...batchKeys];
    const startedAt = performance.now();
    setBatchDeleting(true);
    try {
      const result = await api.deleteObjects(bucket, keys);
      const failed = new Set(
        result.errors.flatMap((error) => (error.key ? [error.key] : [])),
      );
      setSelected(failed);
      if (activeConnectionId) {
        for (const key of result.deleted) {
          logActivity({ type: "delete", connectionId: activeConnectionId, bucket, key });
        }
      }
      await holdDeleteIndicator(startedAt);

      if (result.errors.length > 0) {
        notify(t("已删除 {count} 个，{failed} 个失败。", {
          count: result.deleted.length,
          failed: result.errors.length,
        }), "warning");
      } else {
        notify(t("已删除 {count} 个文件。", { count: result.deleted.length }), "success");
      }

      setBatchDeleteOpen(false);
      const removed = new Set(result.deleted);
      setSearchSelected(new Set());
      patchListing((listing) => ({
        ...listing,
        files: listing.files.filter((file) => !removed.has(file.key)),
      }));
      patchSearchResults((results) => results.filter((file) => !removed.has(file.key)));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      notify(message, "error");
    } finally {
      setBatchDeleting(false);
    }
  }

  async function confirmFolderDelete() {
    if (!bucket || !pendingFolderDelete) return;

    const startedAt = performance.now();
    setFolderDeleting(true);
    try {
      const inside = await api.objects(bucket, pendingFolderDelete.prefix);
      if (inside.folders.length > 0 || inside.files.length > 0) {
        await holdDeleteIndicator(startedAt);
        setFolderDeleteError(t("文件夹不是空的，先删除里面的文件。"));
        return;
      }

      const result = await api.deleteObjects(bucket, [pendingFolderDelete.prefix]);
      await holdDeleteIndicator(startedAt);
      if (result.errors.length > 0) {
        setFolderDeleteError(t("删除文件夹失败，详情见服务端日志。"));
        return;
      }
      notify(t("已删除文件夹 {name}/", { name: pendingFolderDelete.name }), "success");
      const removedPrefix = pendingFolderDelete.prefix;
      setPendingFolderDelete(null);
      patchListing((listing) => ({
        ...listing,
        folders: listing.folders.filter((folder) => folder.prefix !== removedPrefix),
      }));
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setFolderDeleteError(message);
    } finally {
      setFolderDeleting(false);
    }
  }



  function handleBatchTransferDone(
    result: BatchTransferResult,
    targetBucket: string,
    targetPrefix: string,
  ) {
    const removed = new Set(result.copied.map((item) => item.from));
    const moved = batchTransfer?.mode === "move";
    clearListingCache();
    patchListing((listing) => {
      let files = listing.files;
      if (moved) files = files.filter((file) => !removed.has(file.key));
      if (targetBucket === bucket && targetPrefix === prefix) {
        const existing = new Set(files.map((file) => file.key));
        const additions = result.copied
          .filter((item) => item.to.startsWith(prefix))
          .filter((item) => !item.to.slice(prefix.length).includes("/"))
          .filter((item) => !existing.has(item.to))
          .map((item) => fileEntryFor(item.to, 0));
        files = [...files, ...additions];
      }
      return { ...listing, files: [...files].sort((left, right) => left.name.localeCompare(right.name)) };
    });
    if (moved) {
      patchSearchResults((results) => results.filter((file) => !removed.has(file.key)));
    }
    setSelected(new Set());
    const failed = result.failed.length + result.deleteFailed;
    if (failed > 0) {
      notify(
        t(
          moved
            ? "已移动 {done} 个，{failed} 个失败。"
            : "已复制 {done} 个，{failed} 个失败。",
          { done: result.copied.length, failed },
        ),
        "warning",
      );
    } else {
      notify(
        t(moved ? "已移动 {count} 个文件。" : "已复制 {count} 个文件。", {
          count: result.copied.length,
        }),
        "success",
      );
    }
  }

  async function renameInline(
    file: FileEntry,
    nextNameRaw: string,
    existingFiles?: FileEntry[],
  ): Promise<boolean> {
    if (!bucket) return false;
    const nextName = nextNameRaw.trim();
    if (!nextName || nextName === file.name) return true;
    if (nextName.includes("/") || nextName === "." || nextName === "..") {
      notify(t("文件名不能包含 /。"), "error");
      return false;
    }
    const dir = file.key.slice(0, file.key.length - file.name.length);
    const target = `${dir}${nextName}`;
    if (existingFiles?.some((item) => item.key === target && item.key !== file.key)) {
      notify(t("当前目录已存在同名文件。"), "warning");
      return false;
    }
    if (lockKeys([file.key]).length === 0) {
      return false;
    }
    try {
      await api.copyObject(bucket, file.key, target, true, bucket);
      if (activeConnectionId) {
        logActivity({
          type: "move",
          connectionId: activeConnectionId,
          bucket,
          key: target,
          size: file.size,
        });
      }
      notify(t("已重命名为 {name}", { name: nextName }), "success");
      setSelected((current) => {
        if (!current.has(file.key)) return current;
        const next = new Set(current);
        next.delete(file.key);
        next.add(target);
        return next;
      });
      patchListing((listing) => {
        if (listing.prefix !== prefix) return listing;
        const files = listing.files.filter((item) => item.key !== file.key && item.key !== target);
        const renamed: FileEntry = {
          ...file,
          key: target,
          name: nextName,
          lastModified: new Date().toISOString(),
        };
        return {
          ...listing,
          files: [...files, renamed].sort((a, b) => a.name.localeCompare(b.name)),
        };
      });
      patchSearchResults((results) =>
        results.map((item) =>
          item.key === file.key ? { ...item, key: target, name: nextName } : item,
        ),
      );
      return true;
    } catch (cause) {
      notify(messageOf(cause), "error");
      return false;
    } finally {
      unlockKeys([file.key]);
    }
  }

  async function moveFilesToFolder(files: FileEntry[], targetFolderPrefix: string): Promise<void> {
    if (!bucket || files.length === 0) return;
    const folderPrefix = targetFolderPrefix.endsWith("/")
      ? targetFolderPrefix
      : `${targetFolderPrefix}/`;
    const candidates = files.filter((file) => `${folderPrefix}${file.name}` !== file.key);
    if (candidates.length === 0) return;

    const lockedKeys = lockKeys(candidates.map((file) => file.key));
    if (lockedKeys.length === 0) return;
    const lockedSet = new Set(lockedKeys);
    const activeFiles = candidates.filter((file) => lockedSet.has(file.key));

    busyFoldersRef.current.add(folderPrefix);
    const folderLabel = folderPrefix.replace(/\/$/, "").split("/").pop() || folderPrefix;
    if (activeFiles.length > 1) {
      notify(
        t("正在移动 {count} 个文件到 {folder}/…", {
          count: activeFiles.length,
          folder: folderLabel,
        }),
        "info",
      );
    }

    const movedKeys: string[] = [];
    let failed = 0;

    try {
      for (const file of activeFiles) {
        const target = `${folderPrefix}${file.name}`;
        try {
          await api.copyObject(bucket, file.key, target, true, bucket);
          movedKeys.push(file.key);
          if (activeConnectionId) {
            logActivity({
              type: "move",
              connectionId: activeConnectionId,
              bucket,
              key: target,
              size: file.size,
            });
          }
        } catch {
          failed += 1;
        }
      }

      if (movedKeys.length > 0) {
        const movedSet = new Set(movedKeys);
        setSelected((current) => {
          const next = new Set(current);
          for (const k of movedSet) next.delete(k);
          return next;
        });
        patchListing((listing) => ({
          ...listing,
          files: listing.files.filter((item) => !movedSet.has(item.key)),
        }));
        patchSearchResults((results) => results.filter((item) => !movedSet.has(item.key)));
        clearListingCache();
        notify(
          movedKeys.length === 1
            ? t("已移动到 {folder}/", { folder: folderLabel })
            : t("已移动 {count} 个文件到 {folder}/", {
                count: movedKeys.length,
                folder: folderLabel,
              }),
          failed > 0 ? "warning" : "success",
        );
      } else if (failed > 0) {
        notify(t("移动失败，请重试。"), "error");
      }
    } finally {
      busyFoldersRef.current.delete(folderPrefix);
      unlockKeys(lockedKeys);
    }
  }

  return {
    copyMarkdown,
    shareTargets,
    setShareTargets,
    openShare,
    moveBucket,
    setMoveBucket,
    copyBucket,
    setCopyBucket,
    batchTransfer,
    setBatchTransfer,
    pendingDelete,
    lastPendingDelete,
    setPendingDelete,
    deleting,
    confirmDelete,
    folderOpen,
    setFolderOpen,
    openFolderDialog,
    handleCreateFolder,
    moveTarget,
    setMoveTarget,
    openMove,
    handleMove,
    renameInline,
    moveFilesToFolder,
    busyKeys,
    copyTarget,
    setCopyTarget,
    openCopy,
    handleCopy,
    actionBusy,
    actionError,
    setActionError,
    batchDeleteOpen,
    setBatchDeleteOpen,
    batchKeys,
    setBatchKeys,
    batchDeleting,
    openBatchDelete,
    deleteSearchSelected,
    confirmBatchDelete,
    pendingFolderDelete,
    lastPendingFolderDelete,
    setPendingFolderDelete: requestFolderDelete,
    folderDeleting,
    folderDeleteError,
    confirmFolderDelete,
    handleBatchTransferDone,
  };
}

export type UseFileActionsApi = ReturnType<typeof useFileActions>;
