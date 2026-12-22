import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { logActivity } from "@/lib/activity";
import { prefersReducedMotion, supportsViewTransition } from "@/lib/motion";
import { baseOf, buildPublicUrl, parentOf } from "@/lib/paths";
import {
  applyBatchTransferToListing,
  batchTransferActivityEntries,
  batchTransferItemsFromSingle,
  batchTransferNeedsRefresh,
  batchTransferOutcome,
  batchTransferResultFromItems,
  pruneBatchTransferSearchResults,
  pruneBatchTransferSelection,
} from "@/lib/batchTransfer";
import {
  normalizeFolderPrefix,
  runFolderMoveFlow,
  runSingleTargetFlow,
  type FolderMoveInspection,
  type FolderMovePolicy,
} from "@/lib/folderMove";
import { holdAction, holdDeleteIndicator, settleSpinner } from "@/lib/timing";
import { useLastValue } from "@/hooks/useLastValue";
import type {
  ActivityType,
  BatchTransferOrigin,
  BatchTransferResult,
  FileEntry,
  FolderEntry,
  Listing,
} from "@/types";

type FileActionsInput = {
  activeConnectionId: string;
  bucket: string;
  prefix: string;
  t: Translate;
  selected: Set<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setSearchSelected: Dispatch<SetStateAction<Set<string>>>;
  patchListing: (mutate: (listing: Listing) => Listing) => void;
  patchResults: (mutate: (results: FileEntry[]) => FileEntry[]) => void;
  fileEntryFor: (key: string, size: number) => FileEntry;
  fileSizeFor: (key: string) => number | undefined;
  clearListingCache: () => void;
  refresh: () => void;
  searchSelectedFiles: () => FileEntry[];
};

export type FolderMoveConflictState = {
  inspection: FolderMoveInspection;
  origin: BatchTransferOrigin;
  targetBucket: string;
  targetPrefix: string;
};

export type TransferNoticeState = {
  result: BatchTransferResult;
  origin: BatchTransferOrigin;
  sourceBucket: string;
  targetBucket: string;
  targetPrefix: string;
  skippedCount: number;
};

function logTransferActivities(
  result: BatchTransferResult,
  origin: BatchTransferOrigin,
  targetBucket: string,
  activityType?: ActivityType,
) {
  for (const entry of batchTransferActivityEntries(result, origin, targetBucket, activityType)) {
    logActivity(entry);
  }
}

