import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CircleAlert,
  Copy,
  HardDrive,
  Info,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";

import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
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
  helpOpen?: boolean;
  onHelpOpenChange?: (open: boolean) => void;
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
): { label: string; dotClass: string; textClass: string } {
  if (tone === "hard") {
    return {
      label: t("达到上限"),
      dotClass: "bg-destructive",
      textClass: "text-destructive",
    };
  }
  if (tone === "warning") {
    return {
      label: t("注意"),
      dotClass: "bg-amber-500",
      textClass: "text-amber-600 dark:text-amber-400",
    };
  }
  if (tone === "ok") {
    return {
      label: t("正常"),
      dotClass: "bg-emerald-500",
      textClass: "text-emerald-600 dark:text-emerald-400",
    };
  }
  return {
    label: t("待同步"),
    dotClass: "bg-muted-foreground/50",
    textClass: "text-muted-foreground",
  };
}

const ZH_COUNT_FORMAT = new Intl.NumberFormat("zh-CN");

function formatCount(value: number): string {
  return ZH_COUNT_FORMAT.format(value);
}

function formatUsagePercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 0.1) return "<0.1";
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

function accountTitle(
  group: AccountGroup,
  t: (source: string, vars?: Record<string, string | number>) => string,
): string {
  const first = group.connections[0];
  const label = first.accountLabel?.trim();
  if (label) return label;
  return group.connections.length === 1
    ? first.name
    : t("{count} 个连接", { count: group.connections.length });
}

function collectAccountBuckets(
  group: AccountGroup,
  bucketsByConnection: Record<string, string[]>,
): string[] {
  const seen = new Set<string>();
  for (const connection of group.connections) {
    if (connection.bucket) seen.add(connection.bucket);
    for (const name of bucketsByConnection[connection.id] ?? []) {
      if (name) seen.add(name);
    }
  }
  return [...seen];
}

/// Shared column template so the header and every row stay in one grid.
/// Every column track MUST have a deterministic width (never `auto`), because
/// the header and each row are independent grid containers.
const BOARD_GRID_SINGLE =
  "grid grid-cols-[minmax(200px,1.55fr)_minmax(125px,1fr)_minmax(110px,1fr)_minmax(110px,1fr)_104px_64px] items-center gap-x-6";
const BOARD_GRID_MULTI =
  "grid grid-cols-[minmax(200px,1.55fr)_minmax(125px,1fr)_minmax(110px,1fr)_minmax(110px,1fr)_104px_124px] items-center gap-x-6";

