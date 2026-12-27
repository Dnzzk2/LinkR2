import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";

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
import { cfApiTokenTemplateUrl, openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { BillingPeriodSetup } from "./BillingPeriod";
import { formatGBMonths, formatStorage, guardedStorage, storageIsKnown } from "@/lib/usage";
import { messageOf } from "@/lib/format";
import { settleSpinner } from "@/lib/timing";
import type { ConnectionInfo, Usage } from "@/types";
import { Dialog } from "./Dialog";

type UsageDialogProps = {
  open: boolean;
  connection: ConnectionInfo | null;
  usage?: Usage;
  onSync: (connection: ConnectionInfo, force: boolean) => Promise<void>;
  warningPercent: number;
  hardPercent: number;
  onClose: () => void;
  onSaved: (connection: ConnectionInfo) => void;
};

function draftFor(connection: ConnectionInfo | null) {
  return {
    accountLabel: connection?.accountLabel ?? "",
    anchorDay: String(connection?.manualAnchorDay ?? ""),
    storageGB: connection ? String(connection.quota.storageGB) : "",
    classAWan: connection ? String(connection.quota.classA / 10_000) : "",
    classBWan: connection ? String(connection.quota.classB / 10_000) : "",
  };
}

function focusField(field: HTMLInputElement | null) {
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ block: "center", inline: "nearest" });
}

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
  note,
  value,
  ratio,
  warningPercent,
  hardPercent,
  unavailable = false,
}: {
  label: string;
  note?: string;
  value: string;
  ratio: number;
  warningPercent: number;
  hardPercent: number;
  unavailable?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          {label}
          {note ? <span className="text-[11px] text-muted-foreground tabular-nums">{note}</span> : null}
        </span>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{value}</span>
      </div>
      <Progress
        aria-label={label}
        aria-hidden={unavailable || undefined}
        aria-valuetext={value}
        value={unavailable ? null : ratio}
        className={cn(
          "h-1.5 bg-foreground/[0.07]",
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
  usage,
  onSync,
  warningPercent,
  hardPercent,
  onClose,
  onSaved,
}: UsageDialogProps) {
  const { t } = useI18n();
  const requestId = useRef(0);
  const dayRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => draftFor(connection));
  const { accountLabel, anchorDay, storageGB, classAWan, classBWan } = draft;
  const [analyticsToken, setAnalyticsToken] = useState("");
  const [clearToken, setClearToken] = useState(false);

  // The dialog stays mounted between accounts. Reset before paint so the
  // previous account's limits and any unsaved token never appear on reopen.
  useLayoutEffect(() => {
    if (open && connection) setDraft(draftFor(connection));
    setAnalyticsToken("");
    setClearToken(false);
    setError(null);
  }, [open, connection]);

  function settings() {
    return {
      accountLabel,
      manualAnchorDay: anchorDay ? Number(anchorDay) : null,
      quota: {
        storageGB: Number(storageGB),
        classA: Number(classAWan) * 10_000,
        classB: Number(classBWan) * 10_000,
      },
      analyticsToken: clearToken ? "" : analyticsToken.trim() || undefined,
    };
  }

  const loadUsage = useCallback(async (force: boolean) => {
    if (!connection) return;
    const request = ++requestId.current;
    const startedAt = performance.now();
    setLoading(true);
    setError(null);
    try {
      await onSync(connection, force);
    } catch (cause) {
      if (force) await settleSpinner(startedAt, 1000);
      if (requestId.current === request) setError(messageOf(cause));
    } finally {
      if (requestId.current === request) setLoading(false);
    }
  }, [connection, onSync]);

  useEffect(() => {
    if (!open) return;
    void loadUsage(false);
    return () => { requestId.current++; };
  }, [open, loadUsage]);

  function quotaError(): string | null {
    if (anchorDay && (!Number.isInteger(Number(anchorDay)) || Number(anchorDay) < 1 || Number(anchorDay) > 31)) {
      return t("账单日应为 1 至 31 的整数。");
    }
    if ([storageGB, classAWan, classBWan].some((value) => !value || !Number.isFinite(Number(value)) || Number(value) < 0)) {
      return t("请填写有效的非负额度。");
    }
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
      const result = await api.updateConnection(connection.id, settings());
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
      : t("本地扫描 + 账本")
    : t("未同步");
  const worst = usage
    ? Math.max(
        percent(guardedStorage(usage), storageLimit * 1_000_000_000),
        usage.classA === null ? 0 : percent(usage.classA, classALimit),
        usage.classB === null ? 0 : percent(usage.classB, classBLimit),
      )
    : 0;
  const status = worst >= hardPercent ? "达到上限" : worst >= warningPercent ? "注意" : null;
  const showTokenHint = usage && connection?.hasAnalyticsToken && (
    usage.periodIssue === "accessDenied" || (!usage.periodStart && !usage.periodIssue)
  );

  return (
    <Dialog
      open={open}
      title={t("用量与额度")}
      headerActions={
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          <span className="mr-auto truncate text-xs text-muted-foreground max-[440px]:sr-only">
            {source}
          </span>
          {status ? (
            <span className={cn(
              "truncate text-xs font-medium",
              worst >= hardPercent ? "text-destructive" : "text-amber-600 dark:text-amber-400",
            )}>
              {t(status)}
            </span>
          ) : null}
          <AsyncButton
            type="button"
            variant="outline"
            size="sm"
            className="rounded-lg px-2.5 text-xs max-[440px]:size-8 max-[440px]:gap-0 max-[440px]:px-0"
            aria-label={t("同步用量")}
            icon={<RefreshCw className="size-3.5" aria-hidden />}
            onClick={() => void loadUsage(true)}
            busy={loading}
            disabled={saving}
          >
            <span className="max-[440px]:sr-only">{t("同步")}</span>
          </AsyncButton>
        </div>
      }
      onClose={() => {
        if (saving) return;
        onClose();
      }}
      className="gap-3 pt-4 pb-5 sm:max-w-lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          {connection?.hasAnalyticsToken ? (
            <AsyncButton
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={clearToken}
              className="-ml-2 px-2 text-xs text-muted-foreground hover:text-destructive"
              onClick={() => {
                setClearToken((current) => !current);
                setAnalyticsToken("");
              }}
              disabled={saving || loading}
            >
              {t(clearToken ? "撤销清除" : "清除 Token")}
            </AsyncButton>
          ) : null}
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t("取消")}
            </Button>
            <AsyncButton
              type="button"
              onClick={() => void handleSave()}
              busy={saving}
              disabled={loading}
            >
              {t("保存")}
            </AsyncButton>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <FieldError>{error}</FieldError>

        {usage ? (
          <div className="space-y-3">
            <BillingPeriodSetup
              usage={usage}
              setup={{
                disabled: saving || loading,
                onToken: () => focusField(tokenRef.current),
                onDay: () => focusField(dayRef.current),
              }}
            />
            <Metric
              label={t("当前存储")}
              note={usage.estimatedGBMonths != null
                ? t("累计约 {amount}", { amount: formatGBMonths(usage.estimatedGBMonths) })
                : undefined}
              unavailable={!storageIsKnown(usage)}
              value={`${storageIsKnown(usage) ? formatStorage(usage.storageBytes) : "—"} / ${storageLimit} GB`}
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
          </div>
        ) : error ? null : (
          <div className="space-y-3" aria-hidden>
            <div className="flex h-6 items-center gap-2">
              <span className="h-3 w-32 animate-pulse rounded bg-muted" />
              <span className="h-5 w-20 animate-pulse rounded-md bg-muted" />
              <span className="h-3 w-24 animate-pulse rounded bg-muted" />
            </div>
            {[0, 1, 2].map((index) => (
              <div key={index} className="space-y-1.5">
                {/* h-5 matches the real metric row (text-sm = 20px) exactly. */}
                <div className="flex h-5 items-center justify-between gap-3">
                  <span className="inline-block h-3.5 w-16 animate-pulse rounded bg-muted" />
                  <span className="inline-block h-3 w-24 animate-pulse rounded bg-muted" />
                </div>
                <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        )}

        <Separator />

        <FieldGroup className="gap-4 [&_[data-slot=field]]:gap-1.5 [&_[data-slot=field-label]]:text-[13px]">
          <div className="grid gap-3 @sm/field-group:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="account-label">{t("账号名称（本地）")}</FieldLabel>
              <Input
                id="account-label"
                value={accountLabel}
                onChange={(event) => setDraft({ ...draft, accountLabel: event.target.value })}
                placeholder={t("邮箱或易记名称")}
                disabled={saving || loading}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="quota-anchor">{t("备用账单日（UTC）")}</FieldLabel>
              <Input
                ref={dayRef}
                id="quota-anchor"
                type="number"
                min="1"
                max="31"
                step="1"
                aria-describedby="quota-anchor-hint"
                placeholder={t("自动获取，或填 1–31")}
                value={anchorDay}
                onChange={(event) => setDraft({ ...draft, anchorDay: event.target.value })}
                disabled={saving || loading}
              />
            </Field>
          </div>
          <FieldDescription id="quota-anchor-hint" className="-mt-2 text-xs">
            {t("仅在无法同步时使用备用账单日，短月取月末。")}
          </FieldDescription>

          <div className="grid gap-3 @sm/field-group:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="quota-storage">{t("存储上限（GB）")}</FieldLabel>
              <Input
                id="quota-storage"
                type="number"
                min="0"
                max="10"
                step="0.5"
                value={storageGB}
                onChange={(event) => setDraft({ ...draft, storageGB: event.target.value })}
                disabled={saving || loading}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="quota-class-a">{t("Class A（万次）")}</FieldLabel>
              <Input
                id="quota-class-a"
                type="number"
                min="0"
                max="100"
                value={classAWan}
                onChange={(event) => setDraft({ ...draft, classAWan: event.target.value })}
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
                onChange={(event) => setDraft({ ...draft, classBWan: event.target.value })}
                disabled={saving || loading}
              />
            </Field>
          </div>
          <FieldDescription className="-mt-2 text-xs">
            {t("账号内共享应用限额。在偏好设置中调整拦截规则。")}
          </FieldDescription>

          <Field>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <FieldLabel htmlFor="analytics-token">{t("Cloudflare API Token")}</FieldLabel>
              <button
                type="button"
                onClick={() => void openExternalUrl(cfApiTokenTemplateUrl(connection?.accountId ?? connection?.accountKey))}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <span>{t("前往 Cloudflare 创建")}</span>
                <ExternalLink className="size-3" />
              </button>
            </div>
            <Input
              ref={tokenRef}
              id="analytics-token"
              type="password"
              aria-describedby={showTokenHint || clearToken ? "billing-token-hint" : undefined}
              value={analyticsToken}
              onChange={(event) => {
                setAnalyticsToken(event.target.value);
                setClearToken(false);
              }}
              placeholder={
                connection?.hasAnalyticsToken && !clearToken
                  ? t("已保存，留空保持")
                  : t("用量需 Account Analytics Read，账期需 Billing Read")
              }
              autoComplete="off"
              disabled={saving || loading}
            />
            {showTokenHint || clearToken ? (
              <FieldDescription id="billing-token-hint" className="text-xs">
                {t(clearToken ? "保存后清除 Token" : "请为现有 Token 添加 Account → Billing → Read，或创建新 Token。")}
              </FieldDescription>
            ) : null}
          </Field>
        </FieldGroup>
      </div>
    </Dialog>
  );
}
