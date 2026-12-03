import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  CircleAlert,
  CircleHelp,
  Cloud,
  Copy,
  Database,
  Eye,
  Info,
  Pencil,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";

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
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatBytes, maskAccount } from "@/lib/format";
import { bucketAliasOf, bucketDisplayName } from "@/lib/paths";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

import { useI18n } from "@/lib/i18n";
import { Dialog } from "./Dialog";
import { BucketIcon } from "./Icons";
import { combineAccountUsage, storageIsKnown } from "@/lib/usage";
import { UsageMetricsPanel } from "./UsageMetricsPanel";
import { UsageHistorySection } from "./UsageHistorySection";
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
  bucketsByConnection?: Record<string, string[]>;
  usages: Record<string, Usage>;
  errors: Record<string, string>;
  loading: boolean;
  warningPercent: number;
  hardPercent: number;
  strategy: RoutingStrategy;
  onStrategyChange: (strategy: RoutingStrategy) => void;
  onSync: () => void;
  onSettings: (connection: ConnectionInfo) => void;
  onEditConnection?: (connection: ConnectionInfo) => void;
  onUse: (connection: ConnectionInfo) => void;
  refreshRevision?: number;
};

type AccountTone = "pending" | "ok" | "warning" | "hard";

function resolveTone(
  usage: Usage | undefined,
  storageKnown: boolean,
  worst: number,
  warningPercent: number,
  hardPercent: number,
): AccountTone {
  if (!usage || !storageKnown) return "pending";
  if (worst >= hardPercent) return "hard";
  if (worst >= warningPercent) return "warning";
  return "ok";
}

function toneMeta(
  tone: AccountTone,
  t: (source: string) => string,
): { label: string; badgeClass: string; dotClass: string; textClass: string } {
  if (tone === "hard") {
    return {
      label: t("达到上限"),
      badgeClass: "bg-destructive/12 text-destructive",
      dotClass: "bg-destructive",
      textClass: "text-destructive",
    };
  }
  if (tone === "warning") {
    return {
      label: t("注意"),
      badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
      dotClass: "bg-amber-500",
      textClass: "text-amber-600 dark:text-amber-400",
    };
  }
  if (tone === "ok") {
    return {
      label: t("正常"),
      badgeClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
      dotClass: "bg-emerald-500",
      textClass: "text-emerald-600 dark:text-emerald-400",
    };
  }
  return {
    label: t("待同步"),
    badgeClass: "bg-muted text-muted-foreground",
    dotClass: "bg-muted-foreground/50",
    textClass: "text-muted-foreground",
  };
}

function endpointHost(endpoint: string): string {
  return endpoint.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function formatPeriod(start: string | null, end: string | null, locale: string): string | null {
  if (!start || !end) return null;
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return null;
  const fmt = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
  });
  return `${fmt.format(s)} – ${fmt.format(e)}`;
}

const ZH_COUNT_FORMAT = new Intl.NumberFormat("zh-CN");

function formatCount(value: number): string {
  return ZH_COUNT_FORMAT.format(value);
}

function formatUsagePercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 0.01) return Number(value.toFixed(4)).toString();
  if (value < 1) return Number(value.toFixed(2)).toString();
  if (value < 10) return Number(value.toFixed(1)).toString();
  return Math.round(value).toString();
}

function formatCompactLimit(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) {
    return `${Number((value / 1_000_000).toFixed(1))}M`;
  }
  if (value >= 1_000) {
    return `${Number((value / 1_000).toFixed(1))}K`;
  }
  return formatCount(value);
}

function formatRemainingStorage(remainingBytes: number): string {
  if (!Number.isFinite(remainingBytes) || remainingBytes <= 0) return "0 B";
  if (remainingBytes >= 1_000_000_000) {
    return `${Number((remainingBytes / 1_000_000_000).toFixed(3))} GB`;
  }
  return formatBytes(remainingBytes);
}

