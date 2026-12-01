import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
    iconClass: string;
    badgeClass: string;
  }
> = {
  upload: {
    label: "上传",
    Icon: Upload,
    iconClass: "bg-[var(--brand-soft)] text-[var(--brand)]",
    badgeClass: "bg-[var(--brand-soft)] text-[var(--brand)]",
  },
  download: {
    label: "下载",
    Icon: Download,
    iconClass: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
    badgeClass: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
  archive: {
    label: "打包下载",
    Icon: Archive,
    iconClass: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
    badgeClass: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  },
  delete: {
    label: "删除",
    Icon: Trash2,
    iconClass: "bg-destructive/12 text-destructive",
    badgeClass: "bg-destructive/12 text-destructive",
  },
  mkdir: {
    label: "新建文件夹",
    Icon: FolderPlus,
    iconClass: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
    badgeClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
  rename: {
    label: "重命名",
    Icon: Pencil,
    iconClass: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
    badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
  },
  copy: {
    label: "复制",
    Icon: Copy,
    iconClass: "bg-muted text-foreground/75",
    badgeClass: "bg-muted text-foreground/80",
  },
  move: {
    label: "移动",
    Icon: Move,
    iconClass: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
    badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
  },
};

let cachedOverview: Overview | null = null;
let cachedEvents: ActivityEvent[] | null = null;
let prewarmPromise: Promise<void> | null = null;

/** Pre-fetch Overview + recent activity before unlock finishes so the page renders without flashing. */
export function prewarmOverview(): Promise<void> {
  if (prewarmPromise) return prewarmPromise;
  prewarmPromise = Promise.all([
    api.overview(false).then((data) => {
      cachedOverview = data;
    }),
    api.activity.list({ limit: 8 }).then((result) => {
      cachedEvents = result.events;
    }),
  ])
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      prewarmPromise = null;
    });
  return prewarmPromise;
}

/** Clear cached overview data on vault lock. */
export function clearOverviewCache(): void {
  cachedOverview = null;
  cachedEvents = null;
  prewarmPromise = null;
}

function statusLabel(tone: ConnectionTone, t: (key: string) => string): string {
  return t(CONNECTION_TONE_LABEL[tone]);
}

