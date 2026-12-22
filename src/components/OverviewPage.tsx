import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  Activity,
  ArrowRight,
  Clock,
  Cloud,
  FolderOpen,
  Info,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { ErrorBanner, ErrorState } from "@/components/ui/error-state";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { BucketIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
import { OverviewSkeleton } from "./OverviewSkeleton";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  ACTIVITY_META,
  ACTIVITY_TONE_STYLES,
  activitySourceBucket,
  activityTargetLabel,
} from "@/lib/activityMeta";
import { api } from "@/lib/api";
import {
  getCachedEvents,
  getCachedOverview,
  setCachedEvents,
  setCachedOverview,
} from "@/lib/overviewCache";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { bucketAliasOf, bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import { ConnectionStatusDot } from "@/components/ConnectionStatusDot";
import type {
  ActivityEvent,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
  Overview,
} from "@/types";

const OVERVIEW_DATE_FORMATS = {
  zh: new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }),
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }),
};
function parseDayKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1, 12);
}

const OVERVIEW_NUMBER_FORMATS = {
  zh: new Intl.NumberFormat("zh-CN"),
  en: new Intl.NumberFormat("en"),
};

function formatCompactTime(
  iso: string,
  locale: "zh" | "en",
  t: (key: string) => string,
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 60) return t("刚刚");
  if (diffSec >= 60 && diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return locale === "zh" ? `${mins} 分钟前` : `${mins}m ago`;
  }
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(locale === "zh" ? "zh-CN" : "en", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return t("昨天");
  return (locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en).format(date);
}

