import { useEffect, useState } from "react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { KeyDialog } from "@/components/KeyDialog";
import { ShareDialog } from "@/components/ShareDialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { confirmedLocalDeletes, DEFAULT_TRASH_LOCAL } from "@/lib/localDelete";
import { notify } from "@/lib/notify";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import type { BucketInfo, ConnectionInfo, LocalReceiptMatch } from "@/types";

type FileActionDialogsProps = {
  actions: UseFileActionsApi;
  buckets: BucketInfo[];
  bucket: string;
  connectionId?: string;
  connections: ConnectionInfo[];
  publicBaseUrl?: string;
  onLocalMutated?: () => void;
};

/** Rename/copy/create-folder prompts and the delete confirmations they feed. */
export function FileActionDialogs({
  actions,
  buckets,
  bucket,
  connectionId = "",
  connections,
  publicBaseUrl,
  onLocalMutated,
}: FileActionDialogsProps) {
  const { t } = useI18n();
  const [singleLocalMatches, setSingleLocalMatches] = useState<LocalReceiptMatch[]>([]);
  const [alsoTrashSingleLocal, setAlsoTrashSingleLocal] = useState<boolean>(DEFAULT_TRASH_LOCAL);
  const [batchLocalMatches, setBatchLocalMatches] = useState<LocalReceiptMatch[]>([]);
  const [alsoTrashBatchLocal, setAlsoTrashBatchLocal] = useState<boolean>(DEFAULT_TRASH_LOCAL);
  const {
    folderOpen,
    setFolderOpen,
    handleCreateFolder,
    actionBusy,
    actionError,
    setActionError,
    moveTarget,
    setMoveTarget,
    moveBucket,
    setMoveBucket,
    handleMove,
    copyTarget,
    setCopyTarget,
    copyBucket,
    setCopyBucket,
    handleCopy,
    pendingFolderDelete,
    setPendingFolderDelete,
    lastPendingFolderDelete,
    folderDeleting,
    folderDeleteError,
    confirmFolderDelete,
    batchDeleteOpen,
    setBatchDeleteOpen,
    batchKeys,
    batchDeleting,
    confirmBatchDelete,
    pendingDelete,
    setPendingDelete,
    lastPendingDelete,
    deleting,
    confirmDelete,
    shareTargets,
    setShareTargets,
  } = actions;

  useEffect(() => {
    setAlsoTrashSingleLocal(DEFAULT_TRASH_LOCAL);
    setSingleLocalMatches([]);
    if (!pendingDelete || !connectionId || !bucket) {
      return;
    }
    let active = true;
    void api
      .localReceiptsByRemote(connectionId, bucket, [pendingDelete.key])
      .then((res) => {
        if (active) setSingleLocalMatches(res.matches ?? []);
      })
      .catch(() => {
        if (active) setSingleLocalMatches([]);
      });
    return () => {
      active = false;
    };
  }, [pendingDelete, connectionId, bucket]);

  useEffect(() => {
    setAlsoTrashBatchLocal(DEFAULT_TRASH_LOCAL);
    setBatchLocalMatches([]);
    if (!batchDeleteOpen || !connectionId || !bucket || batchKeys.length === 0) {
      return;
    }
    let active = true;
    void api
      .localReceiptsByRemote(connectionId, bucket, batchKeys)
      .then((res) => {
        if (active) setBatchLocalMatches(res.matches ?? []);
      })
      .catch(() => {
        if (active) setBatchLocalMatches([]);
      });
    return () => {
      active = false;
    };
  }, [batchDeleteOpen, connectionId, bucket, batchKeys]);

  async function trashMatchedLocals(matches: LocalReceiptMatch[], deletedKeys: string[]) {
    const grouped = confirmedLocalDeletes(matches, deletedKeys);
    let count = 0;
    let skipped = 0;
    for (const [spaceId, versions] of grouped) {
      const paths = [...versions.keys()];
      try {
        const res = await api.deleteLocalEntries(spaceId, paths, undefined, Object.fromEntries(versions));
        count += res.trashed.length;
        skipped += res.localErrors.length;
      } catch {
        skipped += paths.length;
      }
    }
    if (skipped > 0) notify(`有 ${skipped} 项本地文件已变更或清理失败，请刷新后检查`, "warning");
    if (count > 0) {
      onLocalMutated?.();
      notify(`已同步将 ${count} 项本地原图移入废纸篓`, "success");
    }
  }

  return (
    <>
  <KeyDialog
    open={folderOpen}
    title={t("新建文件夹")}
    label={t("名称")}
    initialValue=""
    submitLabel={t("创建")}
    busy={actionBusy}
    error={actionError}
    onSubmit={(value) => void handleCreateFolder(value)}
    onClose={() => {
      if (actionBusy) return;
      setFolderOpen(false);
      setActionError(null);
    }}
  />
  <KeyDialog
    open={moveTarget !== null}
    title={t("重命名或移动")}
    label={t("路径")}
    initialValue={moveTarget?.key ?? ""}
    submitLabel={t("移动")}
    busy={actionBusy}
    buckets={buckets}
    bucket={moveBucket}
    onBucketChange={setMoveBucket}
    error={actionError}
    onSubmit={(value) => void handleMove(value)}
    onClose={() => {
      if (actionBusy) return;
      setMoveTarget(null);
      setActionError(null);
    }}
  />
  <KeyDialog
    open={copyTarget !== null}
    title={t("复制到")}
    label={t("路径")}
    initialValue={copyTarget ? `${copyTarget.key}.copy` : ""}
    submitLabel={t("复制")}
    busy={actionBusy}
    buckets={buckets}
    bucket={copyBucket}
    onBucketChange={setCopyBucket}
    error={actionError}
    onSubmit={(value) => void handleCopy(value)}
    onClose={() => {
      if (actionBusy) return;
      setCopyTarget(null);
      setActionError(null);
    }}
  />
  <Dialog
    open={pendingFolderDelete !== null}
    title={t("删除文件夹")}
    initialFocus={false}
    onClose={() => {
      if (!folderDeleting) setPendingFolderDelete(null);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPendingFolderDelete(null)}
          disabled={folderDeleting}
        >
          {t("取消")}
        </Button>
        <AsyncButton
          type="button"
          variant="destructive"
          onClick={() => void confirmFolderDelete()}
          busy={folderDeleting}
        >
          {t("删除")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">{t("仅空文件夹可以删除。")}</p>
    {folderDeleteError ? (
      <p className="mt-2 text-sm text-destructive">{folderDeleteError}</p>
    ) : null}
    <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
      {lastPendingFolderDelete?.prefix}
    </p>
  </Dialog>
  <Dialog
    open={batchDeleteOpen}
    title={t("删除 {count} 个文件", { count: batchKeys.length })}
    initialFocus={false}
    onClose={() => {
      if (!batchDeleting) setBatchDeleteOpen(false);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setBatchDeleteOpen(false)}
          disabled={batchDeleting}
        >
          {t("取消")}
        </Button>
        <AsyncButton
          type="button"
          variant="destructive"
          onClick={() => {
            const toTrash = alsoTrashBatchLocal ? [...batchLocalMatches] : [];
            void confirmBatchDelete().then((deleted) => trashMatchedLocals(toTrash, deleted));
          }}
          busy={batchDeleting}
        >
          {alsoTrashBatchLocal && batchLocalMatches.length ? t("删除云端并移除本地原图") : t("仅删除云端")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
    <ScrollArea
      axis="both"
      className="mt-3 max-h-40 rounded-md bg-muted"
      viewportClassName="p-2 pr-5"
    >
      <pre className="m-0 text-xs whitespace-pre-wrap break-all">
        {batchKeys.slice(0, 8).join("\n")}
        {batchKeys.length > 8
          ? `\n${t("…还有 {count} 个", { count: batchKeys.length - 8 })}`
          : ""}
      </pre>
    </ScrollArea>
    {batchLocalMatches.length > 0 ? (
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/80 bg-card p-2.5 text-xs">
        <input
          type="checkbox"
          checked={alsoTrashBatchLocal}
          onChange={(e) => setAlsoTrashBatchLocal(e.target.checked)}
          className="mt-0.5 size-3.5 accent-destructive"
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block font-medium text-foreground">
            同时将对应的 {batchLocalMatches.length} 项本地原图移入废纸篓
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {batchLocalMatches
              .slice(0, 2)
              .map((m) => `${m.spaceName} / ${m.name}`)
              .join("；")}
            {batchLocalMatches.length > 2 ? ` 等 ${batchLocalMatches.length} 项` : ""}
          </span>
        </span>
      </label>
    ) : null}
  </Dialog>
  <Dialog
    open={pendingDelete !== null}
    title={t("删除文件")}
    initialFocus={false}
    onClose={() => {
      if (!deleting) setPendingDelete(null);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPendingDelete(null)}
          disabled={deleting}
        >
          {t("取消")}
        </Button>
        <AsyncButton
          type="button"
          variant="destructive"
          onClick={() => {
            const toTrash = alsoTrashSingleLocal ? [...singleLocalMatches] : [];
            void confirmDelete().then((deleted) => trashMatchedLocals(toTrash, deleted));
          }}
          busy={deleting}
        >
          {alsoTrashSingleLocal && singleLocalMatches.length ? t("删除云端并移除本地原图") : t("仅删除云端")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
    <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
      {lastPendingDelete?.key}
    </p>
    {singleLocalMatches.length > 0 ? (
      <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border/80 bg-card p-2.5 text-xs">
        <input
          type="checkbox"
          checked={alsoTrashSingleLocal}
          onChange={(e) => setAlsoTrashSingleLocal(e.target.checked)}
          className="mt-0.5 size-3.5 accent-destructive"
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block font-medium text-foreground">
            同时将对应的本地原图移入废纸篓
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {singleLocalMatches
              .slice(0, 2)
              .map((m) => `${m.spaceName} / ${m.relativePath}`)
              .join("；")}
          </span>
        </span>
      </label>
    ) : null}
  </Dialog>
  <ShareDialog
    open={shareTargets !== null}
    files={shareTargets ?? []}
    bucket={bucket}
    connectionId={connectionId}
    connections={connections}
    publicBaseUrl={publicBaseUrl}
    onClose={() => setShareTargets(null)}
  />
    </>
  );
}
