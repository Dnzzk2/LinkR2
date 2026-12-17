import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";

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
import {
  batchTransferOutcome,
  findBatchTransferCollisions,
  normalizeTransferPrefix,
  type BatchTransferOutcome,
} from "@/lib/batchTransfer";
import { sanitizeErrorDetail } from "@/lib/errorFeedback";
import {
  runFileTransferFlow,
  type FolderMoveInspection,
  type FolderMovePolicy,
} from "@/lib/folderMove";
import { baseOf, parentOf } from "@/lib/paths";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type {
  BatchTransferItem,
  BatchTransferOrigin,
  BatchTransferResult,
  BucketInfo,
  FileEntry,
} from "@/types";
import { AsyncButton } from "./AsyncButton";
import { Dialog } from "./Dialog";
import { MiddleTruncate } from "./MiddleTruncate";

export function IncompleteTransferItem({
  item,
  bucket,
  targetBucket,
  t,
}: {
  item: BatchTransferItem;
  bucket: string;
  targetBucket: string;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const sourceDir = parentOf(item.from);
  const targetDir = parentOf(item.to);
  const sourcePath = sourceDir ? `${bucket}/${sourceDir}` : bucket;
  const targetPath = targetDir ? `${targetBucket}/${targetDir}` : targetBucket;
  const status =
    item.status === "copy_failed"
      ? t("未复制")
      : item.status === "review_required"
        ? t("待核对")
        : item.status === "not_started"
          ? t("未执行")
          : t("已复制，未能确认原文件是否已删除");
  const detail = sanitizeErrorDetail(item.error);

  return (
    <div className="py-2.5 first:pt-2 last:pb-2">
      <p className="min-w-0 text-xs leading-[18px] font-medium text-foreground">
        <MiddleTruncate text={baseOf(item.from)} />
      </p>
      <div className="mt-1 grid gap-0.5 text-[11px] leading-4 text-muted-foreground sm:grid-cols-2">
        <p className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0">{t("源目录")}</span>
          <span className="min-w-0 truncate" title={sourcePath}>
            {sourcePath}
          </span>
        </p>
        <p className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0">{t("目标目录")}</span>
          <span className="min-w-0 truncate" title={targetPath}>
            {targetPath}
          </span>
        </p>
      </div>
      <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-4 text-muted-foreground">
        <CircleAlert
          className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{status}</span>
      </p>
      {detail ? (
        <p className="mt-0.5 pl-5 text-[11px] leading-4 text-muted-foreground/80 [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
    </div>
  );
}

export function BatchTransferDialog({
  open,
  mode,
  files,
  bucket,
  prefix,
  connectionId,
  buckets,
  askConflict,
  onClose,
  onDone,
}: {
  open: boolean;
  mode: "move" | "copy";
  files: FileEntry[];
  bucket: string;
  prefix: string;
  connectionId: string;
  buckets: BucketInfo[];
  askConflict: (
    inspection: FolderMoveInspection,
    origin: BatchTransferOrigin,
    targetBucket: string,
    targetPrefix: string,
  ) => Promise<FolderMovePolicy | null>;
  onClose: () => void;
  onDone: (
    result: BatchTransferResult,
    targetBucket: string,
    targetPrefix: string,
    origin: BatchTransferOrigin,
    options?: { notify?: boolean },
  ) => void;
}) {
  const { t } = useI18n();
  const [targetBucket, setTargetBucket] = useState(bucket);
  const [targetPrefix, setTargetPrefix] = useState(prefix);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BatchTransferResult | null>(null);
  const [skippedCount, setSkippedCount] = useState(0);
  const [showIncomplete, setShowIncomplete] = useState(false);
  const resetKey = open ? `${bucket}\0${prefix}` : null;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setTargetBucket(bucket);
      setTargetPrefix(prefix);
      setError(null);
      setResult(null);
      setSkippedCount(0);
      setShowIncomplete(false);
    }
  }

  const count = files.length;
  const samePlace =
    targetBucket === bucket && targetPrefix.replace(/\/+$/, "") === prefix.replace(/\/+$/, "");
  const collisions = findBatchTransferCollisions(
    files.map((file) => file.key),
    targetPrefix,
  );
  const collisionMessage =
    collisions.length > 0
      ? t("多个源文件会写到同一目标，已阻止本次操作：{details}", {
          details: collisions
            .map((collision) => `${collision.sources.join("、")} → ${collision.target}`)
            .join("；"),
        })
      : null;
  const outcome = result ? batchTransferOutcome(result) : null;
  const incompleteCount = outcome?.incomplete.length ?? 0;

  function failureDescription(current: BatchTransferOutcome) {
    const parts: string[] = [];
    if (current.copyFailedCount > 0) {
      parts.push(t("{count} 个未复制。", { count: current.copyFailedCount }));
    }
    if (current.deleteUnconfirmedCount > 0) {
      parts.push(
        t("{count} 个已复制，但未能确认原文件是否已删除。", {
          count: current.deleteUnconfirmedCount,
        }),
      );
    }
    if (current.reviewRequiredCount > 0) {
      parts.push(
        t("{count} 个请求中断，状态待核对。", {
          count: current.reviewRequiredCount,
        }),
      );
    }
    if (current.notStartedCount > 0) {
      parts.push(t("{count} 个未执行。", { count: current.notStartedCount }));
    }
    return parts.join(" ");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || count === 0) return;
    setBusy(true);
    setError(null);
    try {
      const normalizedTargetPrefix = normalizeTransferPrefix(targetPrefix);
      const origin: BatchTransferOrigin = {
        connectionId,
        bucket,
        prefix,
        files,
      };
      const run = await runFileTransferFlow(
        files,
        normalizedTargetPrefix,
        targetBucket,
        mode === "move",
        {
          objectExists: async (key) =>
            (await api.objectExists(targetBucket, key, connectionId)).exists,
          decide: (inspection) =>
            askConflict(inspection, origin, targetBucket, normalizedTargetPrefix),
          transfer: ({ items }) =>
            api.copyObjectItems(
              bucket,
              items.map((item) => ({
                sourceKey: item.from,
                destinationKey: item.to,
                ifNoneMatch: item.ifNoneMatch,
              })),
              targetBucket,
              mode === "move",
              connectionId,
            ),
        },
      );
      if (run === null) return;
      const nextResult = run.result;
      const nextOutcome = batchTransferOutcome(nextResult);
      const needsAttention =
        nextOutcome.incomplete.length > 0 || run.skippedCount > 0;
      onDone(
        nextResult,
        targetBucket,
        normalizedTargetPrefix,
        origin,
        { notify: !needsAttention },
      );
      if (needsAttention) {
        setResult(nextResult);
        setSkippedCount(run.skippedCount);
        setShowIncomplete(false);
      } else {
        onClose();
      }
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={
        result
          ? t(mode === "move" ? "移动结果" : "复制结果")
          : t(mode === "move" ? "移动 {count} 个文件" : "复制 {count} 个文件", { count })
      }
      onClose={onClose}
      footer={
        result ? (
          <div className="flex w-full justify-end">
            <Button type="button" onClick={onClose} disabled={busy}>
              {t("完成")}
            </Button>
          </div>
        ) : (
          <div className="flex w-full justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t("取消")}
            </Button>
            <AsyncButton
              type="submit"
              form="batch-transfer-form"
              busy={busy}
              disabled={Boolean(collisionMessage) || (samePlace && mode === "move")}
            >
              {t(mode === "move" ? "移动" : "复制")}
            </AsyncButton>
          </div>
        )
      }
    >
      {result && outcome ? (
        <div className="space-y-3">
          <div className="flex items-start gap-2.5 rounded-xl border border-border/60 bg-muted/30 p-3">
            <CircleAlert
              className="mt-px size-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-[18px] font-semibold text-foreground">
                {t(
                  mode === "move"
                    ? "已移动 {done} 个文件，另有 {failed} 个未完成"
                    : "已复制 {done} 个文件，另有 {failed} 个未完成",
                  { done: outcome.successCount, failed: incompleteCount },
                )}
              </p>
              <p className="mt-[3px] text-xs leading-[18px] text-muted-foreground">
                {failureDescription(outcome)}
              </p>
              {skippedCount > 0 ? (
                <p className="mt-[3px] text-xs leading-[18px] text-muted-foreground">
                  {t("已跳过 {count} 个同名文件。", { count: skippedCount })}
                </p>
              ) : null}
              {incompleteCount > 0 ? (
                <button
                  type="button"
                  aria-expanded={showIncomplete}
                  onClick={() => setShowIncomplete((current) => !current)}
                  className="mt-2.5 cursor-pointer rounded-sm text-xs font-medium text-foreground/80 underline-offset-4 transition-colors duration-[var(--duration-xs)] ease-[var(--ease-out)] hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  {showIncomplete
                    ? t("收起")
                    : t("查看这 {count} 个文件", { count: incompleteCount })}
                </button>
              ) : null}
            </div>
          </div>
          {showIncomplete && outcome.incomplete.length > 0 ? (
            <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-background/60 px-3">
              {outcome.incomplete.map((item) => (
                <IncompleteTransferItem
                  key={`${item.from}:${item.to}`}
                  item={item}
                  bucket={bucket}
                  targetBucket={targetBucket}
                  t={t}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : (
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
                {t("文件会保留原名，放进这个目录；提交时会先检查同名文件，默认保留两份。")}
              </FieldDescription>
              <FieldError reserveSpace>
                {error ??
                  collisionMessage ??
                  (samePlace && mode === "move" ? t("目标和源目录相同，移动没有意义。") : null)}
              </FieldError>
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
          </FieldGroup>
        </form>
      )}
    </Dialog>
  );
}
