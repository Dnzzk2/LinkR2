import { useCallback, useEffect, useState } from "react";
import { ArrowRight, RefreshCw, Settings2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ConnectionQuota, Usage } from "@/types";

const CACHE_TTL_MS = 2 * 60_000;
const usageCache = new Map<string, { usage: Usage; fetchedAt: number }>();

export function clearBucketUsageCache(): void {
  usageCache.clear();
}

function formatCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en", { maximumFractionDigits: 0 }).format(value);
}

type BucketUsageStripProps = {
  connectionId: string;
  bucket: string;
  quota: ConnectionQuota;
  mode: "footer" | "compact" | "expanded";
  className?: string;
  onOpenUsage?: () => void;
  onConfigure?: () => void;
};

export function BucketUsageStrip({
  connectionId,
  bucket,
  quota,
  mode,
  className,
  onOpenUsage,
  onConfigure,
}: BucketUsageStripProps) {
  const { t } = useI18n();
  const cacheKey = `${connectionId}:${bucket}`;

  const [usage, setUsage] = useState<Usage | null>(() => {
    const cached = usageCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.usage;
    }
    return null;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (!connectionId || !bucket) return;
      if (!refresh) {
        const cached = usageCache.get(cacheKey);
        if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
          setUsage(cached.usage);
          setError(null);
          return;
        }
      }
      setLoading(true);
      setError(null);
      try {
        const res = await api.usage(connectionId, bucket, refresh);
        usageCache.set(cacheKey, { usage: res.usage, fetchedAt: Date.now() });
        setUsage(res.usage);
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setLoading(false);
      }
    },
    [connectionId, bucket, cacheKey],
  );

  useEffect(() => {
    const cached = usageCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      setUsage(cached.usage);
      setError(null);
      return;
    }
    setUsage(null);
    void load(false);
  }, [cacheKey, load]);

  const quotaBytes = Math.max(0, quota.storageGB) * 1024 * 1024 * 1024;
  const storageRatio =
    usage && quotaBytes > 0 ? Math.min(100, (usage.storageBytes / quotaBytes) * 100) : 0;

  const isLoading = loading || (!usage && !error);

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
          {onOpenUsage ? <Skeleton className="h-5 w-20 shrink-0 rounded-md" /> : null}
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
                {formatBytes(usage.storageBytes)}
              </span>
              {quotaBytes > 0 ? (
                <div
                  aria-hidden="true"
                  className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-foreground/65 transition-[width] duration-300"
                    style={{ width: `${Math.max(2, storageRatio)}%` }}
                  />
                </div>
              ) : null}
              <span className="tabular-nums">/ {quota.storageGB} GB</span>
            </div>
            <span aria-hidden="true" className="shrink-0">
              ·
            </span>
            <span className="shrink-0 tabular-nums">
              {t("{count} 个对象", { count: formatCount(usage.objectCount) })}
            </span>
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
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {usage?.source === "cloudflare"
            ? t("数据来源：Cloudflare Analytics（按月统计）")
            : t("数据来源：本地扫描与操作账本")}
        </span>
        <div className="flex items-center gap-0.5">
          {onConfigure ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground hover:text-foreground"
              aria-label={t("额度与 Analytics 设置")}
              title={t("额度与 Analytics 设置")}
              onClick={onConfigure}
            >
              <Settings2 className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-foreground"
            aria-label={t("刷新用量")}
            title={t("刷新用量")}
            onClick={() => void load(true)}
            disabled={loading}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {error && !usage ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void load(true)}>
            {t("重试")}
          </Button>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-border/75 bg-card p-4">
            <p className="text-xs text-muted-foreground">{t("当前存储")}</p>
            {isLoading ? (
              <>
                <Skeleton className="mt-2 h-7 w-24" />
                <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
                <Skeleton className="mt-2 h-3 w-28" />
              </>
            ) : (
              <>
                <p className="mt-1.5 text-2xl font-medium tracking-tight tabular-nums">
                  {usage ? formatBytes(usage.storageBytes) : "—"}
                </p>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-foreground/75 transition-[width] duration-300"
                    style={{ width: `${storageRatio}%` }}
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground tabular-nums">
                  {t("配额 {limit} GB（{pct}%）", {
                    limit: quota.storageGB,
                    pct: storageRatio.toFixed(1),
                  })}
                </p>
              </>
            )}
          </div>

          <div className="rounded-xl border border-border/75 bg-card p-4">
            <p className="text-xs text-muted-foreground">{t("对象数量")}</p>
            {isLoading ? (
              <>
                <Skeleton className="mt-2 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-28" />
              </>
            ) : (
              <>
                <p className="mt-1.5 text-2xl font-medium tracking-tight tabular-nums">
                  {usage ? formatCount(usage.objectCount) : "—"}
                </p>
                <p className="mt-2 text-[11px] text-muted-foreground tabular-nums">
                  {usage?.averageStorageBytes !== undefined
                    ? t("本月计费均值 {avg}", { avg: formatBytes(usage.averageStorageBytes) })
                    : t("当前桶内对象总数")}
                </p>
              </>
            )}
          </div>

          <div className="rounded-xl border border-border/75 bg-card p-4">
            <p className="text-xs text-muted-foreground">{t("本月 Class A")}</p>
            {isLoading ? (
              <>
                <Skeleton className="mt-2 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-28" />
              </>
            ) : (
              <>
                <p className="mt-1.5 text-2xl font-medium tracking-tight tabular-nums">
                  {usage ? formatCount(usage.classA) : "—"}
                </p>
                <p className="mt-2 text-[11px] text-muted-foreground tabular-nums">
                  {t("账号限额 {limit}", { limit: formatCount(quota.classA) })}
                </p>
              </>
            )}
          </div>

          <div className="rounded-xl border border-border/75 bg-card p-4">
            <p className="text-xs text-muted-foreground">{t("本月 Class B")}</p>
            {isLoading ? (
              <>
                <Skeleton className="mt-2 h-7 w-20" />
                <Skeleton className="mt-3 h-3 w-28" />
              </>
            ) : (
              <>
                <p className="mt-1.5 text-2xl font-medium tracking-tight tabular-nums">
                  {usage ? formatCount(usage.classB) : "—"}
                </p>
                <p className="mt-2 text-[11px] text-muted-foreground tabular-nums">
                  {t("账号限额 {limit}", { limit: formatCount(quota.classB) })}
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