function SummaryKpiCard({
  icon,
  label,
  used,
  limit,
  percent,
  tone,
  loading,
}: {
  icon: ReactNode;
  label: string;
  used: string;
  limit: string;
  percent: number;
  tone: AccountTone;
  loading: boolean;
}) {
  const { t } = useI18n();
  const badge = toneMeta(tone, t);
  const filled = percent <= 0 ? 0 : Math.max(percent, 2.5);
  const showStatus = tone === "warning" || tone === "hard";
  const fillClass =
    tone === "hard"
      ? "bg-destructive"
      : tone === "warning"
        ? "bg-amber-500"
        : "bg-foreground/70";
  const alertPillClass =
    tone === "hard"
      ? "bg-destructive/12 text-destructive"
      : "bg-amber-500/12 text-amber-700 dark:text-amber-400";

  return (
    <Card className="overview-card py-0">
      <CardContent className="p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] bg-foreground/[0.05] text-foreground/75 dark:bg-white/[0.06]">
              {icon}
            </span>
            <span className="truncate text-xs font-medium text-muted-foreground">
              {label}
            </span>
          </div>
          {loading ? (
            <Skeleton className="h-5 w-11 rounded-full" />
          ) : showStatus ? (
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums",
                alertPillClass,
              )}
            >
              <span>{badge.label}</span>
              <span>{formatUsagePercent(percent)}%</span>
            </span>
          ) : (
            <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
              {formatUsagePercent(percent)}%
            </span>
          )}
        </div>

        <div className="mt-4 flex items-baseline gap-1.5 tabular-nums">
          {loading ? (
            <Skeleton className="h-7 w-28" />
          ) : (
            <>
              <span className="font-heading text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] text-foreground">
                {used}
              </span>
              <span className="text-xs text-muted-foreground">/ {limit}</span>
            </>
          )}
        </div>

        <div className="relative mt-3.5 h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.07]">
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-[cubic-bezier(0.65,0,0.2,1)]",
              fillClass,
            )}
            style={{ width: `${loading ? 0 : Math.min(100, filled)}%` }}
          />
        </div>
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
  const filled = percent <= 0 ? 0 : Math.max(percent, 2);
  const fillClass =
    percent >= hardPercent
      ? "bg-destructive"
      : percent >= warningPercent
        ? "bg-amber-500"
        : "bg-foreground/70";
  return (
    <div className="min-w-0">
      <div className="flex h-5 items-baseline gap-1 text-[13px] tabular-nums">
        {loading ? (
          <Skeleton className="h-4 w-24 self-center" />
        ) : (
          <>
            <span className="truncate font-medium text-foreground">{used}</span>
            <span className="truncate text-[11px] text-muted-foreground">/ {limit}</span>
          </>
        )}
      </div>
      <div className="relative mt-2 h-1 overflow-hidden rounded-full bg-foreground/[0.06]">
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
  onSettings,
  onEditConnection,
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
  onSettings: (connection: ConnectionInfo) => void;
  onEditConnection?: (connection: ConnectionInfo) => void;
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
      <div className={cn(boardGrid, "px-5 py-3.5")}>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              title={group.key}
              className="min-w-0 truncate text-[13px] font-medium tracking-tight text-foreground"
            >
              {accountTitle(group, t)}
            </span>
            {recommended ? (
              <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                {t("推荐")}
              </span>
            ) : null}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="shrink-0 tabular-nums">
              {t(bucketCount === 1 ? "{count} bucket" : "{count} buckets", { count: bucketCount })}
            </span>
            <span aria-hidden="true" className="shrink-0">·</span>
            <span className="truncate font-mono text-[10.5px] opacity-80">
              {maskAccount(group.key)}
            </span>
            {totalAccounts > 1 && activeConnection ? (
              <>
                <span aria-hidden="true" className="shrink-0">·</span>
                <span className="shrink-0 text-foreground/75">{t("当前使用")}</span>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void copyAccount()}
              className="ml-0.5 shrink-0 cursor-pointer opacity-0 transition-opacity hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100"
              aria-label={t("复制账号 ID")}
              title={t("复制账号 ID")}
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

        <div className="flex items-center justify-end gap-0.5">
          {!activeConnection && totalAccounts > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onUse(target)}
            >
              {t("切换")}
            </Button>
          ) : null}
          {onEditConnection ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-7 text-muted-foreground hover:text-foreground"
                  aria-label={t("编辑连接")}
                  onClick={() => onEditConnection(settingsTarget)}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("编辑连接")}</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label={t("额度与 Analytics 设置")}
                onClick={() => onSettings(settingsTarget)}
              >
                <SlidersHorizontal className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("额度与 Analytics 设置")}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none",
          usageNote ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          {usageNote ? (
            <p className="px-5 pb-3.5 text-xs text-muted-foreground">{usageNote}</p>
          ) : null}
        </div>
      </div>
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
  helpOpen: controlledHelpOpen,
  onHelpOpenChange,
}: UsageCenterProps) {
  const { t } = useI18n();
  const [internalHelpOpen, setInternalHelpOpen] = useState(false);
  const helpOpen = controlledHelpOpen ?? internalHelpOpen;
  const setHelpOpen = onHelpOpenChange ?? setInternalHelpOpen;
  const [metricsAccountKey, setMetricsAccountKey] = useState<string>("");
  const [syncRevision, setSyncRevision] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() =>
    Object.keys(usages).length > 0 ? Date.now() : null,
  );
  const [kpiRevealEpoch, setKpiRevealEpoch] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const wasLoading = useRef(loading);
  const alertHeightRef = useAnimatedHeight<HTMLDivElement>(240);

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

    return [...map.entries()].map(([key, items]) => ({
      key,
      connections: items,
      usage: combineAccountUsage(items, usages, activeConnectionId, activeBucket),
      error: items.map((connection) => errors[connection.id]).find(Boolean),
      quota: items[0].quota,
      active: items.some((connection) => connection.id === activeConnectionId),
    }));
  }, [connections, usages, errors, activeConnectionId, activeBucket]);

  const bucketListByGroup = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const group of groups) {
      map.set(group.key, collectAccountBuckets(group, bucketsByConnection));
    }
    return map;
  }, [groups, bucketsByConnection]);

  const bucketCountByGroup = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of groups) {
      const discovered = bucketListByGroup.get(group.key)?.length ?? 0;
      counts.set(group.key, discovered > 0 ? discovered : (group.usage?.bucketCount ?? 0));
    }
    return counts;
  }, [groups, bucketListByGroup]);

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

  const recommended = groups
    .filter((group) => group.usage)
    .filter((group) => group.connections.some((connection) => connection.bucket))
    .filter((group) => groupRatio(group) < 100)
    .sort((left, right) => groupRatio(left) - groupRatio(right))[0];

  const metricsGroup =
    groups.find((group) => group.key === metricsAccountKey) ??
    groups.find((group) => group.active) ??
    groups[0];
  const metricsConnection = metricsGroup
    ? (metricsGroup.connections.find((c) => c.hasAnalyticsToken) ??
      metricsGroup.connections.find((c) => c.id === activeConnectionId) ??
      metricsGroup.connections[0])
    : null;
  const metricsBuckets = metricsGroup
    ? (bucketListByGroup.get(metricsGroup.key) ?? [])
    : [];

  function handleSyncAll() {
    onSync();
    setSyncRevision((n) => n + 1);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        metaIcon={<Activity className="size-3.5" />}
        meta={`${t(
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
        <Select
          value={strategy}
          onValueChange={(value) => onStrategyChange(value as RoutingStrategy)}
        >
          <SelectTrigger
            size="sm"
            className="btn-toolbar-secondary h-8 w-36 rounded-lg py-0 text-xs"
            aria-label={t("上传策略")}
            title={t("上传策略")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">{t("手动指定")}</SelectItem>
            <SelectItem value="headroom">{t("余量优先")}</SelectItem>
          </SelectContent>
        </Select>
        <button
          type="button"
          onClick={handleSyncAll}
          disabled={loading}
          aria-busy={loading}
          aria-label={t(loading ? "同步中…" : "全部同步")}
          className="btn-toolbar-primary relative inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50"
        >
          <span
            className={cn(
              "inline-flex items-center gap-1.5 transition-opacity duration-[var(--duration-xs)]",
              loading && "opacity-0",
            )}
          >
            <RefreshCw className="size-3.5" />
            <span>{t("全部同步")}</span>
          </span>
          {loading ? (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <RefreshCw className="size-3.5 animate-spin" />
            </span>
          ) : null}
        </button>
      </PageHeader>

      <div ref={alertHeightRef}>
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
      </div>

      <div
        key={kpiRevealEpoch > 0 ? `kpi-${kpiRevealEpoch}` : "kpi-initial"}
        className={cn("grid gap-5 md:grid-cols-3", kpiRevealEpoch > 0 && "data-refresh-in")}
      >
        <SummaryKpiCard
          icon={<HardDrive className="size-3.5" />}
          label={t("存储")}
          used={storageKnown ? formatBytes(totalStorage) : "—"}
          limit={`${totalStorageGB} GB`}
          percent={totalStoragePercent}
          tone={storageTone}
          loading={Boolean(loading && !storageKnown)}
        />
        <SummaryKpiCard
          icon={<ArrowUpRight className="size-3.5" />}
          label={t("Class A · 写入")}
          used={classAKnown ? formatCount(totalClassA) : "—"}
          limit={formatCompactLimit(totalClassALimit)}
          percent={totalClassAPercent}
          tone={classATone}
          loading={Boolean(loading && !classAKnown)}
        />
        <SummaryKpiCard
          icon={<ArrowDownLeft className="size-3.5" />}
          label={t("Class B · 读取")}
          used={classBKnown ? formatCount(totalClassB) : "—"}
          limit={formatCompactLimit(totalClassBLimit)}
          percent={totalClassBPercent}
          tone={classBTone}
          loading={Boolean(loading && !classBKnown)}
        />
      </div>

      {metricsGroup && metricsConnection ? (
        <UsageMetricsPanel
          connectionId={metricsConnection.id}
          buckets={metricsBuckets}
          quotaStorage={metricsGroup.quota.storageGB * 1_000_000_000}
          refreshRevision={refreshRevision + syncRevision}
          onConfigure={() => onSettings(metricsConnection)}
          accountSelector={
            groups.length > 1 ? (
              <Select
                value={metricsGroup.key}
                onValueChange={setMetricsAccountKey}
              >
                <SelectTrigger
                  size="sm"
                  className="h-7 w-36 py-0 text-xs"
                  aria-label={t("账号")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groups.map((group) => (
                    <SelectItem key={group.key} value={group.key}>
                      {accountTitle(group, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : undefined
          }
        />
      ) : null}

      <section className="overview-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <h2 className="text-[13px] font-semibold text-foreground">{t("账号详情")}</h2>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
              {groups.length}
            </span>
          </div>
          {hasCloudflareSource || hasLocalSource ? (
            <span className="text-[11px] text-muted-foreground">{sourceSummary}</span>
          ) : null}
        </div>

        <div>
          <div className="overflow-x-auto">
            <div className="min-w-[740px]">
              <div
                className={cn(
                  groups.length > 1 ? BOARD_GRID_MULTI : BOARD_GRID_SINGLE,
                  "border-b border-border/60 bg-muted/20 px-5 py-2 text-[11px] font-medium text-muted-foreground",
                )}
              >
                <span>{t("名称")}</span>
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
                    onSettings={onSettings}
                    onEditConnection={onEditConnection}
                    onUse={onUse}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-border/50 bg-muted/15 px-5 py-2.5 text-[11px] text-muted-foreground">
          <Info className="size-3.5 shrink-0 opacity-75" />
          <span>
            {t(
              "达到免费额度的 {percent}% 时触发预警。点击每个账号右侧的设置图标可自定义额度。",
              { percent: warningPercent },
            )}
          </span>
        </div>
      </section>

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
