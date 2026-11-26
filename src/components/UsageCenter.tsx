import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, CircleHelp, Copy, Info, RefreshCw, Settings2, SlidersHorizontal } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatBytes, maskAccount } from "@/lib/format";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

import { useI18n } from "@/lib/i18n";
import { Dialog } from "./Dialog";
import { combineAccountUsage, storageIsKnown } from "@/lib/usage";
import { UsageMetricsPanel } from "./UsageMetricsPanel";
import { PageHeader } from "./PageHeader";
import type { ConnectionInfo, Usage } from "@/types";

export type RoutingStrategy = "manual" | "headroom";

type AccountGroup = {
  key: string;
  connections: ConnectionInfo[];
  usage?: Usage;
  error?: string;
  quota: ConnectionInfo["quota"];
  active: boolean;
};

type UsageCenterProps = {
  connections: ConnectionInfo[];
  activeConnectionId: string;
  activeBucket: string;
  usages: Record<string, Usage>;
  errors: Record<string, string>;
  loading: boolean;
  warningPercent: number;
  hardPercent: number;
  strategy: RoutingStrategy;
  onStrategyChange: (strategy: RoutingStrategy) => void;
  onSync: () => void;
  onSettings: (connection: ConnectionInfo) => void;
  onUse: (connection: ConnectionInfo) => void;
};

function formatCount(value: number): string {
  return new Intl.NumberFormat("zh-CN").format(value);
}

