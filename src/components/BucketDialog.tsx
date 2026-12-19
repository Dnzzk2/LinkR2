import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ConnectionInfo } from "@/types";
import { AsyncButton } from "./AsyncButton";
import { Dialog } from "./Dialog";

const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export function BucketDialog({
  open,
  connection,
  onClose,
  onCreated,
}: {
  open: boolean;
  connection: ConnectionInfo | null;
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setName("");
      setError(null);
    }
  }

  const pinned = connection?.bucket?.trim();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !connection || pinned) return;
    const value = name.trim().toLowerCase();
    if (!BUCKET_PATTERN.test(value)) {
      setError(t("桶名需为 3-63 位小写字母、数字或连字符，且不能以连字符开头或结尾。"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createBucket(value, connection.id);
      onCreated(value);
      onClose();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={t("新建存储桶")}
      onClose={onClose}
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <AsyncButton
            type="submit"
            form="bucket-create-form"
            busy={busy}
            disabled={Boolean(pinned)}
          >
            {t("创建")}
          </AsyncButton>
        </div>
      }
    >
      <form id="bucket-create-form" onSubmit={submit}>
        <FieldGroup className="gap-3">
          <Field data-invalid={Boolean(error)} className="gap-2">
            <FieldLabel htmlFor="bucket-name">{t("桶名")}</FieldLabel>
            <Input
              id="bucket-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="my-bucket"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              aria-invalid={Boolean(error)}
            />
            <p className="text-[11px] leading-4 text-muted-foreground">
              {t("小写字母、数字和连字符，3-63 位。创建后不能改名。")}
            </p>
            <FieldError>{error}</FieldError>
          </Field>
          <div className="space-y-1 text-[11px] leading-4 text-muted-foreground">
            <p>{t("创建和删除存储桶需要 Admin Read & Write 权限的 Token。")}</p>
            {pinned ? (
              <p className="rounded-md bg-muted px-3 py-2">
                {t("这个连接限定了桶 {bucket}，创建新桶需要先在连接设置里清除 Bucket。", {
                  bucket: pinned,
                })}
              </p>
            ) : connection ? (
              <p>
                {t("将创建在连接 {name} 所属的 Cloudflare 账号下。", {
                  name: connection.name,
                })}
              </p>
            ) : null}
          </div>
        </FieldGroup>
      </form>
    </Dialog>
  );
}
