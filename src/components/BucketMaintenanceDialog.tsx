import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Layers,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineError } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { api, type IncompleteUpload, type LifecycleRule } from "@/lib/api";
import { formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ConnectionInfo } from "@/types";

type MaintenanceTab = "multipart" | "lifecycle";

type EditableRule = LifecycleRule & { _uid: string };

let uidCounter = 1;
function nextUid(): string {
  uidCounter += 1;
  return `lc-${uidCounter}`;
}

function parseDays(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Math.floor(Number(trimmed));
  return Number.isFinite(num) && num > 0 ? num : null;
}

function MultipartTab({
  bucket,
  connectionId,
  open,
}: {
  bucket: string;
  connectionId: string;
  open: boolean;
}) {
  const { t } = useI18n();
  const [uploads, setUploads] = useState<IncompleteUpload[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const contentHeightRef = useAnimatedHeight<HTMLDivElement>(240);

  useEffect(() => {
    if (!open || !connectionId || !bucket) return;
    let cancelled = false;
    setLoading(true);
    setConfirming(false);
    setUploads([]);
    setError(null);
    api
      .listMultipartUploads(bucket, connectionId)
      .then((res) => {
        if (!cancelled) setUploads(res.uploads);
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, connectionId, bucket, attempt]);

  async function abortOne(item: IncompleteUpload) {
    if (busyId || clearingAll) return;
    setConfirming(false);
    setBusyId(item.uploadId);
    try {
      await api.abortMultipart(bucket, item.key, item.uploadId, connectionId);
      setUploads((list) => list.filter((u) => u.uploadId !== item.uploadId || u.key !== item.key));
      notify(t("已中止未完成分片 {key}", { key: item.key }), "success");
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function abortAll() {
    if (busyId || loading || clearingAll || uploads.length === 0) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setClearingAll(true);
    let aborted = 0;
    try {
      for (let i = 0; i < uploads.length; i += 200) {
        const batch = uploads.slice(i, i + 200);
        const result = await api.abortMultipartBatch(bucket, batch, connectionId);
        aborted += result.aborted;
        const ids = new Set(batch.map(u => JSON.stringify([u.key, u.uploadId])));
        for (const item of result.failed) ids.delete(JSON.stringify([item.key, item.uploadId]));
        setUploads(list => list.filter(u => !ids.has(JSON.stringify([u.key, u.uploadId]))));
      }
      if (aborted === uploads.length) {
        notify(t("已清理全部 {count} 个未完成分片", { count: aborted }), "success");
      } else {
        notify(
          t("已清理 {ok} 个分片，{fail} 个失败", {
            ok: aborted,
            fail: uploads.length - aborted,
          }), "warning"
        );
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setClearingAll(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {t("上传中断产生的残留分片不会显示在文件列表里，但仍会占用存储额度。")}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {confirming && (
            <Button type="button" variant="outline" size="xs" onClick={() => setConfirming(false)}>
              {t("取消")}
            </Button>
          )}
          {uploads.length > 0 ? (
            <AsyncButton
              type="button"
              variant="destructive"
              size="xs"
              className="tabular-nums"
              busy={clearingAll}
              disabled={loading || !!busyId}
              onClick={() => void abortAll()}
            >
              <Trash2 />
              {t(confirming ? "确认中止这 {count} 项上传" : "清理列表中的 {count} 项", { count: uploads.length })}
            </AsyncButton>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setAttempt((v) => v + 1)}
            disabled={loading || clearingAll || !!busyId}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} />
            {t("重新扫描")}
          </Button>
        </div>
      </div>

      <div ref={contentHeightRef}>
      {error ? (
        <InlineError>{error}</InlineError>
      ) : loading ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full rounded-lg" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : uploads.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-muted/15 px-4 py-8 text-center">
          <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400" />
          <p className="text-sm font-medium text-foreground">
            {t("没有残留的未完成分片")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("也可以在「生命周期规则」中添加 7 天自动清理未完成分片的规则。")}
          </p>
        </div>
      ) : (
        <ScrollArea
          className="max-h-72 rounded-lg border border-border/70"
          viewportClassName="app-scroll divide-y divide-border/60 pr-2"
        >
          {uploads.map((item) => (
            <div
              key={JSON.stringify([item.key, item.uploadId])}
              className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono font-medium text-foreground" >
                  {item.key}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="size-3" />
                    {item.initiated ? formatDate(item.initiated) : "—"}
                  </span>
                  <span className="truncate font-mono opacity-75">
                    ID: {item.uploadId.slice(0, 14)}…
                  </span>
                </p>
              </div>
              <AsyncButton
                type="button"
                variant="outline"
                size="xs"
                busy={busyId === item.uploadId}
                disabled={clearingAll}
                onClick={() => void abortOne(item)}
              >
                {t("中止")}
              </AsyncButton>
            </div>
          ))}
        </ScrollArea>
      )}
      </div>
    </div>
  );
}

function LifecycleRuleCard({
  rule,
  onChange,
  onRemove,
}: {
  rule: EditableRule;
  onChange: (patch: Partial<LifecycleRule>) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Checkbox
            id={`${rule._uid}-enabled`}
            checked={rule.enabled}
            onCheckedChange={(checked) => onChange({ enabled: Boolean(checked) })}
          />
          <Input
            id={`${rule._uid}-id`}
            value={rule.id}
            onChange={(e) => onChange({ id: e.target.value })}
            placeholder={t("规则名称，例如 expire-tmp")}
            className="h-7 max-w-52 font-mono text-xs"
            aria-label={t("规则名称")}
          />
          <Badge variant={rule.enabled ? "secondary" : "outline"} className="text-[10px]">
            {rule.enabled ? t("已启用") : t("已暂停")}
          </Badge>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("删除规则")}
          onClick={onRemove}
        >
          <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
        <div className="space-y-1">
          <label htmlFor={`${rule._uid}-prefix`} className="text-[11px] text-muted-foreground">
            {t("路径前缀（留空=整桶）")}
          </label>
          <Input
            id={`${rule._uid}-prefix`}
            value={rule.prefix}
            onChange={(e) => onChange({ prefix: e.target.value })}
            placeholder="tmp/"
            className="h-8 font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${rule._uid}-delete`} className="text-[11px] text-muted-foreground">
            {t("自动删除（天）")}
          </label>
          <Input
            id={`${rule._uid}-delete`}
            type="number"
            min={1}
            value={rule.deleteAfterDays ?? ""}
            onChange={(e) => onChange({ deleteAfterDays: parseDays(e.target.value) })}
            placeholder="—"
            className="h-8 font-mono text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${rule._uid}-abort`} className="text-[11px] text-muted-foreground">
            {t("清理分片（天）")}
          </label>
          <Input
            id={`${rule._uid}-abort`}
            type="number"
            min={1}
            value={rule.abortMultipartDays ?? ""}
            onChange={(e) => onChange({ abortMultipartDays: parseDays(e.target.value) })}
            placeholder="7"
            className="h-8 font-mono text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${rule._uid}-ia`} className="text-[11px] text-muted-foreground">
            {t("转低频存储（天）")}
          </label>
          <Input
            id={`${rule._uid}-ia`}
            type="number"
            min={1}
            value={rule.transitionIaDays ?? ""}
            onChange={(e) => onChange({ transitionIaDays: parseDays(e.target.value) })}
            placeholder="—"
            className="h-8 font-mono text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </div>
      </div>
    </div>
  );
}

export function BucketMaintenanceDialog({
  open,
  connection,
  bucket,
  onClose,
}: {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<MaintenanceTab>("multipart");
  const [rules, setRules] = useState<EditableRule[]>([]);
  const [lcLoading, setLcLoading] = useState(false);
  const [lcSaving, setLcSaving] = useState(false);
  const [lcError, setLcError] = useState<string | null>(null);
  const [lcAttempt, setLcAttempt] = useState(0);
  const tabHeightRef = useAnimatedHeight<HTMLDivElement>(260);

  const connectionId = connection?.id ?? "";
  const hasCfToken = Boolean(connection?.hasAnalyticsToken);

  useEffect(() => {
    if (!open || !connectionId || !bucket || tab !== "lifecycle") return;
    if (!hasCfToken) {
      setRules([]);
      setLcError(null);
      setLcLoading(false);
      return;
    }
    let cancelled = false;
    setLcLoading(true);
    setLcError(null);
    api
      .getBucketLifecycle(bucket, connectionId)
      .then((res) => {
        if (!cancelled) {
          setRules(res.rules.map((r) => ({ ...r, _uid: nextUid() })));
        }
      })
      .catch((cause) => {
        if (!cancelled) setLcError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLcLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, connectionId, bucket, tab, hasCfToken, lcAttempt]);

  function addPreset(preset: Omit<LifecycleRule, "enabled">) {
    setRules((current) => [
      ...current,
      {
        _uid: nextUid(),
        enabled: true,
        ...preset,
      },
    ]);
  }

  function updateRule(uid: string, patch: Partial<LifecycleRule>) {
    setRules((current) =>
      current.map((item) => (item._uid === uid ? { ...item, ...patch } : item)),
    );
  }

  function removeRule(uid: string) {
    setRules((current) => current.filter((item) => item._uid !== uid));
  }

  async function saveLifecycle() {
    if (!connectionId || !bucket || lcSaving) return;
    setLcSaving(true);
    setLcError(null);
    try {
      const payload: LifecycleRule[] = rules.map(({ _uid: _ignored, ...rest }) => rest);
      await api.putBucketLifecycle(bucket, payload, connectionId);
      notify(t("已保存生命周期规则"), "success");
    } catch (cause) {
      setLcError(messageOf(cause));
    } finally {
      setLcSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      title={t("生命周期与分片 · {bucket}", { bucket })}
      onClose={() => {
        if (!lcSaving) onClose();
      }}
      className="sm:max-w-2xl"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={lcSaving}>
            {t("关闭")}
          </Button>
          {tab === "lifecycle" && hasCfToken ? (
            <AsyncButton
              type="button"
              busy={lcSaving}
              disabled={lcLoading}
              onClick={() => void saveLifecycle()}
            >
              {t("保存生命周期规则")}
            </AsyncButton>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            value={tab}
            onChange={setTab}
            options={[
              { value: "multipart", label: t("未完成分片清理") },
              { value: "lifecycle", label: t("生命周期规则") },
            ]}
            ariaLabel={t("存储桶维护")}
          />
          {connection ? (
            <Badge variant="secondary" className="font-normal">
              {connection.name}
            </Badge>
          ) : null}
        </div>

        <div ref={tabHeightRef}>
        {tab === "multipart" ? (
          <MultipartTab key={JSON.stringify([connectionId, bucket])} bucket={bucket} connectionId={connectionId} open={open} />
        ) : !hasCfToken ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/70 bg-muted/15 px-4 py-8 text-center">
            <Layers className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">
              {t("需要配置 Cloudflare API Token")}
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              {t("生命周期规则通过 Cloudflare R2 管理接口读写，请在连接设置中配置包含 Workers R2 Storage: Edit 权限的 API Token。")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">{t("快捷模板：")}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    addPreset({
                      id: "abort-multipart-7d",
                      prefix: "",
                      abortMultipartDays: 7,
                    })
                  }
                >
                  <Plus /> {t("7 天清理分片")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    addPreset({
                      id: "expire-tmp-30d",
                      prefix: "tmp/",
                      deleteAfterDays: 30,
                    })
                  }
                >
                  <Plus /> {t("tmp/ 30 天过期")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    addPreset({
                      id: "archive-ia-30d",
                      prefix: "",
                      transitionIaDays: 30,
                    })
                  }
                >
                  <Plus /> {t("30 天转低频存储")}
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setLcAttempt((v) => v + 1)}
                disabled={lcLoading}
              >
                <RefreshCw className={lcLoading ? "animate-spin" : undefined} />
                {t("刷新")}
              </Button>
            </div>

            {lcError ? <InlineError>{lcError}</InlineError> : null}

            {lcLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : rules.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-muted/15 px-4 py-8 text-center">
                <p className="text-sm font-medium text-foreground">
                  {t("暂无生命周期规则")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("点击上方快捷模板或新增规则，设置自动清理未完成分片或对象过期策略。")}
                </p>
              </div>
            ) : (
              <ScrollArea
                className="max-h-72"
                viewportClassName="app-scroll space-y-2.5 pr-4"
              >
                {rules.map((rule) => (
                  <LifecycleRuleCard
                    key={rule._uid}
                    rule={rule}
                    onChange={(patch) => updateRule(rule._uid, patch)}
                    onRemove={() => removeRule(rule._uid)}
                  />
                ))}
              </ScrollArea>
            )}
          </div>
        )}
        </div>
      </div>
    </Dialog>
  );
}
