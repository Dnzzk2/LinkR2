import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Archive,
  CircleAlert,
  Cloud,
  Copy,
  FolderOpen,
  FolderPlus,
  Info,
  Move,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Download,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { BucketIcon } from "./Icons";
import { PageHeader } from "./PageHeader";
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
import { useDelayedFlag } from "@/lib/useDelayedFlag";
import { ConnectionStatusDot } from "@/components/ConnectionStatusDot";
import type { ConnectionTone } from "@/lib/connectionStatus";
import { CONNECTION_TONE_LABEL, connectionTone } from "@/lib/connectionStatus";
import type {
  ActivityEvent,
  ActivityType,
  ConnectionHealth,
  ConnectionInfo,
  ConnectionIssue,
  Overview,
} from "@/types";

const ACTIVITY_META: Record<
  ActivityType,
  {
    label: string;
    Icon: typeof Upload;
  }
> = {
  upload: {
    label: "上传",
    Icon: Upload,
  },
  download: {
    label: "下载",
    Icon: Download,
  },
  archive: {
    label: "打包下载",
    Icon: Archive,
  },
  delete: {
    label: "删除",
    Icon: Trash2,
  },
  mkdir: {
    label: "新建文件夹",
    Icon: FolderPlus,
  },
  rename: {
    label: "重命名",
    Icon: Pencil,
  },
  copy: {
    label: "复制",
    Icon: Copy,
  },
  move: {
    label: "移动",
    Icon: Move,
  },
};

const OVERVIEW_DATE_FORMATS = {
  zh: new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }),
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }),
};
const OVERVIEW_NUMBER_FORMATS = {
  zh: new Intl.NumberFormat("zh-CN"),
  en: new Intl.NumberFormat("en"),
};

function statusLabel(tone: ConnectionTone, t: (key: string) => string): string {
  return t(CONNECTION_TONE_LABEL[tone]);
}