async function copySingleFile(
  sourceBucket: string,
  sourceKey: string,
  targetBucket: string,
  targetKey: string,
  move: boolean,
  connectionId: string,
  ifNoneMatch: boolean,
): Promise<BatchTransferResult> {
  const response = await api.copyObject(
    sourceBucket,
    sourceKey,
    targetKey,
    move,
    targetBucket,
    { connectionId, ifNoneMatch },
  );
  return batchTransferResultFromItems(
    batchTransferItemsFromSingle(response, sourceKey),
    move,
    targetBucket,
  );
}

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
  clearListingCache,
  refresh,
  searchSelectedFiles,
  fileSizeFor,
}: FileActionsInput) {
  const locationRef = useRef({ connectionId: activeConnectionId, bucket, prefix });
  locationRef.current = { connectionId: activeConnectionId, bucket, prefix };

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
  const folderMoveRunningRef = useRef(false);
  const folderMoveConflictResolver = useRef<
    ((policy: FolderMovePolicy | null) => void) | null
  >(null);
  const [pendingFolderMove, setPendingFolderMove] =
    useState<FolderMoveConflictState | null>(null);
  const lastPendingFolderMove = useLastValue(pendingFolderMove);
  const [transferNotice, setTransferNotice] = useState<TransferNoticeState | null>(null);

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

  function resolveFolderMove(policy: FolderMovePolicy | null) {
    const resolve = folderMoveConflictResolver.current;
    folderMoveConflictResolver.current = null;
    setPendingFolderMove(null);
    resolve?.(policy);
  }

  function askFolderMoveConflict(
    inspection: FolderMoveInspection,
    origin: BatchTransferOrigin,
    targetBucket: string,
    targetPrefix: string,
  ): Promise<FolderMovePolicy | null> {
    return new Promise((resolve) => {
      folderMoveConflictResolver.current = resolve;
      setPendingFolderMove({ inspection, origin, targetBucket, targetPrefix });
    });
  }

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

  async function confirmDelete(): Promise<string[]> {
    if (!pendingDelete || !bucket || deleting) return [];

    const deletedKey = pendingDelete.key;
    const deletedSize = pendingDelete.size;
    const startedAt = performance.now();
    setDeleting(true);
    try {
      const result = await api.deleteObject(bucket, deletedKey, activeConnectionId);
      if (!result.deleted) throw new Error("未确认云端删除，已保留本地文件。");
      await holdDeleteIndicator(startedAt);
      if (activeConnectionId) {
        logActivity({
          type: "delete",
          connectionId: activeConnectionId,
          bucket,
          key: deletedKey,
          size: deletedSize,
        });
      }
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
      if (
        supportsViewTransition &&
        !prefersReducedMotion &&
        !document.documentElement.classList.contains("auth-transition")
      ) {
        (document as Document & { startViewTransition: (cb: () => void) => void }).startViewTransition(
          applyRemoval,
        );
      } else {
        applyRemoval();
      }
      return [deletedKey];
    } catch (cause) {
      const message = messageOf(cause);
      if (activeConnectionId) {
        logActivity({
          type: "delete",
          status: "failed",
          connectionId: activeConnectionId,
          bucket,
          key: deletedKey,
          size: deletedSize,
          error: message,
        });
      }
      await settleSpinner(startedAt);
      notify(message, "error");
      return [];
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
    const origin: BatchTransferOrigin = {
      connectionId: activeConnectionId,
      bucket,
      prefix,
      files: [moveTarget],
    };
    const targetPrefix = parentOf(target);
    const objectExists = async (key: string) =>
      (await api.objectExists(targetBucketName, key, origin.connectionId)).exists;
    try {
      const run = await runSingleTargetFlow(
        moveTarget.key,
        target,
        targetBucketName,
        true,
        {
          objectExists,
          decide: (inspection) =>
            askFolderMoveConflict(inspection, origin, targetBucketName, targetPrefix),
          transfer: ({ from, to, ifNoneMatch }) =>
            copySingleFile(
              bucket,
              from,
              targetBucketName,
              to,
              true,
              origin.connectionId,
              ifNoneMatch,
            ),
        },
      );
      if (run === null) return;
      if (run.skippedCount > 0) {
        notify(t("已跳过 {count} 个同名文件。", { count: run.skippedCount }), "warning");
        setMoveTarget(null);
        return;
      }
      const batch = run.result;
      const items = batch.items;
      const status = items[0]?.status;
      const finalTarget = run.plan.items[0]?.to ?? target;
      const finalTargetPrefix = parentOf(finalTarget);
      if (status === "source_delete_failed") {
        handleBatchTransferDone(batch, targetBucketName, finalTargetPrefix, origin, {
          notify: false,
        });
        setTransferNotice({
          result: batch,
          origin,
          sourceBucket: bucket,
          targetBucket: targetBucketName,
          targetPrefix: finalTargetPrefix,
          skippedCount: run.skippedCount,
        });
        setMoveTarget(null);
        return;
      }
      if (status !== "moved") {
        handleBatchTransferDone(batch, targetBucketName, finalTargetPrefix, origin, {
          notify: false,
        });
        await settleSpinner(startedAt);
        setActionError(items[0]?.error ?? t("移动未完成，请核对文件状态。"));
        return;
      }
      handleBatchTransferDone(batch, targetBucketName, finalTargetPrefix, origin, {
        notify: false,
      });
      await holdAction(startedAt, 700);
      notify(t("已移动到 {target}", { target: finalTarget }), "success");
      setMoveTarget(null);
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
    const origin: BatchTransferOrigin = {
      connectionId: activeConnectionId,
      bucket,
      prefix,
      files: [copyTarget],
    };
    const targetPrefix = parentOf(target);
    const objectExists = async (key: string) =>
      (await api.objectExists(copyBucketName, key, origin.connectionId)).exists;
    try {
      const run = await runSingleTargetFlow(
        copyTarget.key,
        target,
        copyBucketName,
        false,
        {
          objectExists,
          decide: (inspection) =>
            askFolderMoveConflict(inspection, origin, copyBucketName, targetPrefix),
          transfer: ({ from, to, ifNoneMatch }) =>
            copySingleFile(
              bucket,
              from,
              copyBucketName,
              to,
              false,
              origin.connectionId,
              ifNoneMatch,
            ),
        },
      );
      if (run === null) return;
      if (run.skippedCount > 0) {
        notify(t("已跳过 {count} 个同名文件。", { count: run.skippedCount }), "warning");
        setCopyTarget(null);
        return;
      }
      const batch = run.result;
      const items = batch.items;
      const finalTarget = run.plan.items[0]?.to ?? target;
      const finalTargetPrefix = parentOf(finalTarget);
      if (items[0]?.status !== "copied") {
        handleBatchTransferDone(batch, copyBucketName, finalTargetPrefix, origin, {
          notify: false,
        });
        await settleSpinner(startedAt);
        setActionError(items[0]?.error ?? t("复制未完成，请核对文件状态。"));
        return;
      }
      handleBatchTransferDone(batch, copyBucketName, finalTargetPrefix, origin, {
        notify: false,
      });
      await holdAction(startedAt, 600);
      notify(t("已复制到 {target}", { target: finalTarget }), "success");
      setCopyTarget(null);
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      setActionError(message);
    } finally {
      setActionBusy(false);
    }
  }

  function openDeleteKeys(keys: string[]) {
    if (!keys.length) return;
    setBatchKeys(keys);
    setBatchDeleteOpen(true);
  }

  function openBatchDelete() {
    openDeleteKeys([...selected]);
  }

  function deleteSearchSelected() {
    openDeleteKeys(searchSelectedFiles().map((file) => file.key));
  }

  async function confirmBatchDelete(): Promise<string[]> {
    if (!bucket || batchKeys.length === 0 || batchDeleting) return [];

    const keys = [...batchKeys];
    const selectedSizes = new Map(searchSelectedFiles().map((file) => [file.key, file.size]));
    const sizeFor = (key: string) => selectedSizes.get(key) ?? fileSizeFor(key);
    const startedAt = performance.now();
    setBatchDeleting(true);
    try {
      const result = await api.deleteObjects(bucket, keys, activeConnectionId);
      const failed = new Set(
        result.errors.flatMap((error) => (error.key ? [error.key] : [])),
      );
      setSelected((current) => new Set([...current].filter((key) => failed.has(key))));
      if (activeConnectionId) {
        for (const key of result.deleted) {
          logActivity({
            type: "delete",
            connectionId: activeConnectionId,
            bucket,
            key,
            size: sizeFor(key),
          });
        }
        for (const failure of result.errors) {
          if (!failure.key) continue;
          logActivity({
            type: "delete",
            status: "failed",
            connectionId: activeConnectionId,
            bucket,
            key: failure.key,
            error: failure.message ?? failure.code ?? t("未知错误"),
          });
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
      setSearchSelected((current) => new Set([...current].filter((key) => failed.has(key))));
      patchListing((listing) => ({
        ...listing,
        files: listing.files.filter((file) => !removed.has(file.key)),
      }));
      patchSearchResults((results) => results.filter((file) => !removed.has(file.key)));
      return result.deleted;
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt);
      notify(message, "error");
      return [];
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
        if (activeConnectionId) {
          logActivity({
            type: "delete",
            status: "failed",
            connectionId: activeConnectionId,
            bucket,
            key: pendingFolderDelete.prefix,
            error:
              result.errors[0]?.message ??
              result.errors[0]?.code ??
              t("删除文件夹失败，详情见服务端日志。"),
          });
        }
        setFolderDeleteError(t("删除文件夹失败，详情见服务端日志。"));
        return;
      }
      if (activeConnectionId) {
        logActivity({
          type: "delete",
          connectionId: activeConnectionId,
          bucket,
          key: pendingFolderDelete.prefix,
        });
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
      if (activeConnectionId) {
        logActivity({
          type: "delete",
          status: "failed",
          connectionId: activeConnectionId,
          bucket,
          key: pendingFolderDelete.prefix,
          error: message,
        });
      }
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
    origin: BatchTransferOrigin,
    options?: { notify?: boolean; activityType?: ActivityType },
  ) {
    // Single place that records transfer activity for every caller (drag,
    // menu single-file operations and the multi-select dialog), so a result
    // cannot be logged twice by different code paths.
    logTransferActivities(result, origin, targetBucket, options?.activityType);
    const moved = result.move;
    const current = locationRef.current;
    const sameLocation =
      current.connectionId === origin.connectionId &&
      current.bucket === origin.bucket &&
      current.prefix === origin.prefix;
    const needsRefresh = batchTransferNeedsRefresh(
      result,
      origin,
      targetBucket,
      targetPrefix,
      current,
    );

    clearListingCache();
    if (sameLocation) {
      patchListing((listing) => {
        const update = applyBatchTransferToListing(
          listing,
          result,
          origin,
          targetBucket,
          targetPrefix,
          current,
        );
        return update?.listing ?? listing;
      });
      patchSearchResults((results) => pruneBatchTransferSearchResults(results, result));
      if (result.move) {
        setSelected((currentSelected) =>
          pruneBatchTransferSelection(currentSelected, result),
        );
        setSearchSelected((currentSelected) =>
          pruneBatchTransferSelection(currentSelected, result),
        );
      }
    }
    if (needsRefresh) refresh();

    if (options?.notify === false) return;

    const outcome = batchTransferOutcome(result);
    if (outcome.incomplete.length > 0) {
      // The dialog normally stays open for partial results. This fallback keeps
      // callers honest if a future close path still asks for a summary.
      notify(
        t(
          moved
            ? "已移动 {done} 个文件，另有 {failed} 个未完成"
            : "已复制 {done} 个文件，另有 {failed} 个未完成",
          { done: outcome.successCount, failed: outcome.incomplete.length },
        ),
        "warning",
      );
      return;
    }
    notify(
      t(moved ? "已移动 {count} 个文件。" : "已复制 {count} 个文件。", {
        count: outcome.successCount,
      }),
      "success",
    );
  }

  async function renameInline(
    file: FileEntry,
    nextNameRaw: string,
    _existingFiles?: FileEntry[],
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
    if (lockKeys([file.key]).length === 0) {
      return false;
    }
    const origin: BatchTransferOrigin = {
      connectionId: activeConnectionId,
      bucket,
      prefix,
      files: [file],
    };
    const targetPrefix = parentOf(target);
    const wasSelected = selected.has(file.key);
    const objectExists = async (key: string) =>
      (await api.objectExists(bucket, key, origin.connectionId)).exists;
    try {
      const run = await runSingleTargetFlow(file.key, target, bucket, true, {
        objectExists,
        decide: (inspection) =>
          askFolderMoveConflict(inspection, origin, bucket, targetPrefix),
        transfer: ({ from, to, ifNoneMatch }) =>
          copySingleFile(
            bucket,
            from,
            bucket,
            to,
            true,
            origin.connectionId,
            ifNoneMatch,
          ),
      });
      if (run === null) return false;
      if (run.skippedCount > 0) {
        notify(t("已跳过 {count} 个同名文件。", { count: run.skippedCount }), "warning");
        return false;
      }
      const batch = run.result;
      const items = batch.items;
      const status = items[0]?.status;
      const finalTarget = run.plan.items[0]?.to ?? target;
      const finalName = baseOf(finalTarget);
      const finalTargetPrefix = parentOf(finalTarget);
      if (status === "source_delete_failed") {
        handleBatchTransferDone(batch, bucket, finalTargetPrefix, origin, {
          notify: false,
          activityType: "rename",
        });
        setTransferNotice({
          result: batch,
          origin,
          sourceBucket: bucket,
          targetBucket: bucket,
          targetPrefix: finalTargetPrefix,
          skippedCount: run.skippedCount,
        });
        return false;
      }
      if (status !== "moved") {
        handleBatchTransferDone(batch, bucket, finalTargetPrefix, origin, {
          notify: false,
          activityType: "rename",
        });
        notify(items[0]?.error ?? t("重命名未完成，请核对文件状态。"), "error");
        return false;
      }
      const current = locationRef.current;
      const sameLocation =
        current.connectionId === origin.connectionId &&
        current.bucket === origin.bucket &&
        current.prefix === origin.prefix;
      if (sameLocation) {
        if (wasSelected) {
          setSelected((currentSelection) => {
            if (!currentSelection.has(file.key)) return currentSelection;
            const next = new Set(currentSelection);
            next.delete(file.key);
            next.add(finalTarget);
            return next;
          });
        }
        patchSearchResults((results) =>
          results.map((item) =>
            item.key === file.key
              ? { ...item, key: finalTarget, name: finalName }
              : item,
          ),
        );
      }
      handleBatchTransferDone(batch, bucket, finalTargetPrefix, origin, {
        notify: false,
        activityType: "rename",
      });
      notify(t("已重命名为 {name}", { name: finalName }), "success");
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
    if (folderMoveRunningRef.current) {
      notify(t("有文件正在移入该文件夹，请稍后再试。"), "warning");
      return;
    }
    const folderPrefix = normalizeFolderPrefix(targetFolderPrefix);
    const candidates = files.filter((file) => `${folderPrefix}${file.name}` !== file.key);
    if (candidates.length === 0) return;

    const lockedKeys = lockKeys(candidates.map((file) => file.key));
    if (lockedKeys.length === 0) return;
    const lockedSet = new Set(lockedKeys);
    const activeFiles = candidates.filter((file) => lockedSet.has(file.key));
    const origin: BatchTransferOrigin = {
      connectionId: activeConnectionId,
      bucket,
      prefix,
      files: activeFiles,
    };
    folderMoveRunningRef.current = true;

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

    try {
      const run = await runFolderMoveFlow(activeFiles, folderPrefix, bucket, {
        objectExists: async (key) => {
          const result = await api.objectExists(bucket, key, origin.connectionId);
          return result.exists;
        },
        decide: (inspection) =>
          askFolderMoveConflict(inspection, origin, bucket, folderPrefix),
        transfer: ({ items }) =>
          api.copyObjectItems(
            bucket,
            items.map((item) => ({
              sourceKey: item.from,
              destinationKey: item.to,
              ifNoneMatch: item.ifNoneMatch,
            })),
            bucket,
            true,
            origin.connectionId,
          ),
      });
      if (!run) return;

      handleBatchTransferDone(run.result, bucket, folderPrefix, origin, {
        notify: false,
      });
      const outcome = batchTransferOutcome(run.result);
      if (outcome.incomplete.length > 0 || run.skippedCount > 0) {
        setTransferNotice({
          result: run.result,
          origin,
          sourceBucket: bucket,
          targetBucket: bucket,
          targetPrefix: folderPrefix,
          skippedCount: run.skippedCount,
        });
      } else {
        notify(
          outcome.successCount === 1
            ? t("已移动到 {folder}/", { folder: folderLabel })
            : t("已移动 {count} 个文件到 {folder}/", {
                count: outcome.successCount,
                folder: folderLabel,
              }),
          "success",
        );
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      folderMoveConflictResolver.current = null;
      setPendingFolderMove(null);
      folderMoveRunningRef.current = false;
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
    openDeleteKeys,
    deleteSearchSelected,
    confirmBatchDelete,
    pendingFolderDelete,
    lastPendingFolderDelete,
    setPendingFolderDelete: requestFolderDelete,
    folderDeleting,
    folderDeleteError,
    confirmFolderDelete,
    handleBatchTransferDone,
    pendingFolderMove,
    lastPendingFolderMove,
    resolveFolderMove,
    askFolderMoveConflict,
    transferNotice,
    setTransferNotice,
  };
}

export type UseFileActionsApi = ReturnType<typeof useFileActions>;
