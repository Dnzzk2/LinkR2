import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { BucketInfo, FileEntry } from "@/types";
import { AsyncButton } from "./AsyncButton";
import { Dialog } from "./Dialog";

export type BatchTransferResult = {
  copied: Array<{ from: string; to: string }>;
  failed: Array<{ key: string; error: string }>;
  deleted: number;
  deleteFailed: number;
};

export function BatchTransferDialog({
  open,
  mode,
  files,
  bucket,
  prefix,
  buckets,
  onClose,
  onDone,
}: {
  open: boolean;
  mode: "move" | "copy";
  files: FileEntry[];
  bucket: string;
  prefix: string;
  buckets: BucketInfo[];
  onClose: () => void;
  onDone: (result: BatchTransferResult, targetBucket: string, targetPrefix: string) => void;
}) {
  const { t } = useI18n();
  const [targetBucket, setTargetBucket] = useState(bucket);
  const [targetPrefix, setTargetPrefix] = useState(prefix);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resetKey = open ? `${bucket}\0${prefix}` : null;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setTargetBucket(bucket);
      setTargetPrefix(prefix);
      setError(null);
    }
  }

  const count = files.length;
  const samePlace =
    targetBucket === bucket && targetPrefix.replace(/\/+$/, "") === prefix.replace(/\/+$/, "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || count === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.copyObjects(
        bucket,
        files.map((file) => file.key),
        targetBucket,
        targetPrefix,
        mode === "move",
      );
      onDone(result, targetBucket, targetPrefix);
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
      title={t(mode === "move" ? "移动 {count} 个文件" : "复制 {count} 个文件", { count })}
      onClose={onClose}
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <AsyncButton
            type="submit"
            form="batch-transfer-form"
            busy={busy}
            disabled={samePlace && mode === "move"}
          >
            {t(mode === "move" ? "移动" : "复制")}
          </AsyncButton>
        </div>
      }
    >
      <form id="batch-transfer-form" onSubmit={submit}>
        <FieldGroup>
          {buckets.length > 1 ? (
            <Field>
              <FieldLabel htmlFor="batch-target-bucket">{t("目标存储桶")}</FieldLabel>
              <Select value={targetBucket} onValueChange={setTargetBucket}>
                <SelectTrigger
                  id="batch-target-bucket"
                  size="sm"
                  className="h-8 w-full py-0 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {buckets.map((item) => (
                    <SelectItem key={item.name} value={item.name}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}

          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="batch-target-prefix">{t("目标目录")}</FieldLabel>
            <Input
              id="batch-target-prefix"
              value={targetPrefix}
              onChange={(event) => setTargetPrefix(event.target.value)}
              placeholder={t("留空表示根目录")}
              spellCheck={false}
              disabled={busy}
            />
            <FieldDescription>
              {t("文件会保留原名，放进这个目录；同名文件会被覆盖。")}
            </FieldDescription>
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>

          <p className="rounded-md bg-muted px-3 py-2 text-[11px] text-muted-foreground">
            {t(
              mode === "move"
                ? "将消耗 {total} 次 Class A：复制 {copies} 次 + 删除源文件 {deletes} 次。"
                : "将消耗 {total} 次 Class A。",
              mode === "move"
                ? { total: count * 2, copies: count, deletes: count }
                : { total: count },
            )}
          </p>
          {samePlace && mode === "move" ? (
            <p className="text-[11px] text-destructive">{t("目标和源目录相同，移动没有意义。")}</p>
          ) : null}
        </FieldGroup>
      </form>
    </Dialog>
  );
}
