import { useRef } from "react";
import { TriangleAlert } from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { DeleteFileList } from "@/components/dialogs/DeleteFileList";
import { KeyDialog } from "@/components/KeyDialog";
import { ShareDialog } from "@/components/ShareDialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { baseOf, parentOf } from "@/lib/paths";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import type { BucketInfo, ConnectionInfo } from "@/types";

type FileActionDialogsProps = {
  actions: UseFileActionsApi;
  buckets: BucketInfo[];
  bucket: string;
  connectionId?: string;
  connections: ConnectionInfo[];
  publicBaseUrl?: string;
};

/** Rename/copy/create-folder prompts and the delete confirmations they feed. */
export function FileActionDialogs({
  actions,
  buckets,
  bucket,
  connectionId = "",
  connections,
  publicBaseUrl,
}: FileActionDialogsProps) {
  const { t } = useI18n();
  const location = (connections.find(c => c.id === connectionId)?.name ?? connectionId) + " / " + bucket;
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
  const folderCancelRef = useRef<HTMLButtonElement>(null);
  const batchCancelRef = useRef<HTMLButtonElement>(null);
  const singleCancelRef = useRef<HTMLButtonElement>(null);
  const batchDeleteItems = batchKeys.map((key) => ({
    name: baseOf(key),
    directory: parentOf(key),
    size: actions.fileSizeFor(key),
  }));
  const singleDeleteKey = lastPendingDelete?.key ?? "";
  const singleDeleteItems = singleDeleteKey
    ? [
        {
          name: baseOf(singleDeleteKey),
          directory: parentOf(singleDeleteKey),
          size: actions.fileSizeFor(singleDeleteKey),
        },
      ]
    : [];
  const folderDeletePath =
    lastPendingFolderDelete?.prefix.replace(/\/+$/, "") ?? "";
  const folderDeleteItems = folderDeletePath
    ? [
        {
          name: lastPendingFolderDelete?.name || baseOf(folderDeletePath),
          directory: parentOf(folderDeletePath),
          isFolder: true,
        },
      ]
    : [];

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
    initialFocusRef={folderCancelRef}
    onClose={() => {
      if (!folderDeleting) setPendingFolderDelete(null);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          ref={folderCancelRef}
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
    <div className="mt-3">
      <DeleteFileList items={folderDeleteItems} />
    </div>
  </Dialog>
  <Dialog
    open={batchDeleteOpen}
    title={t("删除 {count} 个文件", { count: batchKeys.length })}
    initialFocus={false}
    initialFocusRef={batchCancelRef}
    onClose={() => {
      if (!batchDeleting) setBatchDeleteOpen(false);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          ref={batchCancelRef}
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
          onClick={() => void confirmBatchDelete()}
          busy={batchDeleting}
        >
          {t("仅删除云端")}
        </AsyncButton>
      </div>
    }
  >
    <div className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive/[0.06] px-3 py-2.5 text-xs text-destructive">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{t("删除后不可恢复，相关公开链接也会失效。")}</span>
    </div>
    <div className="mt-3">
      <DeleteFileList items={batchDeleteItems} />
    </div>
    <p className="mt-3 break-all text-xs text-muted-foreground">{location} · {t("仅删除云端对象，本地文件保持不变。")}
      <span className="mt-1 block">{t("存储服务可能忽略版本条件，请避免在其他客户端同时写入。")}</span>
    </p>
  </Dialog>
  <Dialog
    open={pendingDelete !== null}
    title={t("删除文件")}
    initialFocus={false}
    initialFocusRef={singleCancelRef}
    onClose={() => {
      if (!deleting) setPendingDelete(null);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          ref={singleCancelRef}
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
          onClick={() => void confirmDelete()}
          busy={deleting}
        >
          {t("仅删除云端")}
        </AsyncButton>
      </div>
    }
  >
    <div className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive/[0.06] px-3 py-2.5 text-xs text-destructive">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{t("删除后不可恢复，相关公开链接也会失效。")}</span>
    </div>
    <div className="mt-3">
      <DeleteFileList items={singleDeleteItems} />
    </div>
    <p className="mt-3 break-all text-xs text-muted-foreground">{location} · {t("仅删除云端对象，本地文件保持不变。")}
      <span className="mt-1 block">{t("存储服务可能忽略版本条件，请避免在其他客户端同时写入。")}</span>
    </p>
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
