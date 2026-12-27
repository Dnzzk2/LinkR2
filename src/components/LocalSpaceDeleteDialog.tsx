import { useRef } from "react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { DeleteFileList } from "@/components/dialogs/DeleteFileList";
import { Button } from "@/components/ui/button";
import type { LocalSpaceDeleteTarget } from "@/hooks/useLocalSpaceDelete";
import { useI18n } from "@/lib/i18n";
import type { ConnectionInfo } from "@/types";
import { parentOf } from "@/lib/paths";

type LocalSpaceDeleteDialogProps = {
  target: LocalSpaceDeleteTarget | null;
  spaceName: string;
  connections: ConnectionInfo[];
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
};

export function LocalSpaceDeleteDialog({
  target,
  spaceName,
  connections,
  busy,
  onClose,
  onConfirm,
}: LocalSpaceDeleteDialogProps) {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      open={target !== null}
      title={t("将 {count} 项移入废纸篓", { count: target?.plan.items.length ?? 0 })}
      initialFocus={false}
      initialFocusRef={cancelRef}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t("取消")}
          </Button>
          <AsyncButton
            type="button"
            variant="destructive"
            busy={busy}
            onClick={() => void onConfirm()}
          >
            {t("仅移除本地")}
          </AsyncButton>
        </div>
      }
    >
      <p className="text-sm text-muted-foreground">
        {spaceName} · {t("仅将本地项目移入 macOS 废纸篓，云端副本保持不变。")}
      </p>

      {target && target.names.length > 0 ? (
        <div className="mt-3">
          <DeleteFileList
            items={target.names.map((name, index) => ({
              name,
              directory: parentOf(target.plan.items[index]?.path ?? name),
              size: target.isFolder ? undefined : target.sizes?.[index],
              isFolder: target.isFolder,
            }))}
          />
        </div>
      ) : null}

      {target && target.receipts.length > 0 ? (
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t("云端副本不受影响 · {count} 条关联", { count: target.receipts.length })}</summary>
          <p className="my-2">{t("此连接无法确认删除版本，请在存储桶中单独处理。")}</p>
          <ul className="max-h-36 overflow-y-auto break-all font-mono">
            {target.receipts.map((r, i) => (
              <li key={i}>{connections.find(c => c.id === r.connectionId)?.name ?? r.connectionId} / {r.bucket} / {r.key}
                {r.isPublicHost ? " · " + t("公网外链") : ""}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </Dialog>
  );
}