export function OverviewPage({
  connections,
  health,
  onOpenBucket,
  onOpenConnection,
  onAddConnection,
  onConfigureAnalytics,
  onViewAllActivity,
  refreshRevision = 0,
  notice,
  issues,
}: {
  connections: ConnectionInfo[];
  health: Record<string, ConnectionHealth>;
  issues?: Record<string, ConnectionIssue>;
  onOpenBucket: (connection: ConnectionInfo, bucket: string) => void;
  onOpenConnection: (connection: ConnectionInfo) => void;
  onAddConnection: () => void;
  onConfigureAnalytics?: (connection: ConnectionInfo) => void;
  onViewAllActivity?: () => void;
  refreshRevision?: number;
  /** Workspace-level guidance rendered right under the page header. */
  notice?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const [overview, setOverview] = useState<Overview | null>(() => getCachedOverview());
  const [events, setEvents] = useState<ActivityEvent[]>(() => getCachedEvents() ?? []);
  const [loading, setLoading] = useState(() => !getCachedOverview());
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [revealEpoch, setRevealEpoch] = useState(0);
  const lastRefreshRevision = useRef(refreshRevision);
  const retriedRef = useRef(false);
  const hadCacheOnMount = useRef(Boolean(getCachedOverview()));
  const [query, setQuery] = useState("");
  const [connectionFilter, setConnectionFilter] = useState("all");

  useEffect(() => {
    if (refreshRevision > lastRefreshRevision.current) {
      lastRefreshRevision.current = refreshRevision;
      retriedRef.current = false;
      setAttempt((value) => value + 1);
    }
  }, [refreshRevision]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    // Overview and recent activity feed the same two-column row. If they land
    // separately, the Recent Operations card grows from its empty state after
    // the rest of the page has painted and the whole row jumps a few pixels.
    // Wait for both requests so the page reveals complete in one commit.
    const eventsRequest = api.activity.list({ limit: 8 }).catch(() => null);
    Promise.all([api.overview(attempt > 0), eventsRequest])
      .then(([data, activity]) => {
        if (cancelled) return;
        setCachedOverview(data);
        setOverview(data);
        if (activity) {
          setCachedEvents(activity.events);
          setEvents(activity.events);
        } else {
          setEvents([]);
        }
        if (attempt > 0) {
          setRevealEpoch((epoch) => epoch + 1);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Analytics is configured but storage came back empty: retry once so the
  // user does not have to press Refresh to see the storage breakdown.
  useEffect(() => {
    if (!overview?.partial || retriedRef.current) return;
    retriedRef.current = true;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      api
        .overview(true)
        .then((fresh) => {
          if (!cancelled) {
            setCachedOverview(fresh);
            setOverview(fresh);
            setRevealEpoch((epoch) => epoch + 1);
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [overview]);

  const buckets = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (overview?.buckets ?? [])
      .filter((bucket) =>
        connectionFilter === "all" ? true : bucket.connectionId === connectionFilter,
      )
      .filter((bucket) => {
        if (!normalized) return true;
        const connection = connections.find((item) => item.id === bucket.connectionId);
        const alias = bucketAliasOf(connection, bucket.name);
        return (
          bucket.name.toLowerCase().includes(normalized) ||
          (alias ? alias.toLowerCase().includes(normalized) : false)
        );
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [overview, query, connectionFilter, connections]);

  const activity = useMemo(() => {
    const map = new Map((overview?.activity ?? []).map((day) => [day.date, day]));
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const days: Array<{
      key: string;
      date: Date;
      classA: number;
      classB: number;
      count: number;
    }> = [];
    for (let offset = 29; offset >= 0; offset -= 1) {
      // Analytics day keys are UTC dates. Build the 30-day window on the same
      // calendar so the sum matches the API 30d totals at every local hour.
      const date = new Date(todayUtc - offset * 86_400_000);
      const key = date.toISOString().slice(0, 10);
      const point = map.get(key);
      const classA = point?.classA ?? 0;
      const classB = point?.classB ?? 0;
      days.push({
        key,
        date: parseDayKey(key),
        classA,
        classB,
        count: classA + classB,
      });
    }
    return days;
  }, [overview]);

  const maxActivity = Math.max(1, ...activity.map((day) => day.count));
  const activityTotal = activity.reduce((sum, day) => sum + day.count, 0);

  const storageBuckets = (overview?.buckets ?? []).filter(
    (bucket) => bucket.storageBytes !== null && bucket.storageBytes > 0,
  );
  // A single bucket is 100% of the tracked storage: the distribution says
  // nothing, so the activity chart takes the full row instead of a card that
  // would only be stretched to match its height.
  const showStorageBreakdown = storageBuckets.length > 1;
  const actions = useMemo(
    () => [...(overview?.actions ?? [])].sort((a, b) => b.requests - a.requests),
    [overview],
  );
  const visibleActions = actions.slice(0, 5);
  const maxAction = Math.max(1, ...actions.map((action) => action.requests));
  const totalRequests = actions.reduce((sum, action) => sum + action.requests, 0);
  const topRequests = visibleActions.reduce((sum, action) => sum + action.requests, 0);
  const otherRequests = Math.max(0, totalRequests - topRequests);
  const otherCount = Math.max(0, actions.length - visibleActions.length);
  const storageSeries = overview?.storage ?? [];
  const storageFirst = storageSeries[0]?.bytes;
  const storageLast = storageSeries[storageSeries.length - 1]?.bytes;
  const storageDelta =
    storageFirst !== undefined && storageLast !== undefined ? storageLast - storageFirst : null;
  const storagePercent =
    storageDelta !== null && storageFirst ? (storageDelta / storageFirst) * 100 : null;
  const objectsSeries = overview?.objects ?? [];
  const objectsFirst = objectsSeries[0]?.objects;
  const objectsLast = objectsSeries[objectsSeries.length - 1]?.objects;
  const objectsDelta =
    objectsFirst !== undefined && objectsLast !== undefined ? objectsLast - objectsFirst : null;
  const totalBucketStorage = (overview?.buckets ?? []).reduce(
    (sum, bucket) => sum + (bucket.storageBytes ?? 0),
    0,
  );
  const dateFormat = locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en;
  const number = locale === "zh" ? OVERVIEW_NUMBER_FORMATS.zh : OVERVIEW_NUMBER_FORMATS.en;

  const bucketsHeightRef = useAnimatedHeight<HTMLDivElement>();
  const noticeHeightRef = useAnimatedHeight<HTMLDivElement>(240);
  const eventsHeightRef = useAnimatedHeight<HTMLDivElement>(260);

  // Scope filters: both states carry a fill. The active chip sits on the page
  // surface in light (a filled secondary in dark) and keeps a hairline border,
  // so it reads as selected without the old dark outline.
  //
  // `font-medium` is shared by both states on purpose: bolding only the active
  // chip changes its text metrics, so the chip the user just clicked (and every
  // chip after it) jumps sideways. Selection is carried by the fill, border and
  // shadow instead, which never touch layout.
  const filterChipClass = (active: boolean) =>
    cn(
      "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-colors",
      active
        ? "border-border bg-background text-foreground shadow-sm dark:bg-secondary"
        : "border-transparent bg-muted/60 text-muted-foreground hover:bg-muted/80 hover:text-foreground",
    );

  return (
    <div className="space-y-5">
      <PageHeader
        metaIcon={<Clock className="size-3.5" />}
        meta={
          overview ? (
            `30d · ${new Date(overview.asOf).toLocaleTimeString(
              locale === "zh" ? "zh-CN" : "en",
              { hour: "2-digit", minute: "2-digit", hour12: false },
            )}`
          ) : (
            <span className="inline-block h-3 w-16 animate-pulse rounded-full bg-muted align-middle" />
          )
        }
      >
        <button
          type="button"
          onClick={() => setAttempt((value) => value + 1)}
          disabled={loading}
          className="btn-toolbar-secondary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5 text-muted-foreground", loading && "animate-spin")} />
          <span>{t("Refresh")}</span>
        </button>
        <button
          type="button"
          onClick={onAddConnection}
          className="btn-toolbar-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors"
        >
          <Plus className="size-3.5" />
          <span>{t("Add connection")}</span>
        </button>
      </PageHeader>

      <div ref={noticeHeightRef}>{notice}</div>

      {loading && !overview ? (
        <OverviewSkeleton />
      ) : error ? (
        <Card className="overview-card">
          <CardContent className="p-0">
            <ErrorState
              title={t("无法加载概览数据")}
              detail={error}
              className="min-h-56"
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  {t("Retry")}
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : overview ? (
        <div
          key={revealEpoch > 0 ? `overview-${revealEpoch}` : "overview-initial"}
          className={
            revealEpoch > 0
              ? "data-refresh-in space-y-6"
              : hadCacheOnMount.current
                ? "space-y-6"
                : "overview-reveal space-y-6"
          }
        >
          {(() => {
            if (notice) return null;
            const failing = overview.connections.filter((item) => Boolean(item.error));
            if (failing.length === 0) return null;
            const firstConn = connections.find((c) => c.id === failing[0]?.id);
            return (
              <ErrorBanner
                title={t("检测到 {count} 个连接异常，部分数据未能加载", { count: failing.length })}
                detail={
                  <>
                    <span className="font-medium text-foreground/85">{failing[0].name}</span>
                    {" · "}
                    {failing[0].error}
                  </>
                }
                action={
                  firstConn ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onOpenConnection(firstConn)}
                    >
                      {t("检查连接")}
                    </Button>
                  ) : null
                }
              />
            );
          })()}

          <div className="bento-card grid grid-cols-2 divide-y divide-border/60 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {[
              {
                label: t("Connections"),
                value: String(overview.connections.length),
                Icon: Cloud,
                tint: "bg-[var(--accent-read-soft)] text-[var(--accent-read)]",
              },
              {
                label: t("Buckets"),
                value: number.format(overview.totals.buckets),
                Icon: BucketIcon,
                tint: "bg-[var(--accent-write-soft)] text-[var(--accent-write)]",
              },
              {
                label: t("Objects"),
                value: overview.totals.objects === null ? "—" : number.format(overview.totals.objects),
                Icon: FolderOpen,
                tint: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
              },
              {
                label: t("Current storage"),
                value: overview.totals.storageBytes === null ? "—" : formatBytes(overview.totals.storageBytes),
                Icon: Upload,
                tint: "bg-[var(--accent-storage-soft)] text-[var(--accent-storage)]",
              },
            ].map(({ label, value, Icon, tint }) => (
              <div key={String(label)} className="min-w-0 px-6 py-5">
                <div data-optical-row="tile" className="flex min-w-0 items-center gap-2">
                  <span
                    data-optical-tile="true"
                    className={cn("flex size-6 shrink-0 items-center justify-center rounded-[7px]", tint)}
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
                </div>
                <p className="font-heading mt-3 truncate text-[22px] font-semibold leading-[1.2] tracking-[-0.025em] tabular-nums">
                  {value}
                </p>
              </div>
            ))}
          </div>

          {!notice &&
          overview.connections.every((item) => !item.error) &&
          connections.length > 0 &&
          overview.totals.accountsWithAnalytics === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/25 px-5 py-3.5 text-xs">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-foreground">
                    {t("尚未配置 Cloudflare API Token")}
                  </p>
                  <p className="text-muted-foreground">
                    {t("配置包含 Account Analytics: Read 权限的 Cloudflare API Token 后，即可查看存储量、对象数与趋势图表。")}
                  </p>
                </div>
              </div>
              {onConfigureAnalytics && connections[0] ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onConfigureAnalytics(connections[0])}
                >
                  {t("配置 API Token")}
                </Button>
              ) : null}
            </div>
          ) : !notice &&
            overview.totals.accountsWithAnalytics > 0 &&
            overview.totals.storageBytes === null &&
            overview.totals.objects === null &&
            overview.connections.every((item) => !item.error) ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/70 bg-muted/25 px-5 py-3.5 text-xs">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-foreground">
                    {t("暂未获取到 Cloudflare R2 统计数据")}
                  </p>
                  <p className="text-muted-foreground">
                    {t("新创建的存储桶或令牌可能需要数分钟生效，或请确认令牌已授予 Account Analytics: Read 权限。")}
                  </p>
                </div>
              </div>
              {onConfigureAnalytics && connections[0] ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onConfigureAnalytics(connections[0])}
                >
                  {t("检查 API Token")}
                </Button>
              ) : null}
            </div>
          ) : null}

          <section className="overview-card overflow-hidden" ref={bucketsHeightRef}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <h2 className="text-[13px] font-semibold text-foreground">{t("Buckets")}</h2>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={connectionFilter === "all"}
                    data-optical-pill="fixed"
                    onClick={() => setConnectionFilter("all")}
                    className={filterChipClass(connectionFilter === "all")}
                  >
                    <span>{t("All connections")}</span>
                    <span className="tabular-nums opacity-65">{overview.buckets.length}</span>
                  </button>

                  {connections.map((connection) => {
                    const row = overview.connections.find((item) => item.id === connection.id);
                    const active = connectionFilter === connection.id;
                    return (
                      <button
                        key={connection.id}
                        type="button"
                        aria-pressed={active}
                        data-optical-pill="fixed"
                        
                        onClick={() =>
                          setConnectionFilter((current) =>
                            current === connection.id ? "all" : connection.id,
                          )
                        }
                        onDoubleClick={() => onOpenConnection(connection)}
                        className={cn(filterChipClass(active), "max-w-44")}
                      >
                        <ConnectionStatusDot
                          health={health[connection.id]}
                          issue={issues?.[connection.id]}
                          className="size-1.5 shrink-0"
                        />
                        <span className="truncate">{connection.name}</span>
                        <span className="shrink-0 tabular-nums opacity-65">
                          {row?.bucketCount ?? 0}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="relative w-full sm:w-48">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-7 w-full pl-8 text-xs"
                  placeholder={t("Search buckets")}
                  aria-label={t("Search buckets")}
                />
              </div>
            </div>

            <div>
              <div className="grid grid-cols-[minmax(0,1.6fr)_84px_104px_20px] items-center gap-3 border-b border-border/60 bg-muted/20 px-5 py-2 text-[11px] font-medium text-muted-foreground sm:grid-cols-[minmax(0,1.6fr)_96px_112px_104px_20px]">
                <span>{t("名称")}</span>
                <span className="text-right">{t("Objects")}</span>
                <span className="text-right">{t("存储")}</span>
                <span className="hidden text-right sm:block">{t("创建于")}</span>
                <span />
              </div>

              {buckets.length === 0 ? (
                <p className="px-5 py-6 text-center text-xs text-muted-foreground">
                  {query ? t("No matching buckets.") : t("No buckets yet.")}
                </p>
              ) : (
                <div className="divide-y divide-border/50">
                  {buckets.slice(0, 12).map((bucket) => {
                    const connection = connections.find((item) => item.id === bucket.connectionId);
                    const alias = bucketAliasOf(connection, bucket.name);
                    const displayName = bucketDisplayName(connection, bucket.name);
                    return (
                      <button
                        key={`${bucket.connectionId}:${bucket.name}`}
                        type="button"
                        
                        className="group grid w-full grid-cols-[minmax(0,1.6fr)_84px_104px_20px] items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-muted/35 sm:grid-cols-[minmax(0,1.6fr)_96px_112px_104px_20px]"
                        onClick={() => connection && onOpenBucket(connection, bucket.name)}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <BucketIcon className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                          <span className="truncate text-sm font-medium text-foreground">
                            {displayName}
                          </span>
                          <span className="hidden truncate text-xs text-muted-foreground/80 md:inline">
                            {alias ? `${bucket.name} · ${bucket.connectionName}` : bucket.connectionName}
                          </span>
                        </span>
                        <span className="truncate text-right text-xs text-muted-foreground tabular-nums">
                          {bucket.objectCount === null ? "—" : number.format(bucket.objectCount)}
                        </span>
                        <span className="truncate text-right text-xs font-medium text-foreground tabular-nums">
                          {bucket.storageBytes === null ? "—" : formatBytes(bucket.storageBytes)}
                        </span>
                        <span className="hidden truncate text-right text-xs text-muted-foreground tabular-nums sm:block">
                          {bucket.creationDate ? formatDate(bucket.creationDate) : "—"}
                        </span>
                        <FolderOpen
                          data-optical-align="icon"
                          className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      </button>
                    );
                  })}
                </div>
              )}

              {buckets.length > 12 ? (
                <div className="border-t border-border/50 px-5 py-2 text-xs text-muted-foreground">
                  +{buckets.length - 12} {t("more buckets")}
                </div>
              ) : null}
            </div>
          </section>

          <div
            className={cn(
              "grid grid-cols-1 items-start gap-5",
              showStorageBreakdown && "lg:grid-cols-2",
            )}
          >
            <Card className="overview-card flex flex-col">
              <CardHeader className="px-6 pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-semibold">{t("Activity")}</CardTitle>
                    <CardDescription className="font-mono text-[11px]">30d · Class A + B</CardDescription>
                  </div>
                  <span className="kpi-pill rounded-full px-2.5 py-1 text-xs font-medium tabular-nums">
                    {number.format(activityTotal)} {t("operations")}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col px-5">
                <ActivityChart activity={activity} maxActivity={maxActivity} />
                <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-4">
                    <span className="flex items-center gap-1.5">
                      <span data-slot="status-dot" className="size-2 rounded-[2px] bg-[var(--brand)]" />
                      Class A
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span data-slot="status-dot" className="size-2 rounded-[2px] bg-[var(--brand-muted)]" />
                      Class B
                    </span>
                  </div>
                  <span className="tabular-nums">
                    {dateFormat.format(activity[0].date)} –{" "}
                    {dateFormat.format(activity[activity.length - 1].date)}
                  </span>
                </div>
                {overview.activity.length === 0 ? <p className="mt-2 text-xs text-muted-foreground">{t("No activity data for this period.")}</p> : null}
              </CardContent>
            </Card>

            {showStorageBreakdown ? (
              <Card className="overview-card flex flex-col justify-between">
                <CardHeader className="px-5 pb-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm font-semibold">{t("Storage by bucket")}</CardTitle>
                      <CardDescription className="text-xs">{t("Storage distribution across buckets")}</CardDescription>
                    </div>
                    <span className="kpi-pill rounded-full px-2.5 py-1 text-xs font-medium tabular-nums">
                      {formatBytes(totalBucketStorage)}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 px-5">
                  {storageBuckets.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">{t("No storage data available.")}</p>
                  ) : (
                    storageBuckets.slice(0, 6).map((bucket) => {
                      const storage = bucket.storageBytes ?? 0;
                      const percent = totalBucketStorage > 0 ? (storage / totalBucketStorage) * 100 : 0;
                      const connection = connections.find((item) => item.id === bucket.connectionId);
                      const displayName = bucketDisplayName(connection, bucket.name);
                      return (
                        <div key={`${bucket.connectionId}:${bucket.name}`}>
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-foreground" >
                              {displayName}
                            </span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">
                              <strong className="font-medium text-foreground">{formatBytes(storage)}</strong>{" "}
                              · {percent.toFixed(1)}%
                            </span>
                          </div>
                          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                            <span className="block h-full rounded-full bg-[var(--brand)] transition-[width] duration-500" style={{ width: `${percent}%` }} />
                          </div>
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="overview-card flex flex-col justify-between">
              <CardHeader className="flex items-start justify-between gap-2 px-5 pb-2">
                <div>
                  <CardTitle className="text-sm font-semibold">{t("存储趋势")}</CardTitle>
                  <CardDescription className="font-mono text-[11px]">30d</CardDescription>
                </div>
                {storageDelta !== null ? (
                  <span className="kpi-pill inline-flex items-baseline gap-1 rounded-full px-2.5 py-1 text-xs font-medium tabular-nums">
                    <span>{storageDelta >= 0 ? "↑" : "↓"}</span>
                    <span>{formatBytes(Math.abs(storageDelta))}</span>
                    {storagePercent !== null ? (
                      <span className="opacity-80">({storageDelta >= 0 ? "+" : ""}{storagePercent.toFixed(1)}%)</span>
                    ) : null}
                  </span>
                ) : null}
              </CardHeader>
              <CardContent className="px-5">
                {storageSeries.length > 1 ? (
                  <>
                    <StorageTrendChart series={storageSeries} />
                    <div className="mt-2.5 flex items-baseline justify-between text-xs text-muted-foreground tabular-nums">
                      <span>{t("30 天前")} <strong className="font-medium text-foreground/85">{formatBytes(storageFirst ?? 0)}</strong></span>
                      <span>{t("现在")} <strong className="font-medium text-foreground/85">{formatBytes(storageLast ?? 0)}</strong></span>
                    </div>
                  </>
                ) : (
                  <p className="flex h-24 items-center justify-center text-xs text-muted-foreground">
                    {t("暂无趋势数据。")}
                  </p>
                )}
              </CardContent>
            </Card>

            <Card className="overview-card flex flex-col justify-between">
              <CardHeader className="flex items-start justify-between gap-2 px-5 pb-2">
                <div>
                  <CardTitle className="text-sm font-semibold">{t("对象数趋势")}</CardTitle>
                  <CardDescription className="font-mono text-[11px]">30d</CardDescription>
                </div>
                {objectsDelta !== null ? (
                  <span className="kpi-pill rounded-full px-2.5 py-1 text-xs font-medium tabular-nums">
                    {objectsDelta >= 0 ? "+" : "−"}
                    {number.format(Math.abs(objectsDelta))}
                  </span>
                ) : null}
              </CardHeader>
              <CardContent className="px-5">
                {objectsSeries.length > 1 ? (
                  <>
                    <ObjectsTrendChart series={objectsSeries} />
                    <div className="mt-2.5 flex items-baseline justify-between text-xs text-muted-foreground tabular-nums">
                      <span>{t("30 天前")} <strong className="font-medium text-foreground/85">{number.format(objectsFirst ?? 0)}</strong></span>
                      <span>{t("现在")} <strong className="font-medium text-foreground/85">{number.format(objectsLast ?? 0)}</strong></span>
                    </div>
                  </>
                ) : (
                  <p className="flex h-24 items-center justify-center text-xs text-muted-foreground">
                    {t("暂无趋势数据。")}
                  </p>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="overview-card flex flex-col">
              <CardHeader className="px-5 pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-semibold">{t("API Requests")}</CardTitle>
                    <CardDescription className="text-xs">{t("Requests by operation · Last 30 days")}</CardDescription>
                  </div>
                  <span className="kpi-pill rounded-full px-2.5 py-0.5 text-[11px] font-medium">{t("Top 5")}</span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3 px-5">
                <div>
                  <p className="text-xs text-muted-foreground">{t("Total requests")}</p>
                  <p className="mt-0.5 text-2xl font-semibold tracking-tight tabular-nums">{number.format(totalRequests)}</p>
                </div>
                {(overview.actions ?? []).length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">{t("No operation data available.")}</p>
                ) : (
                  <div className="flex flex-1 flex-col justify-between gap-2.5">
                  {visibleActions.map((action) => {
                    const percent = totalRequests > 0 ? (action.requests / totalRequests) * 100 : 0;
                    return (
                      <div key={action.action}>
                        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-2 text-xs">
                          <span className="truncate font-mono font-medium text-foreground">{action.action}</span>
                          <span className="tabular-nums text-muted-foreground">{number.format(action.requests)}</span>
                          <span className="w-10 text-right font-medium tabular-nums text-foreground/85">{percent.toFixed(0)}%</span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                          <span className="block h-full rounded-full bg-[var(--brand-muted)]" style={{ width: `${(action.requests / maxAction) * 100}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  {otherRequests > 0 ? (
                    <div>
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-2 text-xs">
                        <span className="truncate font-mono font-medium text-muted-foreground">
                          {t("其他操作 · {count}", { count: otherCount })}
                        </span>
                        <span className="tabular-nums text-muted-foreground">{number.format(otherRequests)}</span>
                        <span className="w-10 text-right font-medium tabular-nums text-muted-foreground">
                          {((otherRequests / totalRequests) * 100).toFixed(0)}%
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full bg-foreground/20"
                          style={{ width: `${Math.min(100, (otherRequests / maxAction) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ) : null}
                  </div>
                )}
                <div className="flex items-baseline justify-between border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  <span>{t("Average per day")}</span>
                  <span className="text-sm font-medium tabular-nums text-foreground">{number.format(Math.round(totalRequests / 30))}</span>
                </div>
              </CardContent>
            </Card>

            <Card className="overview-card flex flex-col">
              <CardHeader className="px-5 pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-semibold">{t("Recent Operations")}</CardTitle>
                    <CardDescription className="text-xs">{t("Recorded by LinkR2")}</CardDescription>
                  </div>
                  {onViewAllActivity ? (
                    <button
                      type="button"
                      onClick={onViewAllActivity}
                      className="group inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                    >
                      <span>{t("查看全部")}</span>
                      <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
                    </button>
                  ) : (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {events.length} {t("recent")}
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col px-5">
                {(() => {
                  const recentEvents = events.slice(0, 7);
                  const failedCount = recentEvents.filter((item) => item.status === "failed").length;
                  return (
                    <>
                      <div ref={eventsHeightRef} className="flex flex-1 flex-col">
                        {recentEvents.length === 0 ? (
                          <div className="flex min-h-[240px] flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
                            <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                              <Activity className="size-4" />
                            </span>
                            <p className="text-sm font-medium text-muted-foreground">{t("暂无操作记录")}</p>
                            <p className="max-w-56 text-xs leading-relaxed text-muted-foreground/80">
                              {t("上传、下载、删除、移动等操作会记录在这里。")}
                            </p>
                          </div>
                        ) : (
                          <div className="divide-y divide-border/50 border-t border-border/60">
                            {recentEvents.map((event) => {
                              const meta = ACTIVITY_META[event.type] ?? ACTIVITY_META.move;
                              const tone = ACTIVITY_TONE_STYLES[meta.tone];
                              const targetLabel = activityTargetLabel(event, t);
                              const sourceBucket = activitySourceBucket(event);
                              const bucketLabel = sourceBucket
                                ? `${sourceBucket} → ${event.bucket}`
                                : event.bucket;
                              const isFailed = event.status === "failed";
                              return (
                                <div
                                  key={event.id}
                                  className="-mx-2 grid h-11 grid-cols-[76px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-lg px-2 transition-colors hover:bg-muted/35"
                                >
                                  <span className="flex min-w-0 items-center">
                                    <span
                                      data-optical-pill="compact"
                                      className={cn(
                                        "inline-flex max-w-full items-center truncate rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight",
                                        tone.badgeClass,
                                      )}
                                    >
                                      {t(meta.label)}
                                    </span>
                                  </span>
                                  <MiddleTruncate
                                    text={targetLabel}
                                    className="text-[13px] font-medium text-foreground"
                                  />
                                  <span className="flex shrink-0 items-center justify-end gap-2.5">
                                    {isFailed ? (
                                      <span
                                        data-optical-pill="compact"
                                        className="inline-flex items-center rounded-[5px] border border-destructive/20 bg-destructive/10 px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-destructive"
                                      >
                                        {t("失败")}
                                      </span>
                                    ) : (
                                      <span
                                        
                                        className="hidden max-w-24 truncate rounded-[5px] bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] leading-tight text-muted-foreground sm:inline-flex"
                                      >
                                        {bucketLabel}
                                      </span>
                                    )}
                                    <time
                                      dateTime={event.at}
                                      
                                      className="min-w-[44px] text-right font-mono text-[11px] text-muted-foreground/75 tabular-nums"
                                    >
                                      {formatCompactTime(event.at, locale, t)}
                                    </time>
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      {recentEvents.length > 0 ? (
                        <div className="mt-auto flex items-baseline justify-between border-t border-border/60 pt-3 text-xs text-muted-foreground select-none">
                          <span>{t("最近 {count} 条操作", { count: recentEvents.length })}</span>
                          {failedCount > 0 ? (
                            <span className="font-medium text-destructive tabular-nums">
                              {t("{count} 条失败", { count: failedCount })}
                            </span>
                          ) : (
                            <span className="font-mono text-xs text-muted-foreground/85">
                              {t("全部成功")}
                            </span>
                          )}
                        </div>
                      ) : null}
                    </>
                  );
                })()}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}


type ChartHover = {
  index: number;
  x: number;
  y: number;
  /** Horizontal center of the hovered column, in percent of the chart width. */
  centerX: number;
};

/** Pointer coordinates stay local to the chart, so hovering cannot rerender the page. */
function useChartHover(count: number) {
  const [hover, setHover] = useState<ChartHover | null>(null);
  return {
    hover,
    handlers: {
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || count <= 0) return;
        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const index = Math.min(count - 1, Math.round(ratio * (count - 1)));
        // Bar columns are inset by the chart padding and separated by gaps, so
        // use the real column center for the guide line rather than the cursor x.
        const column = event.currentTarget.querySelector<HTMLElement>(
          `[data-chart-index="${index}"]`,
        );
        const columnRect = column?.getBoundingClientRect();
        setHover({
          index,
          x: ratio * 100,
          y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) * 100,
          centerX: columnRect
            ? ((columnRect.left + columnRect.width / 2 - rect.left) / rect.width) * 100
            : ratio * 100,
        });
      },
      onPointerLeave: () => setHover(null),
    },
  };
}

/**
 * Same cursor-following tooltip geometry as the Usage metrics chart: the
 * tooltip is positioned at the pointer in percentages and flips to the other
 * side near the right or bottom edge instead of snapping between data points.
 */
function ChartTooltip({ hover, children }: { hover: ChartHover; children: ReactNode }) {
  return (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-20 rounded-md bg-foreground px-2 py-1 text-xs leading-none whitespace-nowrap text-background tabular-nums shadow-sm"
      style={{
        left: `${hover.x}%`,
        top: `${hover.y}%`,
        transform: `translate(${hover.x > 68 ? "calc(-100% - 12px)" : "12px"}, ${hover.y > 68 ? "calc(-100% - 12px)" : "12px"})`,
      }}
    >
      {children}
    </div>
  );
}

function ActivityChart({
  activity,
  maxActivity,
}: {
  activity: Array<{
    key: string;
    date: Date;
    classA: number;
    classB: number;
    count: number;
  }>;
  maxActivity: number;
}) {
  const { t, locale } = useI18n();
  const dateFormat = locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en;
  const number = locale === "zh" ? OVERVIEW_NUMBER_FORMATS.zh : OVERVIEW_NUMBER_FORMATS.en;
  const { hover, handlers } = useChartHover(activity.length);
  const hoveredDay = hover ? activity[hover.index] : null;

  return (
    <div className="overview-chart-surface relative flex flex-col justify-end" {...handlers}>
      <div className="chart-hatch flex h-40 items-end gap-[3px] rounded-xl px-2 pt-3 pb-1">
        {activity.map((day, index) => {
          const height =
            day.count === 0 ? 0 : Math.max(4, (day.count / maxActivity) * 100);
          const classAShare = day.count > 0 ? (day.classA / day.count) * 100 : 0;
          return (
            <div
              key={day.key}
              data-chart-index={index}
              className={cn(
                "relative flex h-full min-w-0 flex-1 flex-col justify-end transition-opacity duration-150 ease-[var(--ease-out)]",
                hover && hover.index !== index ? "opacity-55" : "opacity-100",
              )}
              aria-label={`${dateFormat.format(day.date)} · ${number.format(day.count)} ${t("operations")} · Class A ${number.format(day.classA)} · Class B ${number.format(day.classB)}`}
            >
              {day.count === 0 ? (
                <span className="h-[3px] w-full rounded-[1px] bg-muted" />
              ) : (
                <span
                  className="relative block w-full overflow-hidden rounded-[2px]"
                  style={{ height: `${height}%` }}
                >
                  <span
                    className="absolute inset-x-0 bottom-0 w-full bg-[var(--brand)]"
                    style={{ height: `${classAShare}%` }}
                  />
                  <span
                    className="absolute inset-x-0 top-0 w-full bg-[var(--brand-muted)]"
                    style={{ height: `${100 - classAShare}%` }}
                  />
                </span>
              )}
            </div>
          );
        })}
      </div>
      {hover && hoveredDay ? (
        <>
          <span
            className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-foreground/20"
            style={{ left: `${hover.centerX}%` }}
          />
          <ChartTooltip hover={hover}>
            <span className="inline-flex items-center gap-1.5">
              <span className="opacity-70">{dateFormat.format(hoveredDay.date)}</span>
              <span className="font-medium">{number.format(hoveredDay.count)}</span>
            </span>
          </ChartTooltip>
        </>
      ) : null}
    </div>
  );
}

function StorageTrendChart({ series }: { series: NonNullable<Overview["storage"]> }) {
  const { locale } = useI18n();
  const dateFormat = locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en;
  const { hover, handlers } = useChartHover(series.length);
  const width = 600;
  const height = 120;
  const pad = 6;
  const max = Math.max(...series.map((point) => point.bytes));
  const min = Math.min(...series.map((point) => point.bytes));
  const span = Math.max(1, max - min);
  const step = width / Math.max(1, series.length - 1);
  const yAt = (bytes: number) =>
    height - pad - ((bytes - min) / span) * (height - pad * 2);
  const coords = series.map(
    (point, index) => `${(index * step).toFixed(2)},${yAt(point.bytes).toFixed(2)}`,
  );
  const line = `M${coords.join(" L")}`;
  const hovered = hover ? series[hover.index] : null;
  const hoverLeft = hover ? (hover.index / Math.max(1, series.length - 1)) * 100 : 0;

  return (
    <div className="overview-chart-surface relative" {...handlers}>
      <svg
        viewBox="0 0 600 120"
        preserveAspectRatio="none"
        className="h-24 w-full"
        shapeRendering="geometricPrecision"
        aria-hidden
      >
        <defs>
          <linearGradient id="overview-storage-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line} L${width},${height} L0,${height} Z`} fill="url(#overview-storage-gradient)" />
        <path
          d={line}
          fill="none"
          stroke="var(--brand)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      {hover && hovered ? (
        <>
          <span
            className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-[var(--brand)]/35"
            style={{ left: `${hoverLeft}%` }}
          />
          <span
            className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--brand)] ring-2 ring-[var(--card)]"
            style={{ left: `${hoverLeft}%`, top: `${(yAt(hovered.bytes) / height) * 100}%` }}
          />
          <ChartTooltip hover={hover}>
            {dateFormat.format(parseDayKey(hovered.date))} · {formatBytes(hovered.bytes)}
          </ChartTooltip>
        </>
      ) : null}
      <ul className="sr-only">
        {series.map((point) => (
          <li key={point.date}>
            {dateFormat.format(parseDayKey(point.date))} · {formatBytes(point.bytes)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ObjectsTrendChart({ series }: { series: NonNullable<Overview["objects"]> }) {
  const { locale } = useI18n();
  const dateFormat = locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en;
  const number = locale === "zh" ? OVERVIEW_NUMBER_FORMATS.zh : OVERVIEW_NUMBER_FORMATS.en;
  const { hover, handlers } = useChartHover(series.length);
  const maxObjects = Math.max(1, ...series.map((point) => point.objects));
  const hovered = hover ? series[hover.index] : null;

  return (
    <div className="overview-chart-surface relative" {...handlers}>
      <div className="chart-hatch flex h-24 items-end gap-[3px] rounded-xl px-2 pt-2 pb-1">
        {series.map((point, index) => (
          <div
            key={point.date}
            data-chart-index={index}
            className="relative flex h-full min-w-0 flex-1 items-end"
            aria-label={`${dateFormat.format(parseDayKey(point.date))} · ${number.format(point.objects)}`}
          >
            <span
              className={cn(
                "block w-full rounded-[2px] transition-[background-color] duration-150",
                hover && hover.index === index ? "bg-[var(--brand)]" : "bg-[var(--brand-muted)]",
              )}
              style={{ height: `${Math.max(4, (point.objects / maxObjects) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      {hover && hovered ? (
        <>
          <span
            className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-foreground/20"
            style={{ left: `${hover.centerX}%` }}
          />
          <ChartTooltip hover={hover}>
            {dateFormat.format(parseDayKey(hovered.date))} · {number.format(hovered.objects)}
          </ChartTooltip>
        </>
      ) : null}
    </div>
  );
}