export function OverviewPage({
  connections,
  health,
  onOpenBucket,
  onOpenConnection,
  onAddConnection,
  notice,
  issues,
}: {
  connections: ConnectionInfo[];
  health: Record<string, ConnectionHealth>;
  issues?: Record<string, ConnectionIssue>;
  onOpenBucket: (connection: ConnectionInfo, bucket: string) => void;
  onOpenConnection: (connection: ConnectionInfo) => void;
  onAddConnection: () => void;
  /** Workspace-level guidance rendered right under the page header. */
  notice?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const [overview, setOverview] = useState<Overview | null>(() => cachedOverview);
  const [events, setEvents] = useState<ActivityEvent[]>(() => cachedEvents ?? []);
  const [loading, setLoading] = useState(() => !cachedOverview);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retriedRef = useRef(false);
  const hadCacheOnMount = useRef(Boolean(cachedOverview));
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
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .overview(attempt > 0)
      .then((data) => {
        if (cancelled) return;
        cachedOverview = data;
        setOverview(data);
        // Analytics is configured but storage came back empty: retry once so the
        // user does not have to press Refresh to see the storage breakdown.
        if (data.partial && !retriedRef.current) {
          retriedRef.current = true;
          window.setTimeout(() => {
            if (cancelled) return;
            api
              .overview(true)
              .then((fresh) => {
                if (!cancelled) {
                  cachedOverview = fresh;
                  setOverview(fresh);
                }
              })
              .catch(() => undefined);
          }, 1500);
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

  useEffect(() => {
    let cancelled = false;
    api.activity
      .list({ limit: 8 })
      .then((result) => {
        if (!cancelled) {
          cachedEvents = result.events;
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
    const map = new Map(
      (overview?.activity ?? []).map((day) => [day.date, day.classA + day.classB]),
    );
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const days: Array<{ key: string; date: Date; count: number }> = [];
    for (let offset = 29; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() - offset);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      days.push({ key, date, count: map.get(key) ?? 0 });
    }
    return days;
  }, [overview]);

  const maxActivity = Math.max(1, ...activity.map((day) => day.count));
  const activityTotal = activity.reduce((sum, day) => sum + day.count, 0);

  const [hovered, setHovered] = useState<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [strip, setStrip] = useState<{ width: number; centers: number[] }>({
    width: 0,
    centers: [],
  });

  useLayoutEffect(() => {
    const element = stripRef.current;
    if (!element) return;
    const measure = () => {
      setStrip({
        width: element.clientWidth,
        centers: Array.from(element.children).map((child) => {
          const cell = child as HTMLElement;
          return cell.offsetLeft + cell.offsetWidth / 2;
        }),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [overview]);

  const hoveredDay = hovered === null ? null : activity[hovered];
  const tipLeft = hovered === null ? 0 : strip.centers[hovered] ?? 0;

  const storageBuckets = (overview?.buckets ?? []).filter(
    (bucket) => bucket.storageBytes !== null && bucket.storageBytes > 0,
  );
  const maxAction = Math.max(1, ...(overview?.actions ?? []).map((action) => action.requests));
  const totalRequests = (overview?.actions ?? []).reduce(
    (sum, action) => sum + action.requests,
    0,
  );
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
  const dateFormat = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
  });
  const updatedAt = overview
    ? new Date(overview.asOf).toLocaleString(locale === "zh" ? "zh-CN" : "en", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";
  const number = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en");

  const bucketsHeightRef = useAnimatedHeight<HTMLDivElement>();

  return (
    <div className="space-y-4">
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
        <div className={hadCacheOnMount.current ? "space-y-5" : "overview-reveal space-y-5"}>
          <div className="overview-card grid grid-cols-2 divide-y rounded-xl sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {[
              { label: t("Connections"), value: String(overview.connections.length), note: t("Configured R2 connections"), Icon: Cloud, hint: undefined as string | undefined },
              { label: t("Buckets"), value: number.format(overview.totals.buckets), note: t("Across all connections"), Icon: BucketIcon, hint: undefined as string | undefined },
              { label: t("Objects"), value: overview.totals.objects === null ? "—" : number.format(overview.totals.objects), note: overview.totals.objects === null ? t("Not available") : t("Tracked objects"), Icon: FolderOpen, hint: undefined as string | undefined },
              { label: t("Current storage"), value: overview.totals.storageBytes === null ? "—" : formatBytes(overview.totals.storageBytes), note: overview.totals.storageBytes === null ? t("Not available") : t("Latest snapshot"), Icon: Upload, hint: `${t("Updated at")} ${updatedAt}` },
            ].map(({ label, value, note, Icon, hint }) => (
              <div key={String(label)} className="min-w-0 p-4 transition-colors hover:bg-muted/20 sm:p-5">
                <div className="flex items-center gap-1.5">
                  <Icon className="size-3.5 text-muted-foreground" />
                  <p className="text-xs text-muted-foreground">{label}</p>
                  {hint ? (
                    <span className="group relative inline-flex cursor-default items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40" tabIndex={0}>
                      <Info className="size-3 text-muted-foreground/60" />
                      <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 w-max max-w-56 translate-y-1 -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-xs leading-snug text-background opacity-0 shadow-lg transition-[opacity,translate] duration-150 ease-[var(--ease-out)] group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100">
                        {hint}
                      </span>
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 truncate text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{note}</p>
              </div>
            ))}
          </div>

          <Card className="overview-card gap-3">
            <CardHeader className="pb-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base font-medium">{t("Buckets")}</CardTitle>
                  <CardDescription>{t("Open a bucket to manage files")}</CardDescription>
                </div>
                <div className="relative w-full sm:w-52">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="h-8 w-full pl-8 text-xs"
                    placeholder={t("Search buckets")}
                    aria-label={t("Search buckets")}
                  />
                </div>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <div className="min-w-0 flex-1 overflow-x-auto pr-14 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,black_calc(100%-56px),transparent)] [-webkit-mask-image:linear-gradient(to_right,black_calc(100%-56px),transparent)]">
                  <div className="flex w-max items-center gap-1.5">
                    <button
                      type="button"
                      aria-pressed={connectionFilter === "all"}
                      onClick={() => setConnectionFilter("all")}
                      className={
                        "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs transition-colors " +
                        (connectionFilter === "all"
                          ? "border-foreground/25 bg-foreground text-background"
                          : "border-border/70 bg-muted/30 text-muted-foreground hover:border-border hover:text-foreground")
                      }
                    >
                      <span>{t("All connections")}</span>
                      <span className="tabular-nums opacity-70">{overview.buckets.length}</span>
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
                          className={
                            "inline-flex h-7 max-w-48 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs transition-colors " +
                            (active
                              ? "border-foreground/25 bg-foreground text-background"
                              : "border-border/70 bg-muted/30 text-muted-foreground hover:border-border hover:text-foreground")
                          }
                        >
                          <ConnectionStatusDot
                            health={health[connection.id]}
                            issue={issues?.[connection.id]}
                            className="size-1.5 shrink-0"
                          />
                          <span className="truncate">{connection.name}</span>
                          <span className="shrink-0 tabular-nums opacity-70">
                            {row?.bucketCount ?? 0}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onAddConnection}
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-border/80 px-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                >
                  <Plus className="size-3" />
                  <span>{t("Add connection")}</span>
                </button>
              </div>
            </CardHeader>

            <CardContent ref={bucketsHeightRef}>
              {buckets.length === 0 ? (
                <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                  {query ? t("No matching buckets.") : t("No buckets yet.")}
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {buckets.slice(0, 12).map((bucket) => {
                    const connection = connections.find((item) => item.id === bucket.connectionId);
                    const alias = bucketAliasOf(connection, bucket.name);
                    const displayName = bucketDisplayName(connection, bucket.name);
                    return (
                      <button
                        key={`${bucket.connectionId}:${bucket.name}`}
                        type="button"
                        title={alias ? `${alias} (${bucket.name})` : bucket.name}
                        className="group flex w-full items-center gap-3 rounded-xl border border-border/60 bg-background/60 p-3 text-left transition-[background-color,border-color,transform] duration-150 hover:border-border hover:bg-muted/40 active:scale-[0.99]"
                        onClick={() => connection && onOpenBucket(connection, bucket.name)}
                      >
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/80 text-muted-foreground transition-colors group-hover:bg-background group-hover:text-foreground">
                          <BucketIcon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{displayName}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {alias ? `${bucket.name} · ${bucket.connectionName}` : bucket.connectionName}
                          </span>
                        </span>
                        <span className="hidden text-right text-xs font-medium text-foreground/85 tabular-nums sm:block">
                          {bucket.storageBytes === null ? "—" : formatBytes(bucket.storageBytes)}
                          {bucket.creationDate ? (
                            <span className="block font-normal text-muted-foreground">
                              {formatDate(bucket.creationDate)}
                            </span>
                          ) : null}
                        </span>
                        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                      </button>
                    );
                  })}
                </div>
              )}
              {buckets.length > 12 ? (
                <p className="px-1 pt-3 text-xs text-muted-foreground">
                  +{buckets.length - 12} {t("more buckets")}
                </p>
              ) : null}
            </CardContent>
          </Card>

          <div className="grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,480px),1fr))]">
            <div className="flex flex-col gap-4">
            <Card className="overview-card w-full self-start">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base font-medium">{t("Activity")}</CardTitle>
                    <CardDescription>{t("Last 30 days")}</CardDescription>
                  </div>
                  <span className="text-sm font-semibold text-foreground tabular-nums">
                    {number.format(activityTotal)}{" "}
                    <span className="text-xs font-normal text-muted-foreground">{t("operations")}</span>
                  </span>
                </div>
              </CardHeader>
              <CardContent>
                <div className="relative" onPointerLeave={() => setHovered(null)}>
                  <div
                    ref={stripRef}
                    className="grid grid-cols-[repeat(30,minmax(0,1fr))] gap-[2px]"
                  >
                    {activity.map((day, index) => (
                      <div
                        key={day.key}
                        className="overview-day h-6"
                        data-near={hovered !== null && Math.abs(index - hovered) === 1 ? "true" : undefined}
                        style={{
                          backgroundColor: day.count === 0 ? "var(--heat-1)" : `var(--heat-${Math.min(5, 2 + Math.ceil((day.count / maxActivity) * 3))})`,
                          animationDelay: `${index * 9}ms`,
                        }}
                        aria-label={`${dateFormat.format(day.date)} · ${number.format(day.count)} ${t("operations")}`}
                        onPointerEnter={() => setHovered(index)}
                      />
                    ))}
                  </div>
                  {hoveredDay ? (
                    <div
                      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full transition-[left] duration-150 ease-[var(--ease-out-strong)]"
                      style={{ left: tipLeft, top: -7 }}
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
                <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{t("Less")}</span>
                  <div className="flex items-center gap-[3px]">
                    {[1, 2, 3, 4, 5].map((level) => <span key={level} className="size-2.5 rounded-[2px]" style={{ backgroundColor: `var(--heat-${level})` }} />)}
                  </div>
                  <span>{t("More")}</span>
                </div>
                {overview.activity.length === 0 ? <p className="mt-2 text-xs text-muted-foreground">{t("No activity data for this period.")}</p> : null}
              </CardContent>
            </Card>

            <Card className="overview-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-medium">{t("Storage by bucket")}</CardTitle>
                <CardDescription>{t("Storage distribution across buckets")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {storageBuckets.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">{t("No storage data available.")}</p>
                ) : (
                  <>
                    {storageBuckets.slice(0, 6).map((bucket) => {
                      const storage = bucket.storageBytes ?? 0;
                      const percent = totalBucketStorage > 0 ? (storage / totalBucketStorage) * 100 : 0;
                      const connection = connections.find((item) => item.id === bucket.connectionId);
                      const displayName = bucketDisplayName(connection, bucket.name);
                      return (
                        <div key={`${bucket.connectionId}:${bucket.name}`}>
                          <div className="flex items-baseline justify-between gap-2 text-sm">
                            <span className="truncate font-medium" title={bucket.name}>
                              {displayName}
                            </span>
                            <span className="shrink-0 font-medium tabular-nums text-foreground">{formatBytes(storage)}</span>
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                            <span>{t("Objects")}: {bucket.objectCount === null ? "—" : number.format(bucket.objectCount)}</span>
                            <span>{t("{percent}% of tracked storage", { percent: percent.toFixed(1) })}</span>
                          </div>
                          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
                            <span className="block h-full rounded-full bg-[var(--brand)] transition-[width] duration-500" style={{ width: `${percent}%` }} />
                          </div>
                        </div>
                      );
                    })}
                    <div className="flex items-baseline justify-between border-t border-border/60 pt-3 text-sm">
                      <span className="text-muted-foreground">{t("Total storage")}</span>
                      <span className="text-base font-semibold tabular-nums text-foreground">{formatBytes(totalBucketStorage)}</span>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            </div>

            <Card className="overview-card h-full">
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base font-medium">{t("API Requests")}</CardTitle>
                    <CardDescription>{t("Requests by operation · Last 30 days")}</CardDescription>
                  </div>
                  <span className="text-xs text-muted-foreground">{t("Top 5")}</span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <div>
                  <p className="text-xs text-muted-foreground">{t("Total requests")}</p>
                  <p className="mt-0.5 text-2xl font-semibold tracking-tight tabular-nums">{number.format(totalRequests)}</p>
                </div>
                {(overview.actions ?? []).length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">{t("No operation data available.")}</p>
                ) : (
                  <div className="flex flex-1 flex-col justify-between gap-2.5">
                  {overview.actions.slice(0, 5).map((action) => {
                    const percent = totalRequests > 0 ? (action.requests / totalRequests) * 100 : 0;
                    return (
                      <div key={action.action}>
                        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-2 text-xs">
                          <span className="truncate font-mono font-medium text-foreground">{action.action}</span>
                          <span className="tabular-nums text-muted-foreground">{number.format(action.requests)}</span>
                          <span className="w-10 text-right font-medium tabular-nums text-foreground/85">{percent.toFixed(0)}%</span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted">
                          <span className="block h-full rounded-full bg-[var(--brand-muted)]" style={{ width: `${(action.requests / maxAction) * 100}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  </div>
                )}
                <div className="flex items-baseline justify-between border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  <span>{t("Average per day")}</span>
                  <span className="text-sm font-medium tabular-nums text-foreground">{number.format(Math.round(totalRequests / 30))}</span>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,480px),1fr))]">
            <Card className="overview-card">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base font-medium">{t("Recent Operations")}</CardTitle>
                    <CardDescription>{t("Recorded by LinkR2")}</CardDescription>
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">{events.length} {t("recent")}</span>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col">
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
                  <div className="space-y-1.5">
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
                            "flex size-8 shrink-0 items-center justify-center rounded-lg",
                            meta.iconClass,
                          )}
                        >
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-none",
                                meta.badgeClass,
                              )}
                            >
                              {t(meta.label)}
                            </span>
                            <span className="min-w-0 truncate text-sm font-medium text-foreground" title={targetLabel}>
                              {targetLabel}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">
                            {event.type === "archive" && event.size
                              ? `${formatBytes(event.size)} · `
                              : ""}
                            {event.bucket} · {formatDate(event.at)}
                          </span>
                        </span>
                        <span className={cn("shrink-0 text-xs font-medium", event.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
                          {event.status === "failed" ? t("Failed") : t("Success")}
                        </span>
                      </div>
                    );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="flex flex-col gap-4">
            <Card className="overview-card">
              <CardHeader className="flex items-start justify-between gap-2 pb-2">
                <div>
                  <CardTitle className="text-base font-medium">{t("存储趋势")}</CardTitle>
                  <CardDescription>{t("最近 30 天")}</CardDescription>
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
              <CardContent>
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

            <Card className="overview-card">
              <CardHeader className="flex items-start justify-between gap-2 pb-2">
                <div>
                  <CardTitle className="text-base font-medium">{t("对象数趋势")}</CardTitle>
                  <CardDescription>{t("最近 30 天")}</CardDescription>
                </div>
                {objectsDelta !== null ? (
                  <span className="text-xs font-medium text-foreground/85 tabular-nums">
                    {objectsDelta >= 0 ? "+" : "−"}
                    {number.format(Math.abs(objectsDelta))}
                  </span>
                ) : null}
              </CardHeader>
              <CardContent>
                {objectsSeries.length > 1 ? (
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
                    <div className="flex h-16 items-end gap-[3px]" aria-hidden>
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
                ) : (
                  <p className="flex h-16 items-center justify-center text-xs text-muted-foreground">
                    {t("暂无趋势数据。")}
                  </p>
                )}
              </CardContent>
            </Card>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      <div className="overview-card grid grid-cols-2 divide-y rounded-xl sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="space-y-2 p-3">
            <div className="h-2.5 w-16 animate-pulse rounded-full bg-muted" />
            <div className="h-5 w-20 animate-pulse rounded-md bg-muted" />
            <div className="h-2 w-20 animate-pulse rounded-full bg-muted" />
          </div>
        ))}
      </div>

      <div className="overview-card rounded-xl p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-1.5">
            <div className="h-3.5 w-20 animate-pulse rounded-full bg-muted" />
            <div className="h-2.5 w-36 animate-pulse rounded-full bg-muted" />
          </div>
          <div className="h-8 w-44 animate-pulse rounded-md bg-muted" />
        </div>
        <div className="mt-3 flex items-center gap-1.5">
          {Array.from({ length: 3 }, (_, idx) => (
            <div key={idx} className="h-7 w-24 animate-pulse rounded-full bg-muted" />
          ))}
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, row) => (
            <div key={row} className="flex items-center gap-3 rounded-xl border border-border/50 p-3">
              <div className="size-9 shrink-0 animate-pulse rounded-lg bg-muted" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3 w-1/2 animate-pulse rounded-full bg-muted" />
                <div className="h-2.5 w-1/3 animate-pulse rounded-full bg-muted" />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr))]">
        <div className="flex flex-col gap-4">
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
            <div className="mt-5 space-y-4">
              {Array.from({ length: 3 }, (_, row) => (
                <div key={row} className="space-y-1.5">
                  <div className="h-2.5 w-2/3 animate-pulse rounded-full bg-muted" />
                  <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
                </div>
              ))}
            </div>
          </div>
        </div>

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
      </div>

      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr))]">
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
        <div className="flex flex-col gap-4">
          <div className="overview-card rounded-xl p-5">
            <div className="h-3 w-24 animate-pulse rounded-full bg-muted" />
            <div className="mt-5 h-24 animate-pulse rounded-lg bg-muted" />
          </div>
          <div className="overview-card rounded-xl p-5">
            <div className="h-3 w-20 animate-pulse rounded-full bg-muted" />
            <div className="mt-5 h-16 animate-pulse rounded-lg bg-muted" />
          </div>
        </div>
      </div>
    </div>
  );
}
