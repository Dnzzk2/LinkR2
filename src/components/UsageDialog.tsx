import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AsyncButton } from "./AsyncButton";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { CF_API_TOKEN_TEMPLATE_URL, openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { formatBytes, messageOf } from "@/lib/format";
import { settleSpinner } from "@/lib/timing";
import type { ConnectionInfo, Usage } from "@/types";
import { Dialog } from "./Dialog";

type UsageDialogProps = {
  open: boolean;
  connection: ConnectionInfo | null;
  bucket: string;
  warningPercent: number;
  hardPercent: number;
  onClose: () => void;
  onSaved: (connection: ConnectionInfo) => void;
};


function percent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

const ZH_NUMBER_FORMAT = new Intl.NumberFormat("zh-CN");

function number(value: number | null): string {
  if (value === null) return "—";
  return ZH_NUMBER_FORMAT.format(value);
}

function Metric({
  label,
  value,
  ratio,
  warningPercent,
  hardPercent,
  unavailable = false,
}: {
  label: string;
  value: string;
  ratio: number;
  warningPercent: number;
  hardPercent: number;
  unavailable?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{value}</span>
      </div>
      <Progress
        value={unavailable || ratio <= 0 ? 0 : Math.max(ratio, 2)}
        className={cn(
          "h-2",
          !unavailable && ratio >= hardPercent && "[&>[data-slot=progress-indicator]]:bg-destructive",
          !unavailable && ratio >= warningPercent && ratio < hardPercent &&
            "[&>[data-slot=progress-indicator]]:bg-amber-500",
        )}
      />
    </div>
  );
}

export function UsageDialog({
  open,
  connection,
  bucket,
  warningPercent,
  hardPercent,
  onClose,
  onSaved,
}: UsageDialogProps) {
  const { t } = useI18n();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountLabel, setAccountLabel] = useState("");
  const [storageGB, setStorageGB] = useState("10");
  const [classAWan, setClassAWan] = useState("100");
  const [classBWan, setClassBWan] = useState("1000");
  const [analyticsToken, setAnalyticsToken] = useState("");
  const [clearToken, setClearToken] = useState(false);

  useEffect(() => {
    if (!open || !connection) return;
    let cancelled = false;
    setAccountLabel(connection.accountLabel ?? "");
    setStorageGB(String(connection.quota.storageGB));
    setClassAWan(String(connection.quota.classA / 10_000));
    setClassBWan(String(connection.quota.classB / 10_000));
    setAnalyticsToken("");
    setClearToken(false);
    setUsage(null);
    setError(null);
    setLoading(true);
    api
      .usage(connection.id, bucket, false)
      .then((result) => {
        if (!cancelled) setUsage(result.usage);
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
  }, [open, connection, bucket]);

  async function loadUsage(force: boolean, saveFirst: boolean) {
    if (!connection) return;
    const startedAt = performance.now();
    setLoading(true);
    setError(null);
    try {
      if (saveFirst) {
        const result = await api.updateConnection(connection.id, {
          accountLabel,
          quota: {
            storageGB: Math.max(0, Number(storageGB) || 0),
            classA: Math.max(0, Number(classAWan) || 0) * 10_000,
            classB: Math.max(0, Number(classBWan) || 0) * 10_000,
          },
          analyticsToken: clearToken ? "" : analyticsToken.trim() || undefined,
        });
        onSaved(result.connection);
        setAnalyticsToken("");
        setClearToken(false);
      }
      const result = await api.usage(connection.id, bucket, force);
      setUsage(result.usage);
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  function quotaError(): string | null {
    if (Number(storageGB) > 10) {
      return t("存储额度不能超过 10 GB。");
    }
    if (Number(classAWan) > 100) {
      return t("Class A 不能超过 100 万次。");
    }
    if (Number(classBWan) > 1000) {
      return t("Class B 不能超过 1000 万次。");
    }
    return null;
  }

  async function handleSave() {
    if (!connection) return;
    const validation = quotaError();
    if (validation) {
      setError(validation);
      return;
    }
    const startedAt = performance.now();
    setSaving(true);
    setError(null);
    try {
      const result = await api.updateConnection(connection.id, {
        accountLabel,
        quota: {
          storageGB: Math.max(0, Number(storageGB) || 0),
          classA: Math.max(0, Number(classAWan) || 0) * 10_000,
          classB: Math.max(0, Number(classBWan) || 0) * 10_000,
        },
        analyticsToken: clearToken ? "" : analyticsToken.trim() || undefined,
      });
      onSaved(result.connection);
      setAnalyticsToken("");
      setClearToken(false);
      onClose();
    } catch (cause) {
      const message = messageOf(cause);
      await settleSpinner(startedAt, 1000);
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  const storageLimit = Math.max(0, Number(storageGB) || 0);
  const classALimit = Math.max(0, Number(classAWan) || 0) * 10_000;
  const classBLimit = Math.max(0, Number(classBWan) || 0) * 10_000;
  const source = usage
    ? usage.source === "cloudflare"
      ? t("Cloudflare Analytics")
      : t("本地扫描 + 账本 · 本应用")
    : t("未同步");
  const worst = usage
    ? Math.max(
        percent(usage.storageBytes, storageLimit * 1_000_000_000),
        usage.classA === null ? 0 : percent(usage.classA, classALimit),
        usage.classB === null ? 0 : percent(usage.classB, classBLimit),
      )
    : 0;
  const status =
    worst >= hardPercent
      ? "达到上限"
      : worst >= warningPercent
        ? "注意"
        : "正常";

  return (
    <Dialog
      open={open}
      title={t("用量与额度")}
      onClose={() => {
        if (saving) return;
        onClose();
      }}
      className="sm:max-w-lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          {connection?.hasAnalyticsToken ? (
            <AsyncButton
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setClearToken(true);
                setAnalyticsToken("");
              }}
              disabled={saving || loading}
            >
              {t(clearToken ? "保存后清除 Token" : "清除 Token")}
            </AsyncButton>
          ) : null}
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t("关闭")}
            </Button>
            <AsyncButton
              type="button"
              onClick={() => void handleSave()}
              busy={saving || loading}
            >
              {t("保存")}
            </AsyncButton>
          </div>
        </div>
      }
    >
      {/* The metrics skeleton keeps the loading and loaded heights equal, so
          the centred dialog no longer grows (and jumps upward) when data lands. */}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="font-normal">
              {source}
            </Badge>
            {usage ? (
              <span
                className={cn(
                  "text-xs",
                  worst >= hardPercent
                    ? "text-destructive"
                    : worst >= warningPercent
                      ? "text-amber-600"
                      : "text-emerald-600",
                )}
              >
                {status}
              </span>
            ) : null}
          </div>
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadUsage(true, true)}
            busy={loading || saving}
          >
            {t("同步用量")}
          </AsyncButton>
        </div>

        <FieldError reserveSpace>{error}</FieldError>

        {usage ? (
          <div className="space-y-3">
            <Metric
              label={t("存储")}
              value={`${formatBytes(usage.storageBytes)} / ${storageLimit} GB`}
              ratio={percent(usage.storageBytes, storageLimit * 1_000_000_000)}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
            />
            <Metric
              label="Class A"
              value={`${number(usage.classA)} / ${number(classALimit)}`}
              ratio={usage.classA === null ? 0 : percent(usage.classA, classALimit)}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
              unavailable={usage.classA === null}
            />
            <Metric
              label="Class B"
              value={`${number(usage.classB)} / ${number(classBLimit)}`}
              ratio={usage.classB === null ? 0 : percent(usage.classB, classBLimit)}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
              unavailable={usage.classB === null}
            />
            {usage.source === "local" ? (
              <FieldDescription>
                {t("本地账本只统计本应用发起的操作；配置 Analytics Token 可获得账号级准确数据。")}
              </FieldDescription>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3" aria-hidden>
            {[0, 1, 2].map((index) => (
              <div key={index} className="space-y-1.5">
                {/* h-5 matches the real metric row (text-sm = 20px) exactly. */}
                <div className="flex h-5 items-center justify-between gap-3">
                  <span className="inline-block h-3.5 w-16 animate-pulse rounded bg-muted" />
                  <span className="inline-block h-3 w-24 animate-pulse rounded bg-muted" />
                </div>
                <div className="h-2 w-full animate-pulse rounded-full bg-muted" />
              </div>
            ))}
            {!connection?.hasAnalyticsToken ? (
              <div className="space-y-1.5 pt-0.5">
                <span className="block h-3.5 w-full animate-pulse rounded bg-muted" />
                <span className="block h-3.5 w-2/3 animate-pulse rounded bg-muted" />
              </div>
            ) : null}
          </div>
        )}

        <Separator />

        <FieldGroup>
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            {t("额度按账号共享；阻止规则在偏好设置中调整。")}
          </p>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="account-label">{t("账号名称（本地）")}</FieldLabel>
              <Input
                id="account-label"
                value={accountLabel}
                onChange={(event) => setAccountLabel(event.target.value)}
                placeholder={t("邮箱或易记名称")}
                disabled={saving || loading}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="quota-storage">{t("存储额度（GB）")}</FieldLabel>
              <Input
                id="quota-storage"
                type="number"
                min="0"
                max="10"
                step="0.5"
                value={storageGB}
                onChange={(event) => setStorageGB(event.target.value)}
                disabled={saving || loading}
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="quota-class-a">{t("Class A（万次）")}</FieldLabel>
              <Input
                id="quota-class-a"
                type="number"
                min="0"
                max="100"
                value={classAWan}
                onChange={(event) => setClassAWan(event.target.value)}
                disabled={saving || loading}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="quota-class-b">{t("Class B（万次）")}</FieldLabel>
              <Input
                id="quota-class-b"
                type="number"
                min="0"
                max="1000"
                value={classBWan}
                onChange={(event) => setClassBWan(event.target.value)}
                disabled={saving || loading}
              />
            </Field>
          </div>
          <FieldDescription>
            {t("不超过 Cloudflare 免费额度：10 GB / 100 万 Class A / 1000 万 Class B。")}
          </FieldDescription>
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="analytics-token">{t("Cloudflare API Token")}</FieldLabel>
              <button
                type="button"
                onClick={() => void openExternalUrl(CF_API_TOKEN_TEMPLATE_URL)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span>{t("前往 Cloudflare 创建")}</span>
                <ExternalLink className="size-3" />
              </button>
            </div>
            <Input
              id="analytics-token"
              type="password"
              value={analyticsToken}
              onChange={(event) => {
                setAnalyticsToken(event.target.value);
                setClearToken(false);
              }}
              placeholder={
                connection?.hasAnalyticsToken && !clearToken
                  ? t("已保存，留空保持")
                  : t(
                      "可选：Account Analytics:Read + Workers R2 Storage:Edit（查自定义域名加 Zone:Read；冲突预检另加 Zone DNS:Read + Workers Routes:Read）",
                    )
              }
              autoComplete="off"
              disabled={saving || loading}
            />
          </Field>
        </FieldGroup>

      </div>
    </Dialog>
  );
}