function formatSyncedAgo(
  syncedAt: number | null,
  now: number,
  t: (source: string, vars?: Record<string, string | number>) => string,
): string | null {
  if (!syncedAt) return null;
  const diff = Math.max(0, now - syncedAt);
  if (diff < 60_000) return t("刚刚同步");
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return t("{min} 分钟前同步", { min: mins });
  const hrs = Math.floor(mins / 60);
  return t("{hr} 小时前同步", { hr: hrs });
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

type AccountBucketEntry = {
  name: string;
  connection: ConnectionInfo;
  pinned: boolean;
};

function collectAccountBuckets(
  group: AccountGroup,
  bucketsByConnection: Record<string, string[]>,
): AccountBucketEntry[] {
  const map = new Map<string, AccountBucketEntry>();
  for (const connection of group.connections) {
    if (connection.bucket) {
      const existing = map.get(connection.bucket);
      if (!existing) {
        map.set(connection.bucket, { name: connection.bucket, connection, pinned: true });
      } else {
        existing.pinned = true;
      }
    }
    for (const name of bucketsByConnection[connection.id] ?? []) {
      if (name && !map.has(name)) {
        map.set(name, { name, connection, pinned: false });
      }
    }
  }
  return [...map.values()];
}

type UsageDetailProps = {
  group: AccountGroup;
  activeConnectionId: string;
  bucketsByConnection: Record<string, string[]>;
  loading: boolean;
  warningPercent: number;
  hardPercent: number;
  onBack: () => void;
  onSync: () => void;
  onSettings: (connection: ConnectionInfo) => void;
  onEditConnection?: (connection: ConnectionInfo) => void;
  onUse: (connection: ConnectionInfo) => void;
  refreshRevision?: number;
};

function QuotaSummaryCard({
  title,
  detail,
  used,
  limit,
  percent,
  warningPercent,
  hardPercent,
  loading,
  footer,
}: {
  title: string;
  detail?: string;
  used: string;
  limit: string;
  percent: number;
  warningPercent: number;
  hardPercent: number;
  loading: boolean;
  footer?: string | null;
}) {
  const { t } = useI18n();
  const filled = percent <= 0 ? 0 : Math.max(percent, 2);
  const pillClass =
    percent >= hardPercent
      ? "bg-destructive/12 text-destructive"
      : percent >= warningPercent
        ? "bg-amber-500/12 text-amber-700 dark:text-amber-400"
        : "bg-muted text-muted-foreground";

  return (
    <Card className="border-border/80 py-0">
      <CardContent className="flex flex-col p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <span className="text-sm font-medium text-foreground">{title}</span>
            {detail ? (
              <span className="truncate text-xs text-muted-foreground">· {detail}</span>
            ) : null}
          </div>
          {loading ? (
            <Skeleton className="h-5 w-12 rounded-full" />
          ) : (
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums", pillClass)}>
              {formatPercent(percent)}%
            </span>
          )}
        </div>

        <div className="mt-3 flex items-baseline gap-1.5 tabular-nums">
          {loading ? (
            <Skeleton className="h-8 w-36" />
          ) : (
            <>
              <span className="text-2xl font-semibold tracking-tight text-foreground">{used}</span>
              <span className="text-xs text-muted-foreground">/ {limit}</span>
            </>
          )}
        </div>

        <div className="relative mt-3.5 h-2 overflow-hidden rounded-full bg-muted/85">
          <span
            className={cn(
              "absolute inset-y-0 left-0 block rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.65,0,0.2,1)]",
              percent >= hardPercent
                ? "bg-destructive"
                : percent >= warningPercent
                  ? "bg-amber-500"
                  : "bg-[var(--brand)]",
            )}
            style={{ width: `${loading ? 0 : Math.min(100, filled)}%` }}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className="absolute inset-y-0 z-10 w-2 -translate-x-1/2"
                style={{ left: `clamp(4px, ${Math.min(100, Math.max(0, warningPercent))}%, calc(100% - 4px))` }}
                aria-label={t("预警线 {percent}%", { percent: warningPercent })}
              >
                <span className="mx-auto block h-full w-px bg-amber-500/60" />
              </span>
            </TooltipTrigger>
            <TooltipContent>{t("预警线 {percent}%", { percent: warningPercent })}</TooltipContent>
          </Tooltip>
          {hardPercent < 99.5 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="absolute inset-y-0 z-10 w-2 -translate-x-1/2"
                  style={{ left: `clamp(4px, ${Math.min(100, Math.max(0, hardPercent))}%, calc(100% - 4px))` }}
                  aria-label={t("额度上限 {percent}%", { percent: hardPercent })}
                >
                  <span className="mx-auto block h-full w-px bg-destructive/75" />
                </span>
              </TooltipTrigger>
              <TooltipContent>{t("额度上限 {percent}%", { percent: hardPercent })}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>

        <p className="mt-2.5 truncate text-xs text-muted-foreground tabular-nums">
          {loading ? <Skeleton className="h-3.5 w-32" /> : footer || "—"}
        </p>
      </CardContent>
    </Card>
  );
}

function UsageDetail({
  group,
  activeConnectionId,
  bucketsByConnection,
  loading,
  warningPercent,
  hardPercent,
  onBack,
  onSync,
  onSettings,
  onEditConnection,
  onUse,
}: UsageDetailProps) {
  const { locale, t } = useI18n();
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
    : (group.error ?? null);
  const storagePercent = usage ? ratio(usage.storageBytes, storageLimit) : 0;
  const classAPercent =
    usage?.classA == null ? 0 : ratio(usage.classA, group.quota.classA);
  const classBPercent =
    usage?.classB == null ? 0 : ratio(usage.classB, group.quota.classB);
  const worst = groupRatio(group);
  const tone = resolveTone(usage, storageKnown, worst, warningPercent, hardPercent);
  const badge = toneMeta(tone, t);
  const metricsConnection =
    group.connections.find((connection) => connection.id === activeConnectionId) ??
    settingsTarget;
  const bucketEntries = useMemo(
    () => collectAccountBuckets(group, bucketsByConnection),
    [group, bucketsByConnection],
  );
  const buckets = useMemo(
    () => bucketEntries.map((entry) => entry.name),
    [bucketEntries],
  );

  const period = formatPeriod(usage?.periodStart ?? null, usage?.periodEnd ?? null, locale);

  const storageFooterParts: string[] = [];
  if (usage && storageKnown) {
    storageFooterParts.push(t("{count} 个对象", { count: formatCount(usage.objectCount) }));
    if (usage.source === "cloudflare" && usage.averageStorageBytes != null) {
      storageFooterParts.push(t("计费均值 {avg}", { avg: formatBytes(usage.averageStorageBytes) }));
    } else if (usage.bucketCount > 0) {
      storageFooterParts.push(t("{count} 个桶", { count: usage.bucketCount }));
    }
  }
  const classAFooter =
    usage?.classA != null
      ? t("剩余 {value}", { value: formatCount(Math.max(0, group.quota.classA - usage.classA)) })
      : null;
  const classBFooter =
    usage?.classB != null
      ? t("剩余 {value}", { value: formatCount(Math.max(0, group.quota.classB - usage.classB)) })
      : null;

  async function copyAccount() {
    try {
      await navigator.clipboard.writeText(group.key);
      toast.success(t("已复制账号 ID"));
    } catch {
      toast.error(t("复制失败，请手动选择。"));
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 mb-2 gap-1 px-2 text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeft />
          {t("返回用量")}
        </Button>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-3xl leading-none tracking-tight">
                {accountTitle(group, t)}
              </h1>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
                  badge.badgeClass,
                )}
              >
                <span className={cn("size-1.5 rounded-full", badge.dotClass)} />
                {badge.label}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
              <span className="font-mono">{maskAccount(group.key)}</span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("复制账号 ID")}
                    className="-ml-1 text-muted-foreground"
                    onClick={() => void copyAccount()}
                  >
                    <Copy />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("复制账号 ID")}</TooltipContent>
              </Tooltip>
              <span aria-hidden="true">·</span>
              <SourceLabel usage={usage} className="text-xs" />
              {period ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{t("统计周期：{period}", { period })}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {group.connections.length === 1 && onEditConnection ? (
              <Button type="button" variant="outline" size="sm" onClick={() => onEditConnection(settingsTarget)}>
                <Pencil /> {t("编辑连接")}
              </Button>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={() => onSettings(settingsTarget)}>
              <Settings2 /> {t("额度与 Analytics 设置")}
            </Button>
            <Button type="button" size="sm" onClick={onSync} disabled={loading}>
              <RefreshCw className={loading ? "animate-spin" : undefined} />
              {t(loading ? "同步中…" : "同步用量")}
            </Button>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <QuotaSummaryCard
          title={t("当前存储")}
          used={storageUsed}
          limit={`${group.quota.storageGB} GB`}
          percent={storagePercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
          footer={storageFooterParts.join(" · ") || null}
        />
        <QuotaSummaryCard
          title="Class A"
          detail={t("写入与列表")}
          used={classAUsed}
          limit={formatCount(group.quota.classA)}
          percent={classAPercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
          footer={classAFooter}
        />
        <QuotaSummaryCard
          title="Class B"
          detail={t("读取与下载")}
          used={classBUsed}
          limit={formatCount(group.quota.classB)}
          percent={classBPercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
          footer={classBFooter}
        />
      </div>

      {usageNote ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-border/70 bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
          <Info className="size-4 shrink-0" />
          <span>{usageNote}</span>
        </div>
      ) : null}

      <UsageMetricsPanel
        connectionId={metricsConnection.id}
        buckets={buckets}
        quotaStorage={group.quota.storageGB * 1_000_000_000}
        onConfigure={() => onSettings(settingsTarget)}
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <span>{t("存储桶")}</span>
            <Badge variant="secondary" className="font-normal tabular-nums">
              {bucketEntries.length}
            </Badge>
          </CardTitle>
          <CardDescription>
            {t("同一 Cloudflare 账号下的所有存储桶共享月度免费额度与用量指标。")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {bucketEntries.length > 0 ? (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {bucketEntries.map((entry) => {
                const display = bucketDisplayName(entry.connection, entry.name);
                const alias = bucketAliasOf(entry.connection, entry.name);
                return (
                  <div
                    key={entry.name}
                    className="flex items-center gap-3 rounded-xl border border-border/70 bg-muted/15 px-3.5 py-3"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background text-muted-foreground">
                      <BucketIcon size={15} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground" title={display}>
                        {display}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {alias && alias !== entry.name ? (
                          <span className="font-mono">{entry.name}</span>
                        ) : (
                          <span>Region: {entry.connection.region || "auto"}</span>
                        )}
                        {entry.pinned ? ` · ${t("默认桶")}` : ""}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border/70 bg-muted/15 px-4 py-3 text-xs text-muted-foreground">
              {t("尚未发现存储桶，或可在连接设置中指定默认桶。")}
            </div>
          )}

          {group.connections.length > 1 ? (
            <div className="mt-5 space-y-2 border-t border-border/60 pt-4">
              <p className="text-xs font-medium text-muted-foreground">{t("连接")}</p>
              {group.connections.map((connection) => {
                const isActive = connection.id === activeConnectionId;
                const host = endpointHost(connection.endpoint);
                return (
                  <div
                    key={connection.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/15 px-4 py-3 transition-colors hover:border-border"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background text-muted-foreground">
                        <Cloud className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {connection.name}
                          </span>
                          {isActive ? (
                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                              <span className="size-1.5 rounded-full bg-emerald-500" />
                              {t("当前使用")}
                            </span>
                          ) : null}
                        </div>
                        {host ? (
                          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                            {host}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {!isActive ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => onUse(connection)}
                        >
                          {t("切换")}
                        </Button>
                      ) : null}
                      {onEditConnection ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onEditConnection(connection)}
                        >
                          <Pencil className="size-3.5" />
                          {t("编辑连接")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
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
      ? t("Cloudflare Analytics")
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

/// Shared column template so the header and every row stay in one grid.
/// Every column track MUST have a deterministic width (never `auto`), because
/// the header and each row are independent grid containers.
const BOARD_GRID_SINGLE =
  "grid grid-cols-[minmax(200px,1.55fr)_minmax(125px,1fr)_minmax(110px,1fr)_minmax(110px,1fr)_104px_36px] items-center gap-x-6";
const BOARD_GRID_MULTI =
  "grid grid-cols-[minmax(200px,1.55fr)_minmax(125px,1fr)_minmax(110px,1fr)_minmax(110px,1fr)_104px_84px] items-center gap-x-6";

function SummaryKpiCard({
  icon,
  label,
  used,
  limit,
  percent,
  tone,
  footer,
  loading,
}: {
  icon: ReactNode;
  label: string;
  used: string;
  limit: string;
  percent: number;
  tone: AccountTone;
  footer: string;
  loading: boolean;
}) {
  const { t } = useI18n();
  const badge = toneMeta(tone, t);
  const filled = percent <= 0 ? 0 : percent;
  const showStatus = tone === "warning" || tone === "hard";
  const fillClass =
    tone === "hard"
      ? "bg-destructive"
      : tone === "warning"
        ? "bg-amber-500"
        : "bg-foreground/70";

  return (
    <Card className="border-border/80 py-0">
      <CardContent className="p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">{icon}</span>
            <span className="truncate font-medium">{label}</span>
          </div>
          {loading ? (
            <Skeleton className="h-4 w-12" />
          ) : (
            <span
              className={cn(
                "flex shrink-0 items-baseline gap-1.5 text-xs tabular-nums",
                showStatus ? badge.textClass : "text-muted-foreground",
              )}
            >
              {showStatus ? <span className="font-medium">{badge.label}</span> : null}
              <span className="inline-block w-10 text-right">{formatUsagePercent(percent)}%</span>
            </span>
          )}
        </div>

        <div className="mt-3.5 flex items-baseline gap-1.5 tabular-nums">
          {loading ? (
            <Skeleton className="h-7 w-32" />
          ) : (
            <>
              <span className="text-2xl font-semibold tracking-tight text-foreground">
                {used}
              </span>
              <span className="text-sm text-muted-foreground">/ {limit}</span>
            </>
          )}
        </div>

        <div className="relative mt-4 h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-[2px] transition-[width] duration-700 ease-[cubic-bezier(0.65,0,0.2,1)]",
              fillClass,
            )}
            style={{ width: `${loading ? 0 : Math.min(100, filled)}%` }}
          />
        </div>

        <p className="mt-2.5 truncate text-xs text-muted-foreground tabular-nums">
          {loading ? <Skeleton className="h-3.5 w-36" /> : footer}
        </p>
      </CardContent>
    </Card>
  );
}

function MeterCell({
  used,
  limit,
  percent,
  warningPercent,
  hardPercent,
  loading,
}: {
  used: string;
  limit: string;
  percent: number;
  warningPercent: number;
  hardPercent: number;
  loading: boolean;
}) {
  // A sub-pixel fill reads as an empty track, so keep a visible sliver.
  const filled = percent <= 0 ? 0 : Math.max(percent, 1.5);
  const fillClass =
    percent >= hardPercent
      ? "bg-destructive"
      : percent >= warningPercent
        ? "bg-amber-500"
        : "bg-foreground/70";
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-1.5 text-[13px] tabular-nums">
        {loading ? (
          <Skeleton className="h-4 w-24" />
        ) : (
          <>
            <span className="truncate font-medium text-foreground">{used}</span>
            <span className="truncate text-xs text-muted-foreground">/ {limit}</span>
          </>
        )}
      </div>
      <div className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-muted/80">
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.65,0,0.2,1)]",
            fillClass,
          )}
          style={{ width: `${loading ? 0 : Math.min(100, filled)}%` }}
        />
      </div>
    </div>
  );
}

function AccountRow({
  group,
  bucketCount,
  totalAccounts,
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
  bucketCount: number;
  totalAccounts: number;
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
  const target = group.connections.find((connection) => connection.bucket) ?? group.connections[0];
  const settingsTarget =
    group.connections.find((connection) => connection.hasAnalyticsToken) ?? target;
  const storageLimit = group.quota.storageGB * 1_000_000_000;
  const activeConnection = group.connections.find(
    (connection) => connection.id === activeConnectionId,
  );
  const storageKnown = storageIsKnown(usage);
  const storageUsed = usage && storageKnown ? formatBytes(usage.storageBytes) : "—";
  const classAUsed = usage?.classA != null ? formatCount(usage.classA) : "—";
  const classBUsed = usage?.classB != null ? formatCount(usage.classB) : "—";
  const usageNote = usage
    ? storageKnown
      ? null
      : t("选一个桶，或配置 Analytics Token 后同步用量。")
    : (group.error ?? null);
  const storagePercent = usage ? ratio(usage.storageBytes, storageLimit) : 0;
  const classAPercent =
    usage?.classA === null || usage?.classA === undefined
      ? 0
      : ratio(usage.classA, group.quota.classA);
  const classBPercent =
    usage?.classB === null || usage?.classB === undefined
      ? 0
      : ratio(usage.classB, group.quota.classB);

  const tone = resolveTone(usage, storageKnown, worst, warningPercent, hardPercent);
  const badge = toneMeta(tone, t);

  async function copyAccount() {
    try {
      await navigator.clipboard.writeText(group.key);
      toast.success(t("已复制账号 ID"));
    } catch {
      toast.error(t("复制失败，请手动选择。"));
    }
  }

  const boardGrid = totalAccounts > 1 ? BOARD_GRID_MULTI : BOARD_GRID_SINGLE;

  return (
    <div
      className="group/row transition-colors hover:bg-muted/25"
      aria-current={activeConnection ? "true" : undefined}
    >
      <div className={cn(boardGrid, "px-5 py-3")}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onView}
              title={group.key}
              className="min-w-0 cursor-pointer truncate text-left text-sm font-medium tracking-tight text-[var(--brand)] outline-none transition-colors hover:underline focus-visible:underline"
            >
              {accountTitle(group, t)}
            </button>
            {recommended ? (
              <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                {t("推荐")}
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="shrink-0 tabular-nums">
              {t(bucketCount === 1 ? "{count} bucket" : "{count} buckets", { count: bucketCount })}
            </span>
            {totalAccounts > 1 && activeConnection ? (
              <>
                <span aria-hidden="true" className="shrink-0">·</span>
                <span className="shrink-0 text-foreground/70">{t("当前使用")}</span>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void copyAccount()}
              className="ml-0.5 shrink-0 cursor-pointer opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
              aria-label={t("复制账号 ID")}
              title={group.key}
            >
              <Copy className="size-3" />
            </button>
          </div>
        </div>

        <MeterCell
          used={storageUsed}
          limit={`${group.quota.storageGB} GB`}
          percent={storagePercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
        />
        <MeterCell
          used={classAUsed}
          limit={formatCompactLimit(group.quota.classA)}
          percent={classAPercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
        />
        <MeterCell
          used={classBUsed}
          limit={formatCompactLimit(group.quota.classB)}
          percent={classBPercent}
          warningPercent={warningPercent}
          hardPercent={hardPercent}
          loading={Boolean(loading && !usage)}
        />

        <div className={cn("flex items-center gap-1.5 text-xs font-medium", badge.textClass)}>
          <span className={cn("size-1.5 shrink-0 rounded-full", badge.dotClass)} />
          <span className="truncate">{badge.label}</span>
        </div>

        <div className="flex items-center justify-end gap-1.5">
          {!activeConnection && totalAccounts > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onUse(target)}
            >
              {t("切换")}
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t("额度与 Analytics 设置")}
                onClick={() => onSettings(settingsTarget)}
              >
                <SlidersHorizontal />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("额度与 Analytics 设置")}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {usageNote ? (
        <p className="px-5 pb-3.5 text-xs text-muted-foreground">{usageNote}</p>
      ) : null}
    </div>
  );
}

const EMPTY_BUCKETS_BY_CONNECTION: Record<string, string[]> = {};

export function UsageCenter({
  connections,
  activeConnectionId,
  activeBucket,
  bucketsByConnection = EMPTY_BUCKETS_BY_CONNECTION,
  usages,
  errors,
  loading,
  warningPercent,
  hardPercent,
  strategy,
  onStrategyChange,
  onSync,
  onSettings,
  onEditConnection,
  onUse,
  refreshRevision = 0,
}: UsageCenterProps) {
  const { t } = useI18n();
  const [helpOpen, setHelpOpen] = useState(false);
  const [selectedAccountKey, setSelectedAccountKey] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() =>
    Object.keys(usages).length > 0 ? Date.now() : null,
  );
  const [kpiRevealEpoch, setKpiRevealEpoch] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const wasLoading = useRef(loading);

  useEffect(() => {
    if (wasLoading.current && !loading) {
      setLastSyncedAt(Date.now());
      setNow(Date.now());
      setKpiRevealEpoch((epoch) => epoch + 1);
    } else if (!lastSyncedAt && Object.keys(usages).length > 0) {
      setLastSyncedAt(Date.now());
    }
    wasLoading.current = loading;
  }, [loading, usages, lastSyncedAt]);

  useEffect(() => {
    if (!lastSyncedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [lastSyncedAt]);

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
  }, [connections, usages, errors, activeConnectionId, activeBucket]);

  const bucketCountByGroup = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of groups) {
      const discovered = collectAccountBuckets(group, bucketsByConnection).length;
      counts.set(group.key, discovered > 0 ? discovered : (group.usage?.bucketCount ?? 0));
    }
    return counts;
  }, [groups, bucketsByConnection]);
  const totalBuckets = [...bucketCountByGroup.values()].reduce((sum, count) => sum + count, 0);
  const usageGroups = groups.filter((group) => group.usage);
  const storageKnownGroups = groups.filter((group) => storageIsKnown(group.usage));
  const totalStorage = storageKnownGroups.reduce(
    (sum, group) => sum + (group.usage?.storageBytes ?? 0),
    0,
  );
  const totalStorageGB = groups.reduce((sum, group) => sum + group.quota.storageGB, 0);
  const totalStorageLimit = totalStorageGB * 1_000_000_000;
  const storageKnown = storageKnownGroups.length > 0;
  const totalStoragePercent = storageKnown ? ratio(totalStorage, totalStorageLimit) : 0;
  const storageTone: AccountTone = !storageKnown
    ? "pending"
    : totalStoragePercent >= hardPercent
      ? "hard"
      : totalStoragePercent >= warningPercent
        ? "warning"
        : "ok";

  const classAKnownGroups = groups.filter((group) => group.usage?.classA != null);
  const totalClassA = classAKnownGroups.reduce(
    (sum, group) => sum + (group.usage?.classA ?? 0),
    0,
  );
  const totalClassALimit = groups.reduce((sum, group) => sum + group.quota.classA, 0);
  const classAKnown = classAKnownGroups.length > 0;
  const totalClassAPercent = classAKnown ? ratio(totalClassA, totalClassALimit) : 0;
  const classATone: AccountTone = !classAKnown
    ? "pending"
    : totalClassAPercent >= hardPercent
      ? "hard"
      : totalClassAPercent >= warningPercent
        ? "warning"
        : "ok";

  const classBKnownGroups = groups.filter((group) => group.usage?.classB != null);
  const totalClassB = classBKnownGroups.reduce(
    (sum, group) => sum + (group.usage?.classB ?? 0),
    0,
  );
  const totalClassBLimit = groups.reduce((sum, group) => sum + group.quota.classB, 0);
  const classBKnown = classBKnownGroups.length > 0;
  const totalClassBPercent = classBKnown ? ratio(totalClassB, totalClassBLimit) : 0;
  const classBTone: AccountTone = !classBKnown
    ? "pending"
    : totalClassBPercent >= hardPercent
      ? "hard"
      : totalClassBPercent >= warningPercent
        ? "warning"
        : "ok";

  const hasCloudflareSource = usageGroups.some((group) => group.usage?.source === "cloudflare");
  const hasLocalSource = usageGroups.some((group) => group.usage?.source === "local");
  const sourceSummary =
    hasCloudflareSource && hasLocalSource
      ? t("来源：Cloudflare Analytics / 本地")
      : hasCloudflareSource
        ? t("来源：Cloudflare Analytics")
        : hasLocalSource
          ? t("来源：本地扫描 + 账本")
          : t("未同步");

  const syncedAgo = formatSyncedAgo(lastSyncedAt, now, t);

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
        bucketsByConnection={bucketsByConnection}
        loading={loading}
        warningPercent={warningPercent}
        hardPercent={hardPercent}
        onBack={() => setSelectedAccountKey(null)}
        onSync={onSync}
        onSettings={onSettings}
        onEditConnection={onEditConnection}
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
        )} · ${
          totalBuckets > 0
            ? t(totalBuckets === 1 ? "{count} bucket" : "{count} buckets", { count: totalBuckets })
            : t(
                connections.length === 1 ? "{count} connection" : "{count} connections",
                { count: connections.length },
              )
        }${syncedAgo ? ` · ${syncedAgo}` : ""}`}
      >
        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-muted-foreground sm:inline">{t("上传策略")}</span>
          <Select
            value={strategy}
            onValueChange={(value) => onStrategyChange(value as RoutingStrategy)}
          >
            <SelectTrigger size="sm" className="h-8 w-36 py-0 text-xs" aria-label={t("上传策略")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="manual">{t("手动指定")}</SelectItem>
              <SelectItem value="headroom">{t("余量优先")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="button" size="sm" onClick={onSync} disabled={loading}>
          <RefreshCw className={loading ? "animate-spin" : undefined} />
          {t(loading ? "同步中…" : "全部同步")}
        </Button>
      </PageHeader>

      {(() => {
        const errorGroups = groups.filter((group) => Boolean(group.error));
        if (errorGroups.length === 0) return null;
        const primaryConn = errorGroups[0].connections[0];
        return (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/6 px-5 py-3.5 text-sm"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium text-destructive">
                  {t("检测到 {count} 个账号同步失败", { count: errorGroups.length })}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  <span className="font-medium text-foreground/85">
                    {accountTitle(errorGroups[0], t)}
                  </span>
                  {" · "}
                  {errorGroups[0].error}
                </p>
              </div>
            </div>
            {onEditConnection && primaryConn ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onEditConnection(primaryConn)}
              >
                {t("编辑连接")}
              </Button>
            ) : null}
          </div>
        );
      })()}

      <div
        key={kpiRevealEpoch > 0 ? `kpi-${kpiRevealEpoch}` : "kpi-initial"}
        className={cn("grid gap-4 md:grid-cols-3", kpiRevealEpoch > 0 && "data-refresh-in")}
      >
        <SummaryKpiCard
          icon={<Database className="size-4 text-muted-foreground" />}
          label={t("存储")}
          used={storageKnown ? formatBytes(totalStorage) : "—"}
          limit={`${totalStorageGB} GB`}
          percent={totalStoragePercent}
          tone={storageTone}
          loading={Boolean(loading && !storageKnown)}
          footer={
            storageKnown
              ? t("剩余 {value}", {
                  value: formatRemainingStorage(Math.max(0, totalStorageLimit - totalStorage)),
                })
              : t("待同步")
          }
        />
        <SummaryKpiCard
          icon={<Pencil className="size-4 text-muted-foreground" />}
          label={t("Class A · 写入")}
          used={classAKnown ? formatCount(totalClassA) : "—"}
          limit={formatCount(totalClassALimit)}
          percent={totalClassAPercent}
          tone={classATone}
          loading={Boolean(loading && !classAKnown)}
          footer={
            classAKnown
              ? `${t("剩余 {value}", { value: formatCount(Math.max(0, totalClassALimit - totalClassA)) })} · ${t("每月重置")}`
              : t("待同步")
          }
        />
        <SummaryKpiCard
          icon={<Eye className="size-4 text-muted-foreground" />}
          label={t("Class B · 读取")}
          used={classBKnown ? formatCount(totalClassB) : "—"}
          limit={formatCount(totalClassBLimit)}
          percent={totalClassBPercent}
          tone={classBTone}
          loading={Boolean(loading && !classBKnown)}
          footer={
            classBKnown
              ? `${t("剩余 {value}", { value: formatCount(Math.max(0, totalClassBLimit - totalClassB)) })} · ${t("每月重置")}`
              : t("待同步")
          }
        />
      </div>

      {groups.length > 0 ? (
        <UsageHistorySection
          accounts={groups.map((group) => ({
            key: group.key,
            label: accountTitle(group, t),
            hasAnalyticsToken: group.connections.some((c) => c.hasAnalyticsToken),
            connection:
              group.connections.find((c) => c.hasAnalyticsToken) ??
              group.connections.find((c) => c.id === activeConnectionId) ??
              group.connections[0],
          }))}
          defaultAccountKey={
            (groups.find((g) => g.active) ?? groups[0]).key
          }
          refreshRevision={refreshRevision}
          onConfigure={onSettings}
        />
      ) : null}

      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">{t("账号详情")}</h2>
            <span className="text-xs text-muted-foreground tabular-nums">{groups.length}</span>
          </div>
          {hasCloudflareSource || hasLocalSource ? (
            <span className="text-xs text-muted-foreground">{sourceSummary}</span>
          ) : null}
        </div>

        <div className="overview-card overflow-hidden rounded-xl">
          <div className="overflow-x-auto">
            <div className="min-w-[740px]">
              <div
                className={cn(
                  groups.length > 1 ? BOARD_GRID_MULTI : BOARD_GRID_SINGLE,
                  "border-b border-border/60 bg-muted/20 px-5 py-2 text-[11px] font-medium text-muted-foreground",
                )}
              >
                <span>{t("账号")}</span>
                <span>{t("存储")}</span>
                <span>Class A</span>
                <span>Class B</span>
                <span>{t("状态")}</span>
                <span />
              </div>
              <div className="divide-y divide-border/50">
                {groups.map((group) => (
                  <AccountRow
                    key={group.key}
                    group={group}
                    bucketCount={bucketCountByGroup.get(group.key) ?? 0}
                    totalAccounts={groups.length}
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
            </div>
          </div>
        </div>
      </section>

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Info className="size-3.5 shrink-0" />
        <span>
          {t(
            "达到免费额度的 {percent}% 时触发预警。点击每个账号右侧的设置图标可自定义额度。",
            { percent: warningPercent },
          )}
        </span>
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
              {t("同一个 Cloudflare 账号下的所有存储桶共享月度免费额度（10 GB 存储、100 万 Class A、1000 万 Class B）；警告线与硬上限在“偏好设置”里配置。")}
            </p>
          </div>
          <div className="space-y-1">
            <h3 className="font-medium">{t("上传策略")}</h3>
            <p className="text-muted-foreground">
              {t("手动选择使用当前连接；余量优先按账号余量选择连接，连接需要先设置默认桶。")}
            </p>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