export function OverviewPage({
  connections,
  health,
  onOpenBucket,
  onOpenConnection,
  onAddConnection,
  onConfigureAnalytics,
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
  const showSkeleton = useDelayedFlag(loading && !overview, 140, 260);
  const [query, setQuery] = useState("");
  const [connectionFilter, setConnectionFilter] = useState("all");
  const [storageHover, setStorageHover] = useState<{
    index: number;
    x: number;
    y: number;
    px: number;
    py: number;
    width: number;
    height: number;
  } | null>(null);
  const [objectsHover, setObjectsHover] = useState<{
    index: number;
    px: number;
    py: number;
    width: number;
  } | null>(null);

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
    api
      .overview(attempt > 0)
      .then((data) => {
        if (cancelled) return;
        setCachedOverview(data);
        setOverview(data);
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

  useEffect(() => {
    let cancelled = false;
    api.activity
      .list({ limit: 8 })
      .then((result) => {
        if (!cancelled) {
          setCachedEvents(result.events);
          setEvents(result.events);
        }
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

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
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days: Array<{
      key: string;
      date: Date;
      classA: number;
      classB: number;
      count: number;
    }> = [];
    for (let offset = 29; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() - offset);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      const point = map.get(key);
      const classA = point?.classA ?? 0;
      const classB = point?.classB ?? 0;
      days.push({ key, date, classA, classB, count: classA + classB });
    }
    return days;
  }, [overview]);

  const maxActivity = Math.max(1, ...activity.map((day) => day.count));
  const activityTotal = activity.reduce((sum, day) => sum + day.count, 0);

  const [hovered, setHovered] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{
    px: number;
    py: number;
    width: number;
  } | null>(null);

  const hoveredDay = hovered === null ? null : activity[hovered];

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
  const storageMax = Math.max(1, ...storageSeries.map((point) => point.bytes));
  const storageMin = Math.min(...storageSeries.map((point) => point.bytes));
  const storageSpan = Math.max(1, storageMax - storageMin);
  const objectsSeries = overview?.objects ?? [];
  const objectsFirst = objectsSeries[0]?.objects;
  const objectsLast = objectsSeries[objectsSeries.length - 1]?.objects;
  const objectsDelta =
    objectsFirst !== undefined && objectsLast !== undefined ? objectsLast - objectsFirst : null;
  const maxObjects = Math.max(1, ...objectsSeries.map((point) => point.objects));
  const totalBucketStorage = (overview?.buckets ?? []).reduce(
    (sum, bucket) => sum + (bucket.storageBytes ?? 0),
    0,
  );
  const dateFormat = locale === "zh" ? OVERVIEW_DATE_FORMATS.zh : OVERVIEW_DATE_FORMATS.en;
  const updatedAt = overview
    ? new Date(overview.asOf).toLocaleString(locale === "zh" ? "zh-CN" : "en", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";
  const number = locale === "zh" ? OVERVIEW_NUMBER_FORMATS.zh : OVERVIEW_NUMBER_FORMATS.en;

  const bucketsHeightRef = useAnimatedHeight<HTMLDivElement>();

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
    <div className="space-y-6">
      <PageHeader
        title={t("Overview")}
        description={t("Your Cloudflare R2 storage at a glance.")}
      >
        <span className="hidden text-xs text-muted-foreground sm:inline">
          {overview
            ? `${t("Last 30 days")} · ${new Date(overview.asOf).toLocaleTimeString(
                locale === "zh" ? "zh-CN" : "en",
                { hour: "2-digit", minute: "2-digit", hour12: false },
              )}`
            : ""}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAttempt((value) => value + 1)}
          disabled={loading}
        >
          <RefreshCw className={loading ? "animate-spin" : undefined} />
          {t("Refresh")}
        </Button>
        <Button type="button" size="sm" onClick={onAddConnection}>
          <Plus /> {t("Add connection")}
        </Button>
      </PageHeader>

      {notice}

      {showSkeleton && !overview ? (
        <OverviewSkeleton />
      ) : loading && !overview ? (
        <div className="min-h-[60vh]" />
      ) : error ? (
        <Card className="overview-card">
          <CardContent className="flex min-h-44 flex-col items-center justify-center gap-3 p-6 text-center">
            <CircleAlert className="size-5 text-destructive" />
            <p className="text-sm text-destructive">{error}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>
              {t("Retry")}
            </Button>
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
            if (loading || notice) return null;
            const failing = overview.connections.filter((item) => Boolean(item.error));
            if (failing.length === 0) return null;
            const firstConn = connections.find((c) => c.id === failing[0]?.id);
            return (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/6 px-5 py-3.5 text-sm"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium text-destructive">
                      {t("检测到 {count} 个连接异常，部分数据未能加载", { count: failing.length })}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      <span className="font-medium text-foreground/85">{failing[0].name}</span>
                      {" · "}
                      {failing[0].error}
                    </p>
                  </div>
                </div>
                {firstConn ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenConnection(firstConn)}
                  >
                    {t("检查连接")}
                  </Button>
                ) : null}
              </div>
            );
          })()}

          <div className="overview-card grid grid-cols-2 divide-y rounded-xl sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {[
              { label: t("Connections"), value: String(overview.connections.length), note: t("Configured R2 connections"), Icon: Cloud, hint: undefined as string | undefined },
              { label: t("Buckets"), value: number.format(overview.totals.buckets), note: t("Across all connections"), Icon: BucketIcon, hint: undefined as string | undefined },
              { label: t("Objects"), value: overview.totals.objects === null ? "—" : number.format(overview.totals.objects), note: overview.totals.objects === null ? t("Not available") : t("Tracked objects"), Icon: FolderOpen, hint: undefined as string | undefined },
              { label: t("Current storage"), value: overview.totals.storageBytes === null ? "—" : formatBytes(overview.totals.storageBytes), note: overview.totals.storageBytes === null ? t("Not available") : t("Latest snapshot"), Icon: Upload, hint: `${t("Updated at")} ${updatedAt}` },
            ].map(({ label, value, note, Icon, hint }) => (
              <div key={String(label)} className="min-w-0 p-5 transition-colors hover:bg-muted/20">
                <div className="flex items-center gap-1.5">
                  <Icon className="size-3.5 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground">{label}</p>
                  {hint ? (
                    <button
                      type="button"
                      aria-label={hint}
                      className="group relative inline-flex cursor-default items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                      <Info className="size-3 text-muted-foreground/60" />
                      <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 w-max max-w-56 translate-y-1 -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-xs leading-snug text-background opacity-0 shadow-lg transition-[opacity,translate] duration-150 ease-[var(--ease-out)] group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100">
                        {hint}
                      </span>
                    </button>
                  ) : null}
                </div>
                <p className="mt-2 truncate text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{note}</p>
              </div>
            ))}
          </div>

          {!loading &&
          !notice &&
          overview.connections.every((item) => !item.error) &&
          connections.length > 0 &&
          overview.totals.accountsWithAnalytics === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/25 px-5 py-3.5 text-xs">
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
          ) : !loading &&
            !notice &&
            overview.totals.accountsWithAnalytics > 0 &&
            overview.totals.storageBytes === null &&
            overview.totals.objects === null &&
            overview.connections.every((item) => !item.error) ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/25 px-5 py-3.5 text-xs">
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

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <h2 className="text-sm font-medium text-foreground">{t("Buckets")}</h2>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={connectionFilter === "all"}
                    onClick={() => setConnectionFilter("all")}
                    className={filterChipClass(connectionFilter === "all")}
                  >
                    <span>{t("All connections")}</span>
                    <span className="tabular-nums opacity-65">{overview.buckets.length}</span>
                  </button>

                  {connections.map((connection) => {
                    const row = overview.connections.find((item) => item.id === connection.id);
                    const tone = connectionTone(health[connection.id], issues?.[connection.id]);
                    const label = statusLabel(tone, t);
                    const active = connectionFilter === connection.id;
                    return (
                      <button
                        key={connection.id}
                        type="button"
                        aria-pressed={active}
                        title={`${connection.name} · ${label}`}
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

            <div className="overview-card overflow-hidden rounded-xl" ref={bucketsHeightRef}>
              <div className="grid grid-cols-[minmax(0,1.6fr)_84px_104px_20px] items-center gap-3 border-b border-border/60 bg-muted/20 px-5 py-2 text-[11px] font-medium text-muted-foreground sm:grid-cols-[minmax(0,1.6fr)_96px_112px_104px_20px]">
                <span>{t("Bucket")}</span>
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
                        title={alias ? `${alias} (${bucket.name})` : bucket.name}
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
                        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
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
              "grid grid-cols-1 items-start gap-4",
              showStorageBreakdown && "lg:grid-cols-2",
            )}
          >
            <Card className="overview-card flex flex-col rounded-xl">
              <CardHeader className="px-5 pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-medium">{t("Activity")}</CardTitle>
                    <CardDescription className="text-xs">{t("Last 30 days")}</CardDescription>
                  </div>
                  <span className="text-sm font-semibold text-foreground tabular-nums">
                    {number.format(activityTotal)}{" "}
                    <span className="text-xs font-normal text-muted-foreground">{t("operations")}</span>
                  </span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col px-5">
                <div
                  className="relative flex flex-col justify-end"
                  onPointerLeave={() => {
                    setHovered(null);
                    setCursor(null);
                  }}
                  onPointerMove={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    if (rect.width <= 0 || activity.length === 0) return;
                    const ratio = Math.min(
                      1,
                      Math.max(0, (event.clientX - rect.left) / rect.width),
                    );
                    setHovered(
                      Math.min(activity.length - 1, Math.round(ratio * (activity.length - 1))),
                    );
                    setCursor({
                      px: event.clientX - rect.left,
                      py: event.clientY - rect.top,
                      width: rect.width,
                    });
                  }}
                >
                  <div className="flex h-40 items-end gap-[3px]">
                    {activity.map((day, index) => {
                      const height =
                        day.count === 0 ? 0 : Math.max(4, (day.count / maxActivity) * 100);
                      const classAShare =
                        day.count > 0 ? (day.classA / day.count) * 100 : 0;
                      return (
                        <div
                          key={day.key}
                          className={cn(
                            "relative flex h-full min-w-0 flex-1 flex-col justify-end transition-opacity duration-150 ease-[var(--ease-out)]",
                            hovered !== null && hovered !== index ? "opacity-55" : "opacity-100",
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
                  {hoveredDay && cursor ? (
                    <div
                      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full"
                      style={{
                        left: Math.min(Math.max(cursor.px, 56), Math.max(56, cursor.width - 56)),
                        top: Math.max(4, cursor.py - 10),
                      }}
                      role="tooltip"
                    >
                      <div className="activity-tip relative flex h-6 items-center gap-1.5 rounded-md bg-foreground px-2.5 text-xs leading-none whitespace-nowrap text-background shadow-lg">
                        <span className="tabular-nums opacity-70">{dateFormat.format(hoveredDay.date)}</span>
                        <span className="font-medium tabular-nums">{number.format(hoveredDay.count)}</span>
                        <span className="absolute top-full left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-foreground" />
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-4">
                    <span className="flex items-center gap-1.5">
                      <span className="size-2 rounded-[2px] bg-[var(--brand)]" />
                      Class A
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="size-2 rounded-[2px] bg-[var(--brand-muted)]" />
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
              <Card className="overview-card flex flex-col justify-between rounded-xl">
                <CardHeader className="px-5 pb-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm font-medium">{t("Storage by bucket")}</CardTitle>
                      <CardDescription className="text-xs">{t("Storage distribution across buckets")}</CardDescription>
                    </div>
                    <span className="text-sm font-semibold tabular-nums text-foreground">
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
                            <span className="truncate font-medium text-foreground" title={bucket.name}>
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

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="overview-card flex flex-col justify-between rounded-xl">
              <CardHeader className="flex items-start justify-between gap-2 px-5 pb-2">
                <div>
                  <CardTitle className="text-sm font-medium">{t("存储趋势")}</CardTitle>
                  <CardDescription className="text-xs">{t("最近 30 天")}</CardDescription>
                </div>
                {storageDelta !== null ? (
                  <span className="flex items-baseline gap-1 text-xs font-medium text-foreground/85 tabular-nums">
                    <span>{storageDelta >= 0 ? "↑" : "↓"}</span>
                    <span>{formatBytes(Math.abs(storageDelta))}</span>
                    {storagePercent !== null ? (
                      <span className="text-muted-foreground">({storageDelta >= 0 ? "+" : ""}{storagePercent.toFixed(1)}%)</span>
                    ) : null}
                  </span>
                ) : null}
              </CardHeader>
              <CardContent className="px-5">
                {storageSeries.length > 1 ? (
                  <>
                    <div
                      className="relative"
                      onPointerLeave={() => setStorageHover(null)}
                      onPointerMove={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0 || storageSeries.length < 2) return;
                        const ratio = Math.min(
                          1,
                          Math.max(0, (event.clientX - rect.left) / rect.width),
                        );
                        const position = ratio * (storageSeries.length - 1);
                        const before = Math.floor(position);
                        const after = Math.min(storageSeries.length - 1, before + 1);
                        const t = position - before;
                        const yAt = (bytes: number) =>
                          114 - ((bytes - storageMin) / storageSpan) * 108;
                        const y = yAt(storageSeries[before].bytes) * (1 - t) + yAt(storageSeries[after].bytes) * t;
                        setStorageHover({
                          index: Math.min(
                            storageSeries.length - 1,
                            Math.round(position),
                          ),
                          x: ratio * 100,
                          y: (y / 120) * 100,
                          px: event.clientX - rect.left,
                          py: event.clientY - rect.top,
                          width: rect.width,
                          height: rect.height,
                        });
                      }}
                    >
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
                      {(() => {
                        const width = 600;
                        const height = 120;
                        const pad = 6;
                        const max = Math.max(...storageSeries.map((point) => point.bytes));
                        const min = Math.min(...storageSeries.map((point) => point.bytes));
                        const span = Math.max(1, max - min);
                        const step = width / Math.max(1, storageSeries.length - 1);
                        const coords = storageSeries.map((point, index) => {
                          const x = (index * step).toFixed(2);
                          const y = (
                            height -
                            pad -
                            ((point.bytes - min) / span) * (height - pad * 2)
                          ).toFixed(2);
                          return `${x},${y}`;
                        });
                        const line = `M${coords.join(" L")}`;
                        return (
                          <>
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
                          </>
                        );
                      })()}
                    </svg>
                    {storageHover && storageSeries[storageHover.index] ? (
                      <>
                        <span
                          className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--brand)]/35"
                          style={{ left: `${storageHover.x}%` }}
                        />
                        <span
                          className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--brand)] ring-2 ring-[var(--card)]"
                          style={{ left: `${storageHover.x}%`, top: `${storageHover.y}%` }}
                        />
                        <div
                          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2 py-1 text-xs leading-none whitespace-nowrap text-background tabular-nums shadow-sm"
                          style={{
                            left: Math.min(
                              Math.max(storageHover.px, 44),
                              Math.max(44, storageHover.width - 44),
                            ),
                            top: Math.max(2, storageHover.py - 10),
                          }}
                        >
                          {dateFormat.format(new Date(storageSeries[storageHover.index].date))} ·{" "}
                          {formatBytes(storageSeries[storageHover.index].bytes)}
                        </div>
                      </>
                    ) : null}
                    </div>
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

            <Card className="overview-card flex flex-col justify-between rounded-xl">
              <CardHeader className="flex items-start justify-between gap-2 px-5 pb-2">
                <div>
                  <CardTitle className="text-sm font-medium">{t("对象数趋势")}</CardTitle>
                  <CardDescription className="text-xs">{t("最近 30 天")}</CardDescription>
                </div>
                {objectsDelta !== null ? (
                  <span className="text-xs font-medium text-foreground/85 tabular-nums">
                    {objectsDelta >= 0 ? "+" : "−"}
                    {number.format(Math.abs(objectsDelta))}
                  </span>
                ) : null}
              </CardHeader>
              <CardContent className="px-5">
                {objectsSeries.length > 1 ? (
                  <>
                    <div
                      className="relative"
                      onPointerLeave={() => setObjectsHover(null)}
                      onPointerMove={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0 || objectsSeries.length === 0) return;
                        const ratio = Math.min(
                          1,
                          Math.max(0, (event.clientX - rect.left) / rect.width),
                        );
                        const index = Math.min(
                          objectsSeries.length - 1,
                          Math.round(ratio * (objectsSeries.length - 1)),
                        );
                        setObjectsHover({
                          index,
                          px: event.clientX - rect.left,
                          py: event.clientY - rect.top,
                          width: rect.width,
                        });
                      }}
                    >
                      <div className="flex h-24 items-end gap-[3px]" aria-hidden>
                        {objectsSeries.map((point, index) => (
                          <span
                            key={point.date}
                            className={`min-w-0 flex-1 rounded-[2px] transition-[background-color] duration-150 ${
                              objectsHover?.index === index
                                ? "bg-[var(--brand)]"
                                : "bg-[var(--brand-muted)]"
                            }`}
                            style={{ height: `${Math.max(4, (point.objects / maxObjects) * 100)}%` }}
                          />
                        ))}
                      </div>
                      {objectsHover && objectsSeries[objectsHover.index] ? (
                        <div
                          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2 py-1 text-xs leading-none whitespace-nowrap text-background tabular-nums shadow-sm"
                          style={{
                            left: Math.min(
                              Math.max(objectsHover.px, 44),
                              Math.max(44, objectsHover.width - 44),
                            ),
                            top: Math.max(2, objectsHover.py - 10),
                          }}
                        >
                          {dateFormat.format(new Date(objectsSeries[objectsHover.index].date))} ·{" "}
                          {number.format(objectsSeries[objectsHover.index].objects)}
                        </div>
                      ) : null}
                    </div>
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

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="overview-card flex flex-col rounded-xl">
              <CardHeader className="px-5 pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-medium">{t("API Requests")}</CardTitle>
                    <CardDescription className="text-xs">{t("Requests by operation · Last 30 days")}</CardDescription>
                  </div>
                  <span className="text-xs text-muted-foreground">{t("Top 5")}</span>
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

            <Card className="overview-card flex flex-col rounded-xl">
              <CardHeader className="px-5 pb-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-medium">{t("Recent Operations")}</CardTitle>
                    <CardDescription className="text-xs">{t("Recorded by LinkR2")}</CardDescription>
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">{events.length} {t("recent")}</span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col px-5">
                {events.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Activity className="size-4" />
                    </span>
                    <p className="text-sm text-muted-foreground">{t("暂无操作记录")}</p>
                    <p className="max-w-56 text-xs leading-relaxed text-muted-foreground/80">
                      {t("上传、下载、删除、移动等操作会记录在这里。")}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    {events.slice(0, 6).map((event) => {
                    const meta = ACTIVITY_META[event.type] ?? ACTIVITY_META.move;
                    const Icon = meta.Icon;
                    const targetLabel =
                      event.type === "archive"
                        ? t("打包 {count} 个文件", { count: event.count ?? 0 })
                        : event.key || event.bucket;
                    return (
                      <div key={event.id} className="-mx-1.5 flex items-center gap-2.5 rounded-lg px-1.5 py-2 transition-colors hover:bg-muted/35">
                        <span
                          title={t(meta.label)}
                          className={cn(
                            "flex size-7 shrink-0 items-center justify-center rounded-md",
                            event.status === "failed"
                              ? "bg-destructive/10 text-destructive"
                              : "bg-muted/70 text-muted-foreground",
                          )}
                        >
                          <Icon className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground" title={targetLabel}>
                            {targetLabel}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">
                            {t(meta.label)} ·{" "}
                            {event.type === "archive" && event.size
                              ? `${formatBytes(event.size)} · `
                              : ""}
                            {event.bucket} · {formatDate(event.at)}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 text-xs",
                            event.status === "failed"
                              ? "font-medium text-destructive"
                              : "text-muted-foreground/80",
                          )}
                        >
                          {event.status === "failed" ? t("Failed") : t("Success")}
                        </span>
                      </div>
                    );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <div className="overview-card grid grid-cols-2 divide-y rounded-xl sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="space-y-2 p-5">
            <div className="h-2.5 w-16 animate-pulse rounded-full bg-muted" />
            <div className="h-6 w-20 animate-pulse rounded-md bg-muted" />
            <div className="h-2 w-24 animate-pulse rounded-full bg-muted" />
          </div>
        ))}
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="h-4 w-16 animate-pulse rounded bg-muted" />
            <div className="h-6 w-24 animate-pulse rounded-md bg-muted" />
          </div>
          <div className="h-7 w-44 animate-pulse rounded-md bg-muted" />
        </div>
        <div className="overview-card overflow-hidden rounded-lg">
          <div className="h-8 border-b border-border/60 bg-muted/20" />
          <div className="divide-y divide-border/50">
            {Array.from({ length: 3 }, (_, row) => (
              <div key={row} className="flex items-center justify-between px-3.5 py-2.5">
                <div className="h-3.5 w-32 animate-pulse rounded bg-muted" />
                <div className="flex items-center gap-8">
                  <div className="h-3 w-10 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-14 animate-pulse rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-20 animate-pulse rounded-full bg-muted" />
          <div className="mt-5 grid grid-cols-[repeat(30,minmax(0,1fr))] gap-[2px]">
            {Array.from({ length: 30 }, (_, cell) => (
              <div key={cell} className="h-6 animate-pulse rounded-[2px] bg-muted" />
            ))}
          </div>
          <div className="mt-3 h-2 w-full animate-pulse rounded-full bg-muted" />
        </div>
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-24 animate-pulse rounded-full bg-muted" />
          <div className="mt-5 space-y-3.5">
            {Array.from({ length: 3 }, (_, row) => (
              <div key={row} className="space-y-1.5">
                <div className="h-2.5 w-2/3 animate-pulse rounded-full bg-muted" />
                <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-20 animate-pulse rounded-full bg-muted" />
          <div className="mt-5 h-24 animate-pulse rounded-lg bg-muted" />
        </div>
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-20 animate-pulse rounded-full bg-muted" />
          <div className="mt-5 h-24 animate-pulse rounded-lg bg-muted" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-24 animate-pulse rounded-full bg-muted" />
          <div className="mt-4 h-6 w-24 animate-pulse rounded-md bg-muted" />
          <div className="mt-5 space-y-4">
            {Array.from({ length: 5 }, (_, row) => (
              <div key={row} className="space-y-1.5">
                <div className="h-2.5 w-full animate-pulse rounded-full bg-muted" />
                <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        </div>
        <div className="overview-card rounded-xl p-5">
          <div className="h-3 w-24 animate-pulse rounded-full bg-muted" />
          <div className="mt-5 space-y-3">
            {Array.from({ length: 6 }, (_, row) => (
              <div key={row} className="flex items-center gap-3">
                <div className="size-6 shrink-0 animate-pulse rounded-md bg-muted" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-2.5 w-2/3 animate-pulse rounded-full bg-muted" />
                  <div className="h-2 w-1/3 animate-pulse rounded-full bg-muted" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
