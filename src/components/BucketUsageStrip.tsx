import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, FolderOpen, HardDrive } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ErrorBanner } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { BUCKET_USAGE_CACHE as usageCache, subscribeBucketUsage } from "@/lib/bucketUsageCache";
import { KpiValue } from "./KpiValue";
import { formatStorage, formatGBMonths, storageIsKnown } from "@/lib/usage";
import { messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ConnectionQuota, Usage } from "@/types";

const CACHE_TTL_MS = 2 * 60_000;

function cachedUsage(key: string) {
  const cached = usageCache.get(key);
  if (!cached || Date.now() - cached.fetchedAt >= CACHE_TTL_MS) return null;
  const { usage } = cached;
  return usage.periodSource === "unknown" || Date.parse(usage.periodEnd ?? "") > Date.now() ? usage : null;
}

const EN_INT_FORMAT = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return EN_INT_FORMAT.format(value);
}

function formatCompactLimit(value: number): string {
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : Number(m.toFixed(1))}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}K`;
  }
  return EN_INT_FORMAT.format(value);
}

function formatRatioPercent(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 0.1) return "<0.1";
  if (value < 10) return Number(value.toFixed(1)).toString();
  return Math.round(value).toString();
}

export type BucketUsageState = {
  connectionId: string;
  bucket: string;
  usage: Usage | null;
  loading: boolean;
};

type BucketUsageStripProps = {
  connectionId: string;
  bucket: string;
  quota: ConnectionQuota;
  mode: "footer" | "compact" | "expanded";
  className?: string;
  onOpenUsage?: () => void;
  refreshRevision?: number;
  onStateChange?: (state: BucketUsageState) => void;
};

export function BucketUsageStrip(props: BucketUsageStripProps) {
  return <BucketUsage key={JSON.stringify([props.connectionId, props.bucket])} {...props} />;
}

function BucketUsage({
  connectionId,
  bucket,
  quota,
  mode,
  className,
  onOpenUsage,
  refreshRevision = 0,
  onStateChange,
}: BucketUsageStripProps) {
  const { t } = useI18n();
  const cacheKey = `${connectionId}:${bucket}`;

  const [usage, setUsage] = useState<Usage | null>(() => cachedUsage(cacheKey));
  const requestId = useRef(0);
  const refreshing = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (!connectionId || !bucket) return;
      if (!refresh) {
        const cached = cachedUsage(cacheKey);
        if (cached) {
          setUsage(cached);
          setError(null);
          return;
        }
      }
      const request = ++requestId.current;
      refreshing.current = refresh;
      setLoading(true);
      try {
        const res = await api.usage(connectionId, bucket, refresh);
        if (request !== requestId.current) return;
        usageCache.set(cacheKey, { usage: res.usage, fetchedAt: Date.now() });
        setError(null);
        setUsage(res.usage);
      } catch (cause) {
        if (request === requestId.current) setError(messageOf(cause));
      } finally {
        if (request === requestId.current) {
          refreshing.current = false;
          setLoading(false);
        }
      }
    },
    [connectionId, bucket, cacheKey],
  );

  const lastRefreshRef = useRef(refreshRevision);

  useEffect(() => {
    void load(false);
    const unsubscribe = subscribeBucketUsage(cacheKey, (snapshot, refresh) => {
      // Background reads may return a cached snapshot during a manual sync.
      if (refreshing.current && !refresh) return;
      requestId.current++;
      refreshing.current = false;
      setUsage(snapshot);
      setLoading(false);
      setError(null);
    });
    return () => {
      requestId.current++;
      unsubscribe();
    };
  }, [cacheKey, load]);

  useEffect(() => {
    if (refreshRevision === lastRefreshRef.current) return;
    lastRefreshRef.current = refreshRevision;
    void load(true);
  }, [refreshRevision, load]);

  useEffect(() => {
    onStateChange?.({ connectionId, bucket, usage, loading });
  }, [connectionId, bucket, usage, loading, onStateChange]);

  const quotaBytes = Math.max(0, quota.storageGB) * 1_000_000_000;
  // Cloudflare Analytics is account-wide, but its storage feed still contains a
  // snapshot per bucket. Prefer that for the two bucket-scoped cards; Class A/B
  // stay account-wide because the quota is shared and operations such as
  // ListBuckets cannot be attributed to one bucket. Local fallback scans are
  // already bucket-scoped in the top-level fields.
  const bucketSnapshot = usage?.buckets?.find((item) => item.name === bucket);
  const observation = usage?.buckets ? bucketSnapshot : usage && storageIsKnown(usage) ? usage : null;
  const storageLabel = observation ? formatStorage(observation.storageBytes) : "—";
  const bucketObjectCount = observation?.objectCount ?? null;
  const bucketEstimate = observation?.estimatedGBMonths;
  const storageRatio = observation && quotaBytes > 0
    ? Math.min(100, (observation.storageBytes / quotaBytes) * 100) : 0;

  const isLoading = !usage && !error;

  if (mode === "footer" || mode === "compact") {
    if (mode === "compact" && error && !usage) return null;

    const wrapperClass =
      mode === "footer"
        ? cn(
            "flex h-full w-full items-center justify-between gap-3 text-xs text-muted-foreground",
            className,
          )
        : cn(
            "mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/25 px-3.5 py-2 text-xs text-muted-foreground",
            className,
          );

    if (isLoading) {
      return (
        <div
          role="status"
          aria-label={t("正在读取当前桶用量…")}
          className={wrapperClass}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-1.5 w-14 rounded-full" />
            <Skeleton className="h-3 w-10" />
            <Skeleton className="hidden h-3 w-14 sm:inline-block" />
            <Skeleton className="hidden h-3 w-20 md:inline-block" />
            <Skeleton className="hidden h-3 w-20 lg:inline-block" />
          </div>
          {onOpenUsage ? <Skeleton className="h-5 w-24 shrink-0 rounded-md" /> : null}
        </div>
      );
    }

    if (error && !usage) {
      return (
        <div className={wrapperClass}>
          <span className="truncate">{t("暂无用量数据")}</span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
              disabled={loading}
              onClick={() => void load(true)}
            >
              {t("重试")}
            </Button>
            {onOpenUsage ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={onOpenUsage}
              >
                {t("查看用量趋势")}
                <ArrowRight className="size-3" />
              </Button>
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div className={wrapperClass}>
        {usage ? (
          <div
            className={cn(
              "animate-in fade-in-0 duration-200",
              mode === "footer"
                ? "flex min-w-0 items-center gap-x-2.5 overflow-hidden whitespace-nowrap"
                : "flex flex-wrap items-center gap-x-3 gap-y-1",
            )}
          >
            <div className="flex shrink-0 items-center gap-2">
              <span className="font-medium text-foreground tabular-nums">
                {t("当前存储")} {storageLabel}
              </span>
              {quotaBytes > 0 ? (
                <div
                  aria-hidden="true"
                  data-optical-align="icon"
                  className="h-1 w-14 overflow-hidden rounded-full bg-foreground/[0.08]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--accent-storage)] transition-[width] duration-300"
                    style={{ width: `${storageRatio > 0 ? Math.max(4, storageRatio) : 0}%` }}
                  />
                </div>
              ) : null}
              <span className="tabular-nums">/ {quota.storageGB} GB</span>
            </div>
            <span aria-hidden="true" className="shrink-0">
              ·
            </span>
            <span className="shrink-0 tabular-nums">
              {t("{count} 个对象", { count: formatCount(bucketObjectCount) })}
            </span>
            {bucketEstimate != null ? (
              <span className="hidden shrink-0 tabular-nums lg:inline">
                {t("周期估算 {amount}", { amount: formatGBMonths(bucketEstimate) })}
              </span>
            ) : null}
            {usage.classA !== null ? (
              <>
                <span aria-hidden="true" className="hidden shrink-0 sm:inline">
                  ·
                </span>
                <span className="hidden shrink-0 tabular-nums sm:inline">
                  Class A {formatCount(usage.classA)}
                </span>
              </>
            ) : null}
            {usage.classB !== null ? (
              <>
                <span aria-hidden="true" className="hidden shrink-0 md:inline">
                  ·
                </span>
                <span className="hidden shrink-0 tabular-nums md:inline">
                  Class B {formatCount(usage.classB)}
                </span>
              </>
            ) : null}
          </div>
        ) : (
          <span>{t("暂无用量数据")}</span>
        )}

        {onOpenUsage ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-6 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={onOpenUsage}
          >
            {t("查看用量趋势")}
            <ArrowRight className="size-3" />
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && !usage ? (
        <ErrorBanner
          title={t("无法获取存储桶用量")}
          detail={error}
          className="min-h-[116px]"
          action={
            <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load(true)}>
              {t("重试")}
            </Button>
          }
        />
      ) : (
        <div className="overview-card grid divide-y divide-border/60 overflow-hidden sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
          <div className="p-5">
            <div className="flex items-center justify-between gap-2">
              <div data-optical-row="tile" className="flex items-center gap-2 text-xs text-muted-foreground">
                <span
                  data-optical-tile="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-foreground/75 dark:bg-white/[0.06]"
                >
                  <HardDrive className="size-3.5" />
                </span>
                <span className="font-normal">{t("当前存储")}</span>
              </div>
              {!isLoading && observation ? (
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {formatRatioPercent(storageRatio)}%
                </span>
              ) : null}
            </div>
            {isLoading ? (
              <>
                <Skeleton className="mt-3 h-7 w-24" />
                <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
              </>
            ) : (
              <>
                <div className="data-refresh-in mt-3 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
                  <KpiValue value={storageLabel} />
                  <span className="text-xs text-muted-foreground">/ {quota.storageGB} GB</span>
                </div>
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.07]">
                  <div
                    className="h-full rounded-full bg-foreground/70 transition-[width] duration-300"
                    style={{ width: `${storageRatio > 0 ? Math.max(2, storageRatio) : 0}%` }}
                  />
                </div>
              </>
            )}
          </div>

          <div className="p-5">
            <div data-optical-row="tile" className="flex items-center gap-2 text-xs text-muted-foreground">
              <span
                data-optical-tile="true"
                className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-foreground/75 dark:bg-white/[0.06]"
              >
                <FolderOpen className="size-3.5" />
              </span>
              <span className="font-normal">{t("对象数量")}</span>
            </div>
            {isLoading ? (
              <>
                <Skeleton className="mt-3 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-24" />
              </>
            ) : (
              <>
                <KpiValue className="data-refresh-in mt-3" value={usage ? formatCount(bucketObjectCount) : "—"} />
                <p className="mt-2.5 truncate text-xs text-muted-foreground tabular-nums">
                  {bucketEstimate != null
                    ? t("周期估算 {amount}", { amount: formatGBMonths(bucketEstimate) })
                    : t("当前桶内对象总数")}
                </p>
              </>
            )}
          </div>

          <div className="p-5">
            <div data-optical-row="tile" className="flex items-center gap-2 text-xs text-muted-foreground">
              <span
                data-optical-tile="true"
                className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-foreground/75 dark:bg-white/[0.06]"
              >
                <ArrowUpRight className="size-3.5" />
              </span>
              <span className="font-normal">{`${t("账号")} · ${t("本周期 Class A")}`}</span>
            </div>
            {isLoading ? (
              <>
                <Skeleton className="mt-3 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-24" />
              </>
            ) : (
              <>
                <div className="data-refresh-in mt-3 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
                  <KpiValue value={usage ? formatCount(usage.classA) : "—"} />
                  <span className="text-xs text-muted-foreground">
                    / {formatCompactLimit(quota.classA)}
                  </span>
                </div>
                <p className="mt-2.5 text-xs text-muted-foreground tabular-nums">
                  {t("账号限额 {limit}", { limit: formatCompactLimit(quota.classA) })}
                </p>
              </>
            )}
          </div>

          <div className="p-5">
            <div data-optical-row="tile" className="flex items-center gap-2 text-xs text-muted-foreground">
              <span
                data-optical-tile="true"
                className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-foreground/75 dark:bg-white/[0.06]"
              >
                <ArrowDownLeft className="size-3.5" />
              </span>
              <span className="font-normal">{`${t("账号")} · ${t("本周期 Class B")}`}</span>
            </div>
            {isLoading ? (
              <>
                <Skeleton className="mt-3 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-24" />
              </>
            ) : (
              <>
                <div className="data-refresh-in mt-3 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tabular-nums">
                  <KpiValue value={usage ? formatCount(usage.classB) : "—"} />
                  <span className="text-xs text-muted-foreground">
                    / {formatCompactLimit(quota.classB)}
                  </span>
                </div>
                <p className="mt-2.5 text-xs text-muted-foreground tabular-nums">
                  {t("账号限额 {limit}", { limit: formatCompactLimit(quota.classB) })}
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