function ratio(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

function groupRatio(group: AccountGroup): number {
  const { usage, quota } = group;
  if (!usage) return 0;
  return Math.max(
    ratio(usage.storageBytes, quota.storageGB * 1_000_000_000),
    usage.classA === null ? 0 : ratio(usage.classA, quota.classA),
    usage.classB === null ? 0 : ratio(usage.classB, quota.classB),
  );
}

function accountTitle(group: AccountGroup, t: (source: string, vars?: Record<string, string | number>) => string): string {
  const first = group.connections[0];
  const label = first.accountLabel?.trim();
  if (label) return label;
  return group.connections.length === 1
    ? first.name
    : t("{count} 个连接", { count: group.connections.length });
}

function accountDescription(group: AccountGroup, t: (source: string, vars?: Record<string, string | number>) => string): string {
  const first = group.connections[0];
  const label = first.accountLabel?.trim();
  const account = `${t("Cloudflare 账号")} · ${maskAccount(group.key)}`;
  if (!label) return account;
  return group.connections.length === 1
    ? `${first.name} · ${maskAccount(group.key)}`
    : `${t("{count} 个连接", { count: group.connections.length })} · ${maskAccount(group.key)}`;
}

type UsageDetailProps = {
  group: AccountGroup;
  activeConnectionId: string;
  loading: boolean;
  warningPercent: number;
  hardPercent: number;
  onBack: () => void;
  onSync: () => void;
  onSettings: (connection: ConnectionInfo) => void;
  onUse: (connection: ConnectionInfo) => void;
};

function UsageDetail({
  group,
  activeConnectionId,
  loading,
  warningPercent,
  hardPercent,
  onBack,
  onSync,
  onSettings,
  onUse,
}: UsageDetailProps) {
  const { t } = useI18n();
  const usage = group.usage;
  const settingsTarget =
    group.connections.find((connection) => connection.hasAnalyticsToken) ??
    group.connections[0];
  const storageLimit = group.quota.storageGB * 1_000_000_000;
  const storageKnown = storageIsKnown(usage);
  const storageUsed = usage && storageKnown ? formatBytes(usage.storageBytes) : "—";
  const classAUsed = usage?.classA != null ? formatCount(usage.classA) : "—";
  const classBUsed = usage?.classB != null ? formatCount(usage.classB) : "—";
  const usageNote = usage
    ? storageKnown
      ? null
      : t("选一个桶，或配置 Analytics Token 后同步用量。")
    : (group.error ?? (loading ? t("读取中…") : t("选一个桶，或配置 Analytics Token 后同步用量。")));
  const storagePercent = usage ? ratio(usage.storageBytes, storageLimit) : 0;
  const classAPercent =
    usage?.classA == null ? 0 : ratio(usage.classA, group.quota.classA);
  const classBPercent =
    usage?.classB == null ? 0 : ratio(usage.classB, group.quota.classB);
  const metricsConnection =
    group.connections.find((connection) => connection.id === activeConnectionId) ??
    settingsTarget;
  const buckets = group.connections
    .map((connection) => connection.bucket)
    .filter((bucket): bucket is string => Boolean(bucket));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 gap-1 px-2 text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeft />
          {t("返回用量")}
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onSettings(settingsTarget)}>
            <Settings2 /> {t("设置")}
          </Button>
          <Button type="button" size="sm" onClick={onSync} disabled={loading}>
            <RefreshCw className={loading ? "animate-spin" : undefined} />
            {t(loading ? "同步中…" : "全部同步")}
          </Button>
        </div>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="truncate text-2xl leading-none tracking-tight">
            {accountTitle(group, t)}
          </h1>
          <SourceLabel usage={usage} />
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {accountDescription(group, t)}
        </p>
      </div>

      <Card>
        <CardContent className="p-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <CompactMeter
              label={usage?.source === "cloudflare" ? t("平均存储") : t("存储")}
              used={storageUsed}
              limit={`${group.quota.storageGB} GB`}
              percent={storagePercent}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
              loading={Boolean(loading && !usage)}
            />
            <CompactMeter
              label="Class A"
              detail={t("写入")}
              used={classAUsed}
              limit={formatCount(group.quota.classA)}
              percent={classAPercent}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
              loading={Boolean(loading && !usage)}
            />
            <CompactMeter
              label="Class B"
              detail={t("读取")}
              used={classBUsed}
              limit={formatCount(group.quota.classB)}
              percent={classBPercent}
              warningPercent={warningPercent}
              hardPercent={hardPercent}
              loading={Boolean(loading && !usage)}
            />
          </div>
          <p className="mt-3 min-h-4 text-xs text-muted-foreground">
            {loading && !usage ? (
              <span className="inline-block h-3 w-48 animate-pulse rounded bg-muted align-middle" />
            ) : (
              usageNote
            )}
          </p>
        </CardContent>
      </Card>

      <UsageMetricsPanel
        connectionId={metricsConnection.id}
        buckets={buckets}
        quotaStorage={group.quota.storageGB * 1_000_000_000}
        onConfigure={() => onSettings(settingsTarget)}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("连接")}</CardTitle>
          <CardDescription>{t("这个账号下的连接共享额度与指标。")}</CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border/60">
          {group.connections.map((connection) => (
            <div
              key={connection.id}
              className="flex flex-wrap items-center gap-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm">{connection.name}</span>
                <p className="truncate text-xs text-muted-foreground">
                  {connection.bucket || t("未设置 Bucket")}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSettings(connection)}
              >
                <Settings2 /> {t("设置")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={connection.id === activeConnectionId ? "secondary" : "default"}
                disabled={connection.id === activeConnectionId}
                onClick={() => onUse(connection)}
              >
                {t(connection.id === activeConnectionId ? "当前使用" : "切换")}
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function SourceLabel({
  usage,
  className,
}: {
  usage?: Usage;
  className?: string;
}) {
  const { t } = useI18n();
  const label =
    usage?.source === "cloudflare"
      ? t("Cloudflare Analytics · 本月")
      : t(usage?.source === "local" ? "本地扫描 + 账本 · 本应用" : "未同步");
  return (
    <span
      className={cn("text-[11px] text-muted-foreground", className)}
    >
      {label}
    </span>
  );
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1) return value.toFixed(2);
  if (value < 10) return value.toFixed(1);
  return Math.round(value).toString();
}

function CompactMeter({
  label,
  detail,
  used,
  limit,
  percent,
  warningPercent,
  hardPercent,
  loading = false,
}: {
  label: string;
  detail?: string;
  used: string;
  limit: string;
  percent: number;
  warningPercent: number;
  hardPercent: number;
  loading?: boolean;
}) {
  const { t } = useI18n();
  // At 0.01% the fill is sub-pixel, which makes an empty track read as a
  // divider. A visible sliver keeps "a little used" distinct from "nothing".
  const filled = percent <= 0 ? 0 : Math.max(percent, 2);
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="min-w-0 truncate text-muted-foreground">
          {label}
          {loading ? (
            <span className="ml-1.5 inline-block h-2.5 w-9 animate-pulse rounded bg-muted align-middle" />
          ) : (
            <span className="ml-1.5 tabular-nums opacity-70">({formatPercent(percent)}%)</span>
          )}
          {detail ? <span className="ml-1.5 opacity-70">({detail})</span> : null}
        </span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">
          {loading ? (
            <span className="inline-block h-3 w-20 animate-pulse rounded bg-muted align-middle" />
          ) : (
            <>
              <span className="font-medium text-foreground">{used}</span>
              <span className="text-muted-foreground"> / {limit}</span>
            </>
          )}
        </span>
      </div>
      <div className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-muted">
        <span
          className={cn(
            "absolute inset-y-0 left-0 block rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.65,0,0.2,1)]",
            percent >= hardPercent
              ? "bg-destructive"
              : percent >= warningPercent
                ? "bg-amber-500"
                : "bg-foreground/75",
          )}
          style={{ width: `${Math.min(100, filled)}%` }}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className="absolute inset-y-0 z-10 w-1.5 -translate-x-1/2"
              style={{ left: `clamp(5px, ${Math.min(100, Math.max(0, warningPercent))}%, calc(100% - 5px))` }}
              aria-label={t("预警线 {percent}%", { percent: warningPercent })}
            >
              <span className="mx-auto block h-full w-0.5 rounded-r-full bg-amber-500" />
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {t("预警线 {percent}%", { percent: warningPercent })}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            {hardPercent >= 99.5 ? (
              <span
                className="absolute inset-y-0 right-0 z-10 w-1.5"
                aria-label={t("额度上限 {percent}%", { percent: hardPercent })}
              >
                <span className="ml-auto block h-full w-1.5 rounded-r-full bg-destructive" />
              </span>
            ) : (
              <span
                className="absolute inset-y-0 z-10 w-1.5 -translate-x-1/2"
                style={{ left: `clamp(5px, ${Math.min(100, Math.max(0, hardPercent))}%, calc(100% - 5px))` }}
                aria-label={t("额度上限 {percent}%", { percent: hardPercent })}
              >
                <span className="mx-auto block h-full w-0.5 rounded-r-full bg-destructive" />
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent>
            {t("额度上限 {percent}%", { percent: hardPercent })}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

function AccountCard({
  group,
  activeConnectionId,
  loading,
  warningPercent,
  hardPercent,
  recommended,
  onView,
  onSettings,
  onUse,
}: {
  group: AccountGroup;
  activeConnectionId: string;
  loading: boolean;
  warningPercent: number;
  hardPercent: number;
  recommended: boolean;
  onView: () => void;
  onSettings: (connection: ConnectionInfo) => void;
  onUse: (connection: ConnectionInfo) => void;
}) {
  const { t } = useI18n();
  const usage = group.usage;
  const worst = groupRatio(group);
  const target =
    group.connections.find((connection) => connection.bucket) ??
    group.connections[0];
  const settingsTarget =
    group.connections.find((connection) => connection.hasAnalyticsToken) ??
    target;
  const storageLimit = group.quota.storageGB * 1_000_000_000;
  const activeConnection = group.connections.find(
    (connection) => connection.id === activeConnectionId,
  );
  // Quota is account-level, so the meters render even before usage is known;
  // the values fall back to an em dash and the note below explains why.
  const storageKnown = storageIsKnown(usage);
  const storageUsed =
    usage && storageKnown ? formatBytes(usage.storageBytes) : "—";
  const classAUsed =
    usage?.classA != null ? formatCount(usage.classA) : "—";
  const classBUsed =
    usage?.classB != null ? formatCount(usage.classB) : "—";
  const usageNote = usage
    ? storageKnown
      ? null
      : t("选一个桶，或配置 Analytics Token 后同步用量。")
    : (group.error ?? (loading ? t("读取中…") : t("选一个桶，或配置 Analytics Token 后同步用量。")));
  const storagePercent = usage ? ratio(usage.storageBytes, storageLimit) : 0;
  const classAPercent =
    usage?.classA === null || usage?.classA === undefined
      ? 0
      : ratio(usage.classA, group.quota.classA);
  const classBPercent =
    usage?.classB === null || usage?.classB === undefined
      ? 0
      : ratio(usage.classB, group.quota.classB);

  const tone =
    !usage || !storageKnown
      ? "pending"
      : worst >= hardPercent
        ? "hard"
        : worst >= warningPercent
          ? "warning"
          : "ok";
  const statusLabel =
    tone === "pending"
      ? t("待同步")
      : tone === "hard"
        ? t("达到上限")
        : tone === "warning"
          ? t("注意")
          : t("正常");
  const statusClass =
    tone === "hard"
      ? "text-destructive"
      : tone === "warning"
        ? "text-amber-600 dark:text-amber-500"
        : tone === "ok"
          ? "text-emerald-600 dark:text-emerald-500"
          : "text-muted-foreground";
  const dotClass =
    tone === "hard"
      ? "bg-destructive"
      : tone === "warning"
        ? "bg-amber-500"
        : tone === "ok"
          ? "bg-emerald-500"
          : "bg-muted-foreground/50";

  async function copyAccount() {
    try {
      await navigator.clipboard.writeText(group.key);
      toast.success(t("已复制账号 ID"));
    } catch {
      toast.error(t("复制失败，请手动选择。"));
    }
  }

  return (
    <Card className="flex flex-col overflow-hidden py-0">
      <CardContent className="flex flex-1 flex-col p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="truncate text-xl">
                {accountTitle(group, t)}
              </CardTitle>
              {recommended ? (
                <Badge variant="secondary" className="shrink-0">
                  {t("推荐")}
                </Badge>
              ) : null}
            </div>
            <div className="mt-1.5 flex items-center gap-0.5 text-sm text-muted-foreground">
              <span className="truncate">
                {t("Cloudflare 账号")} · {maskAccount(group.key)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                aria-label={t("复制账号 ID")}
                title={t("复制账号 ID")}
                onClick={() => void copyAccount()}
              >
                <Copy />
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                group.connections.length === 1
                  ? "{count} connection"
                  : "{count} connections",
                { count: group.connections.length },
              )}
            </p>
          </div>

          <div className="flex flex-col items-end gap-1.5">
            {loading && !usage ? (
              <span className="inline-block h-3 w-14 animate-pulse rounded bg-muted" />
            ) : (
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 text-[13px]",
                  statusClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", dotClass)} />
                {statusLabel}
              </span>
            )}
            <SourceLabel usage={usage} />
          </div>
        </div>

        <div className="mt-5 grid gap-x-6 gap-y-4 sm:grid-cols-3">
          <CompactMeter
            label={usage?.source === "cloudflare" ? t("平均存储") : t("存储")}
            used={storageUsed}
            limit={`${group.quota.storageGB} GB`}
            percent={storagePercent}
            warningPercent={warningPercent}
            hardPercent={hardPercent}
            loading={Boolean(loading && !usage)}
          />
          <CompactMeter
            label="Class A"
            detail={t("写入")}
            used={classAUsed}
            limit={formatCount(group.quota.classA)}
            percent={classAPercent}
            warningPercent={warningPercent}
            hardPercent={hardPercent}
            loading={Boolean(loading && !usage)}
          />
          <CompactMeter
            label="Class B"
            detail={t("读取")}
            used={classBUsed}
            limit={formatCount(group.quota.classB)}
            percent={classBPercent}
            warningPercent={warningPercent}
            hardPercent={hardPercent}
            loading={Boolean(loading && !usage)}
          />
        </div>

        {/* Always reserve the note line: without it the card shrinks the
            moment usage arrives and the page jumps. */}
        <p className="mt-3 min-h-4 text-xs text-muted-foreground">
          {loading && !usage ? (
            <span className="inline-block h-3 w-48 animate-pulse rounded bg-muted align-middle" />
          ) : (
            usageNote
          )}
        </p>

        <div className="mt-auto flex items-center justify-between gap-2 pt-4">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={onView}
          >
            {t("查看指标")}
            <ArrowRight />
          </Button>
          <div className="flex items-center gap-1.5">
            {activeConnection ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 px-2.5 py-1 text-xs text-muted-foreground">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                {t("当前使用")}
              </span>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onUse(target)}
              >
                {t("切换")}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("设置")}
              title={t("设置")}
              onClick={() => onSettings(settingsTarget)}
            >
              <SlidersHorizontal />
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function UsageCenter({
  connections,
  activeConnectionId,
  activeBucket,
  usages,
  errors,
  loading,
  warningPercent,
  hardPercent,
  strategy,
  onStrategyChange,
  onSync,
  onSettings,
  onUse,
}: UsageCenterProps) {
  const { t } = useI18n();
  const [helpOpen, setHelpOpen] = useState(false);
  const [selectedAccountKey, setSelectedAccountKey] = useState<string | null>(null);
  const [showQuotaHint, setShowQuotaHint] = useState(
    () =>
      !localStorage.getItem("linkr2:onboarding-v1") &&
      !localStorage.getItem("linkr2:quota-hint-v1"),
  );
  const groups = useMemo<AccountGroup[]>(() => {
    const map = new Map<string, ConnectionInfo[]>();
    for (const connection of connections) {
      const group = map.get(connection.accountKey) ?? [];
      group.push(connection);
      map.set(connection.accountKey, group);
    }

    return [...map.entries()].map(([key, items]) => {
      return {
        key,
        connections: items,
        usage: combineAccountUsage(
          items,
          usages,
          activeConnectionId,
          activeBucket,
        ),
        error: items.map((connection) => errors[connection.id]).find(Boolean),
        quota: items[0].quota,
        active: items.some((connection) => connection.id === activeConnectionId),
      };
    });
  }, [connections, usages, errors, activeConnectionId]);

  const usageGroups = groups.filter((group) => group.usage);
  const storageKnownGroups = groups.filter((group) => storageIsKnown(group.usage));
  const totalStorage = storageKnownGroups.reduce(
    (sum, group) => sum + (group.usage?.storageBytes ?? 0),
    0,
  );
  const totalStorageGB = groups.reduce((sum, group) => sum + group.quota.storageGB, 0);
  const selectedGroup = selectedAccountKey
    ? groups.find((group) => group.key === selectedAccountKey)
    : undefined;
  const recommended = groups
    .filter((group) => group.usage)
    .filter((group) => group.connections.some((connection) => connection.bucket))
    .filter((group) => groupRatio(group) < 100)
    .sort((left, right) => groupRatio(left) - groupRatio(right))[0];

  if (selectedGroup) {
    return (
      <UsageDetail
        group={selectedGroup}
        activeConnectionId={activeConnectionId}
        loading={loading}
        warningPercent={warningPercent}
        hardPercent={hardPercent}
        onBack={() => setSelectedAccountKey(null)}
        onSync={onSync}
        onSettings={onSettings}
        onUse={onUse}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("用量与监控")}
        titleAddon={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="hover:bg-transparent hover:text-foreground/70"
            aria-label={t("用量说明")}
            onClick={() => setHelpOpen(true)}
          >
            <CircleHelp />
          </Button>
        }
        description={`${t(
          groups.length === 1 ? "{count} account" : "{count} accounts",
          { count: groups.length },
        )} · ${t(
          connections.length === 1 ? "{count} connection" : "{count} connections",
          { count: connections.length },
        )}${
          usageGroups.length > 0 && totalStorageGB > 0
            ? ` · ${t("总存储 {used} / {limit}", {
                used: storageKnownGroups.length > 0 ? formatBytes(totalStorage) : "—",
                limit: `${totalStorageGB} GB`,
              })}`
            : ""
        }`}
      >
        <Select
          value={strategy}
          onValueChange={(value) => onStrategyChange(value as RoutingStrategy)}
        >
          <SelectTrigger size="sm" className="h-8 w-36 py-0 text-xs" aria-label={t("上传策略")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">{t("手动选择")}</SelectItem>
            <SelectItem value="headroom">{t("余量优先")}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" size="sm" onClick={onSync} disabled={loading}>
          <RefreshCw className={loading ? "animate-spin" : undefined} />
          {t(loading ? "同步中…" : "全部同步")}
        </Button>
      </PageHeader>

      {showQuotaHint ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5 text-xs sm:flex-row sm:items-center">
          <Info className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          <p className="min-w-0 flex-1 text-muted-foreground">
            {t("额度规则已更新：默认使用 Cloudflare 免费额度，并支持提前阻止。")}
          </p>
          <div className="flex w-full shrink-0 items-center justify-end gap-2 sm:w-auto">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              if (groups[0]) setSelectedAccountKey(groups[0].key);
              localStorage.setItem("linkr2:quota-hint-v1", "1");
              setShowQuotaHint(false);
            }}
          >
            {t("查看设置")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              localStorage.setItem("linkr2:quota-hint-v1", "1");
              setShowQuotaHint(false);
            }}
          >
            {t("关闭")}
          </Button>
          </div>
        </div>
      ) : null}

      <div className="grid gap-4">
        {groups.map((group) => (
          <AccountCard
            key={group.key}
            group={group}
            activeConnectionId={activeConnectionId}
            loading={loading}
            warningPercent={warningPercent}
            hardPercent={hardPercent}
            recommended={strategy === "headroom" && recommended?.key === group.key}
            onView={() => setSelectedAccountKey(group.key)}
            onSettings={onSettings}
            onUse={onUse}
          />
        ))}
      </div>

      <Dialog
        open={helpOpen}
        title={t("用量说明")}
        onClose={() => setHelpOpen(false)}
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setHelpOpen(false)}>
              {t("关闭")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 text-sm">
          <div className="space-y-1">
            <h3 className="font-medium">{t("账号")}</h3>
            <p className="text-muted-foreground">
              {t("账号是 Cloudflare 的计费/额度容器，不是登录邮箱。可以在账号设置里设置本地名称。")}
            </p>
          </div>
          <div className="space-y-1">
            <h3 className="font-medium">{t("额度")}</h3>
            <p className="text-muted-foreground">
              {t("账号额度在“设置”里配置；警告线和硬上限在“偏好设置”里按额度百分比配置。")}
            </p>
          </div>
          <div className="space-y-1">
            <h3 className="font-medium">{t("上传策略")}</h3>
            <p className="text-muted-foreground">
              {t("手动选择使用当前连接；余量优先按账号余量选择连接，连接需要先设置 Bucket。同账号的额度共享。")}
            </p>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
