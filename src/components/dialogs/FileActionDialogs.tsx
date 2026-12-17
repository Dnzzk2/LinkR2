import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { KeyDialog } from "@/components/KeyDialog";
import { ShareDialog } from "@/components/ShareDialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import type { BucketInfo } from "@/types";

type FileActionDialogsProps = {
  actions: UseFileActionsApi;
  buckets: BucketInfo[];
  bucket: string;
  publicBaseUrl?: string;
};

/** Rename/copy/create-folder prompts and the delete confirmations they feed. */
export function FileActionDialogs({ actions, buckets, bucket, publicBaseUrl }: FileActionDialogsProps) {
  const { t } = useI18n();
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
          onClick={() => void confirmBatchDelete()}
          busy={batchDeleting}
        >
          {t("删除")}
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
          onClick={() => void confirmDelete()}
          busy={deleting}
        >
          {t("删除")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
    <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
      {lastPendingDelete?.key}
    </p>
  </Dialog>
  <ShareDialog
    open={shareTargets !== null}
    files={shareTargets ?? []}
    bucket={bucket}
    publicBaseUrl={publicBaseUrl}
    onClose={() => setShareTargets(null)}
  />
    </>
  );
}
