import { useState, type FormEvent } from "react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketAliasOf } from "@/lib/paths";
import type { ConnectionInfo } from "@/types";

export function BucketAliasDialog({
  open,
  connection,
  bucket,
  onClose,
  onConnectionChange,
}: {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  onClose: () => void;
  onConnectionChange: (connection: ConnectionInfo) => void;
}) {
  const { t } = useI18n();
  const currentAlias = bucketAliasOf(connection, bucket) ?? "";
  const [alias, setAlias] = useState(currentAlias);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetKey = open ? `${connection?.id ?? ""}\0${bucket}\0${currentAlias}` : null;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setAlias(currentAlias);
      setError(null);
    }
  }

  async function saveAlias(nextValue: string) {
    if (busy || !connection || !bucket) return;
    const trimmed = nextValue.trim();
    setBusy(true);
    setError(null);
    try {
      const result = await api.updateConnection(connection.id, {
        bucketAliases: { [bucket]: trimmed },
      });
      onConnectionChange(result.connection);
      notify(trimmed ? t("已设置桶别名") : t("已恢复默认桶名"), "success");
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveAlias(alias);
  }

  return (
    <Dialog
      open={open}
      title={t("设置桶别名")}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {currentAlias ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void saveAlias("")}
                disabled={busy}
              >
                {t("恢复原名")}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("取消")}
            </Button>
            <AsyncButton type="submit" form="bucket-alias-form" busy={busy}>
              {t("保存")}
            </AsyncButton>
          </div>
        </div>
      }
    >
      <form id="bucket-alias-form" onSubmit={handleSubmit}>
        <FieldGroup>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs">
            <span className="text-muted-foreground">{t("真实桶名")}</span>
            <code className="truncate font-mono text-foreground">{bucket}</code>
          </div>
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="bucket-alias-input">{t("本地别名")}</FieldLabel>
            <Input
              id="bucket-alias-input"
              autoFocus
              maxLength={64}
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder={bucket}
              disabled={busy}
            />
            <FieldDescription>
              {t("仅用于本地界面展示，不会修改 R2 真实桶名、外链路径或访问权限。留空保存即可恢复原名。")}
            </FieldDescription>
            <FieldError reserveSpace>{error}</FieldError>
          </Field>
        </FieldGroup>
      </form>
    </Dialog>
  );
}
