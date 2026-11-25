import { AsyncButton } from "@/components/AsyncButton";
import { BucketDialog } from "@/components/BucketDialog";
import { ConnectionDialog } from "@/components/ConnectionDialog";
import { Dialog } from "@/components/Dialog";
import { UsageDialog } from "@/components/UsageDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import type { UseConnectionsApi } from "@/hooks/useConnections";
import type { UseUsageApi } from "@/hooks/useUsage";
import type { Dispatch, SetStateAction } from "react";
import type { ConnectionInfo, QuotaPolicy } from "@/types";

type ConnectionDialogsProps = {
  connections: UseConnectionsApi;
  usage: UseUsageApi;
  bucket: string;
  activeConnectionId: string;
  preferences: QuotaPolicy;
  usageSettings: ConnectionInfo | null;
  setUsageSettings: Dispatch<SetStateAction<ConnectionInfo | null>>;
};

/** Connection edit/create/delete, bucket lifecycle and the usage editor. */
export function ConnectionDialogs({
  connections,
  usage,
  bucket,
  activeConnectionId,
  preferences,
  usageSettings,
  setUsageSettings,
}: ConnectionDialogsProps) {
  const { t } = useI18n();
  const {
    pendingConnectionDelete,
    setPendingConnectionDelete,
    lastPendingConnectionDelete,
    connectionDeleting,
    confirmConnectionDelete,
    connectionOpen,
    setConnectionOpen,
    editingConnection,
    setEditingConnection,
    handleConnectionSaved,
    bucketCreateFor,
    setBucketCreateFor,
    handleBucketCreated,
    pendingBucketDelete,
    setPendingBucketDelete,
    bucketDeleteInput,
    setBucketDeleteInput,
    bucketDeleting,
    confirmBucketDelete,
  } = connections;
  const { handleUsageSaved } = usage;

  return (
    <>
  <Dialog
    open={pendingConnectionDelete !== null}
    title={t("删除连接")}
    initialFocus={false}
    onClose={() => {
      if (!connectionDeleting) setPendingConnectionDelete(null);
    }}
    footer={
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPendingConnectionDelete(null)}
          disabled={connectionDeleting}
        >
          {t("取消")}
        </Button>
        <AsyncButton
          type="button"
          variant="destructive"
          onClick={() => void confirmConnectionDelete()}
          busy={connectionDeleting}
          spinnerDelay={0}
        >
          {t("删除")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">{t("删除后不可恢复。")}</p>
    <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
      {lastPendingConnectionDelete?.name}
      {lastPendingConnectionDelete ? ` · ${lastPendingConnectionDelete.endpoint}` : ""}
    </p>
  </Dialog>
  <UsageDialog
    open={usageSettings !== null}
    connection={usageSettings}
    bucket={
      usageSettings?.bucket ||
      (usageSettings?.id === activeConnectionId ? bucket : "")
    }
    warningPercent={preferences.warningPercent}
    hardPercent={preferences.hardPercent}
    onClose={() => setUsageSettings(null)}
    onSaved={handleUsageSaved}
  />
  <ConnectionDialog
    open={connectionOpen}
    connection={editingConnection}
    onClose={() => {
      setConnectionOpen(false);
      setEditingConnection(null);
    }}
    onSaved={(connection) => void handleConnectionSaved(connection)}
  />
  <BucketDialog
    open={bucketCreateFor !== null}
    connection={bucketCreateFor}
    onClose={() => setBucketCreateFor(null)}
    onCreated={(name) => {
      if (bucketCreateFor) void handleBucketCreated(bucketCreateFor, name);
    }}
  />
  <Dialog
    open={pendingBucketDelete !== null}
    title={t("删除存储桶")}
    onClose={() => {
      if (bucketDeleting) return;
      setPendingBucketDelete(null);
      setBucketDeleteInput("");
    }}
    footer={
      <div className="flex w-full justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setPendingBucketDelete(null);
            setBucketDeleteInput("");
          }}
          disabled={bucketDeleting}
        >
          {t("取消")}
        </Button>
        <AsyncButton
          type="button"
          variant="destructive"
          busy={bucketDeleting}
          spinnerDelay={0}
          disabled={bucketDeleteInput.trim() !== (pendingBucketDelete?.name ?? "")}
          onClick={() => void confirmBucketDelete()}
        >
          {t("删除")}
        </AsyncButton>
      </div>
    }
  >
    <p className="text-sm text-muted-foreground">
      {t("存储桶必须是空的才能删除，此操作不可恢复。")}
    </p>
    <p className="mt-3 break-all rounded-md bg-muted p-2 text-xs">
      {pendingBucketDelete?.name}
    </p>
    <div className="mt-3 space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {t("输入桶名以确认：{name}", { name: pendingBucketDelete?.name ?? "" })}
      </p>
      <Input
        value={bucketDeleteInput}
        onChange={(event) => setBucketDeleteInput(event.target.value)}
        placeholder={pendingBucketDelete?.name}
        spellCheck={false}
        autoComplete="off"
      />
    </div>
  </Dialog>
    </>
  );
}
