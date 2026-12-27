import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  RotateCcw,
  Search,
  X,
  XCircle,
} from "lucide-react";

import { RefreshIcon } from "@/components/RefreshIcon";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { PageHeader } from "@/components/PageHeader";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Button } from "@/components/ui/button";
import { ErrorBanner, InlineError } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import {
  useRegisterScrollExtras,
  type ScrollExtras,
  type ScrollLandmark,
} from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import {
  ACTIVITY_META,
  ACTIVITY_TONE_ORDER,
  ACTIVITY_TONE_STYLES,
  ACTIVITY_TYPES,
  activityFolderPrefix,
  activitySourceBucket,
  activityTargetLabel,
} from "@/lib/activityMeta";
import { api } from "@/lib/api";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { setCachedEvents } from "@/lib/overviewCache";
import { bucketDisplayName } from "@/lib/paths";
import { cn } from "@/lib/utils";
import type { ActivityEvent, ActivityType, ConnectionInfo } from "@/types";

type StatusFilter = "all" | "success" | "failed";
type TypeFilter = "all" | ActivityType;

/** Shared grid template across header, skeleton, and rows so every column aligns to the pixel. */
const ROW_GRID =
  "grid items-center gap-x-3 grid-cols-[20px_104px_minmax(0,1fr)_64px_24px] sm:grid-cols-[20px_112px_minmax(0,1fr)_72px_68px_26px] md:grid-cols-[20px_112px_minmax(0,1fr)_136px_74px_68px_26px]";

/** Keep the most recently loaded full log across view switches so returning feels instant. */
let cachedFullActivity: ActivityEvent[] | null = null;
let cachedUpdatedAt: Date | null = null;

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDayHeading(
  dayKey: string,
  todayKey: string,
  yesterdayKey: string,
  locale: "zh" | "en",
  t: (key: string) => string,
): string {
  if (dayKey === todayKey) return t("今天");
  if (dayKey === yesterdayKey) return t("昨天");
  const [y, m, d] = dayKey.split("-").map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  if (Number.isNaN(date.getTime())) return dayKey;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    year: sameYear ? undefined : "numeric",
    month: "short",
    day: "numeric",
  }).format(date);
}

function formatTimeOfDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  const s = String(date.getSeconds()).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function ActivityPage({
  connections,
  onOpenLocation,
  refreshRevision = 0,
}: {
  connections: ConnectionInfo[];
  onOpenLocation?: (connection: ConnectionInfo, bucket: string, prefix: string) => void;
  refreshRevision?: number;
}) {
  const { locale, t } = useI18n();
  const [events, setEvents] = useState<ActivityEvent[]>(() => cachedFullActivity ?? []);
  const [loading, setLoading] = useState(() => cachedFullActivity === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(() => cachedUpdatedAt);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [connectionFilter, setConnectionFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const listHeightRef = useAnimatedHeight<HTMLDivElement>(220);
  const requestIdRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const load = useCallback(async (manual = false) => {
    const reqId = ++requestIdRef.current;
    if (manual || cachedFullActivity !== null) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await api.activity.list({ limit: 200 });
      if (reqId !== requestIdRef.current) return;
      const now = new Date();
      cachedFullActivity = res.events;
      cachedUpdatedAt = now;
      setCachedEvents(res.events.slice(0, 8));
      setEvents(res.events);
      setUpdatedAt(now);
      setError(null);
    } catch (cause) {
      if (reqId !== requestIdRef.current) return;
      setError(messageOf(cause));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load, refreshRevision]);

  const connectionsById = useMemo(() => {
    const map = new Map<string, ConnectionInfo>();
    for (const conn of connections) map.set(conn.id, conn);
    return map;
  }, [connections]);

  useEffect(() => {
    if (connectionFilter !== "all" && !connectionsById.has(connectionFilter)) {
      setConnectionFilter("all");
    }
  }, [connectionFilter, connectionsById]);

  const hasActiveFilters =
    statusFilter !== "all" ||
    typeFilter !== "all" ||
    connectionFilter !== "all" ||
    query.trim().length > 0;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return events.filter((event) => {
      if (statusFilter !== "all" && event.status !== statusFilter) return false;
      if (typeFilter !== "all" && event.type !== typeFilter) return false;
      if (connectionFilter !== "all" && event.connectionId !== connectionFilter) return false;
      if (!needle) return true;
      const conn = connectionsById.get(event.connectionId);
      const displayBucket = bucketDisplayName(conn, event.bucket);
      const displaySourceBucket = event.sourceBucket
        ? bucketDisplayName(conn, event.sourceBucket)
        : "";
      const meta = ACTIVITY_META[event.type] ?? ACTIVITY_META.move;
      const haystack = [
        event.key ?? "",
        event.sourceKey ?? "",
        event.bucket,
        displayBucket,
        event.sourceBucket ?? "",
        displaySourceBucket,
        conn?.name ?? "",
        event.error ?? "",
        t(meta.label),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [events, statusFilter, typeFilter, connectionFilter, query, connectionsById, t]);

  const grouped = useMemo(() => {
    const now = new Date();
    const todayKey = localDayKey(now);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdayKey = localDayKey(yesterday);

    const groups: { key: string; label: string; items: ActivityEvent[] }[] = [];
    let current: { key: string; label: string; items: ActivityEvent[] } | null = null;

    for (const event of filtered) {
      const date = new Date(event.at);
      const key = Number.isNaN(date.getTime()) ? "unknown" : localDayKey(date);
      if (!current || current.key !== key) {
        current = {
          key,
          label:
            key === "unknown"
              ? t("更早")
              : formatDayHeading(key, todayKey, yesterdayKey, locale, t),
          items: [],
        };
        groups.push(current);
      }
      current.items.push(event);
    }
    return groups;
  }, [filtered, locale, t]);

  const groupRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const scrollExtras = useMemo<ScrollExtras | null>(() => {
    if (grouped.length === 0) return null;

    const landmarks: ScrollLandmark[] =
      grouped.length >= 2
        ? grouped.map((group) => {
            const first = group.items[0];
            const firstMeta = first ? (ACTIVITY_META[first.type] ?? ACTIVITY_META.move) : null;
            const firstTarget = first ? activityTargetLabel(first, t) : "";
            const preview =
              first && firstMeta
                ? `${t(firstMeta.label)} · ${firstTarget}`
                : undefined;
            return {
              id: `activity-day-${group.key}`,
              getElement: () => groupRefs.current.get(group.key) ?? null,
              title: group.label,
              preview,
              tag: t("{count} 条", { count: group.items.length }),
            };
          })
        : [];

    return {
      landmarks,
      resolveDragGroup: (viewportY, viewport) => {
        const vpRect = viewport.getBoundingClientRect();
        const targetClientY = vpRect.top + viewportY;
        let currentLabel: string | null = grouped[0]?.label ?? null;
        for (const group of grouped) {
          const el = groupRefs.current.get(group.key);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.top <= targetClientY) {
            currentLabel = group.label;
          } else {
            break;
          }
        }
        return currentLabel;
      },
    };
  }, [grouped, t]);

  useRegisterScrollExtras(scrollExtras);

  const failedCount = useMemo(
    () => events.filter((event) => event.status === "failed").length,
    [events],
  );

  const statusOptions = useMemo(
    () => [
      { value: "all" as const, label: t("全部") },
      { value: "success" as const, label: t("Success") },
      { value: "failed" as const, label: t("Failed") },
    ],
    [t],
  );

  const updatedLabel = updatedAt
    ? `${String(updatedAt.getHours()).padStart(2, "0")}:${String(updatedAt.getMinutes()).padStart(2, "0")}`
    : null;

  const metaText = loading ? (
    <span className="inline-block h-3 w-28 animate-pulse rounded bg-muted align-middle" />
  ) : (
    <>
      {hasActiveFilters
        ? t("显示 {shown} / {total} 条", { shown: filtered.length, total: events.length })
        : t("共 {count} 条记录", { count: events.length })}
      {failedCount > 0 ? ` · ${t("{count} 条失败", { count: failedCount })}` : ""}
      {updatedLabel ? ` · ${updatedLabel}` : ""}
    </>
  );

  function resetFilters() {
    setStatusFilter("all");
    setTypeFilter("all");
    setConnectionFilter("all");
    setQuery("");
  }

  function handleCopyPath(id: string, value: string) {
    void navigator.clipboard.writeText(value).then(
      () => {
        setCopiedId(id);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId((current) => (current === id ? null : current));
        }, 1600);
        notify(t("已复制路径"), "success");
      },
      () => notify(t("复制失败"), "error"),
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader metaIcon={<Clock className="size-3.5" />} meta={metaText}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void load(true)}
          disabled={refreshing || loading}
          aria-busy={refreshing || loading}
          className="btn-toolbar-secondary h-8 gap-1.5 rounded-lg px-3 text-xs font-medium disabled:pointer-events-auto disabled:opacity-100"
        >
          <RefreshIcon busy={refreshing} />
          {t("刷新")}
        </Button>
      </PageHeader>

      {error ? (
        <ErrorBanner
          title={t("无法加载操作记录")}
          detail={error}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void load(true)}
              className="h-7 shrink-0 rounded-md px-2.5 text-xs"
            >
              {t("重试")}
            </Button>
          }
        />
      ) : null}

      <section className="overview-card overflow-hidden">
        {/* Single clean filter toolbar (Stripe / Linear style) */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/60 px-5 py-3">
          <div className="relative min-w-0 flex-1 sm:max-w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索文件、桶或错误信息…")}
              aria-label={t("搜索操作记录")}
              className="h-8 rounded-lg bg-background/70 pl-8 pr-7 text-xs"
            />
            <button
              type="button"
              tabIndex={query ? 0 : -1}
              aria-hidden={!query}
              onClick={() => setQuery("")}
              aria-label={t("清空搜索")}
              className={cn(
                "absolute top-1/2 right-2 flex size-4 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-opacity duration-150 hover:text-foreground",
                query ? "cursor-pointer opacity-100" : "pointer-events-none opacity-0",
              )}
            >
              <X className="size-3" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
              ariaLabel={t("按状态筛选")}
            />

            <Select
              value={typeFilter}
              onValueChange={(value) => setTypeFilter(value as TypeFilter)}
            >
              <SelectTrigger
                size="sm"
                className="h-8 w-36 shrink-0 rounded-lg bg-background/70 text-xs"
                aria-label={t("按操作类型筛选")}
              >
                <SelectValue placeholder={t("全部类型")} />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="all">{t("全部类型")}</SelectItem>
                {ACTIVITY_TYPES.map((type) => {
                  const meta = ACTIVITY_META[type];
                  const tone = ACTIVITY_TONE_STYLES[meta.tone];
                  const Icon = meta.Icon;
                  return (
                    <SelectItem key={type} value={type}>
                      <span className="inline-flex items-center gap-2">
                        <Icon className={cn("size-3.5 shrink-0", tone.chipIconClass)} />
                        <span>{t(meta.label)}</span>
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>

            {connections.length > 1 ? (
              <Select value={connectionFilter} onValueChange={setConnectionFilter}>
                <SelectTrigger
                  size="sm"
                  className="h-8 w-36 shrink-0 rounded-lg bg-background/70 text-xs"
                  aria-label={t("按连接筛选")}
                >
                  <SelectValue placeholder={t("All connections")} />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="all">{t("All connections")}</SelectItem>
                  {connections.map((conn) => (
                    <SelectItem key={conn.id} value={conn.id}>
                      {conn.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  disabled={!hasActiveFilters}
                  onClick={resetFilters}
                  aria-label={t("重置筛选")}
                  className={cn(
                    "inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/70 transition-[opacity,color,background-color,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                    hasActiveFilters
                      ? "cursor-pointer text-muted-foreground opacity-100 hover:bg-muted/60 hover:text-foreground"
                      : "cursor-default text-muted-foreground opacity-35",
                  )}
                >
                  <RotateCcw className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("重置筛选")}</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Unified recessed header chrome: Legend strip + aligned table header */}
        <div className="border-b border-border/75 bg-slate-50/75 dark:border-white/[0.08] dark:bg-[#101115]">
          <div
            aria-label={t("图例说明")}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-b border-border/50 px-5 py-2 text-[11px] text-muted-foreground select-none dark:border-white/[0.05]"
          >
            <div className="flex items-center gap-3.5">
              <span className="font-medium text-muted-foreground/70">{t("状态")}</span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2
                  className="size-3.5 text-[#16a34a] dark:text-[#34d399]"
                  aria-hidden
                />
                <span>{t("Success")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <XCircle className="size-3.5 text-[#dc2626] dark:text-[#f87171]" aria-hidden />
                <span>{t("Failed")}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
              <span className="font-medium text-muted-foreground/70">{t("操作色系")}</span>
              {ACTIVITY_TONE_ORDER.map((toneKey) => {
                const tone = ACTIVITY_TONE_STYLES[toneKey];
                return (
                  <Tooltip key={toneKey}>
                    <TooltipTrigger asChild>
                      <span className="inline-flex cursor-default items-center gap-1.5">
                        <span
                          aria-hidden
                          data-slot="status-dot"
                          className={cn("size-2 shrink-0 rounded-full", tone.dotClass)}
                        />
                        <span>{t(tone.legendLabel)}</span>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{t(tone.legendDetail)}</TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          </div>

          {/* Aligned table column header — column 1 wraps sr-only in an in-flow cell so grid tracks never shift */}
          <div
            className={cn(
              ROW_GRID,
              "px-5 py-2 text-[11px] font-medium tracking-[0.01em] text-muted-foreground/80 select-none",
            )}
          >
            <span className="inline-flex items-center justify-center">
              <span className="sr-only">{t("状态")}</span>
            </span>
            <span className="truncate">{t("操作")}</span>
            <span className="truncate">{t("对象路径")}</span>
            <span className="hidden truncate md:block">{t("Bucket")}</span>
            <span className="hidden truncate text-right sm:block">{t("大小")}</span>
            <span className="truncate text-right">{t("时间")}</span>
            <span aria-hidden />
          </div>
        </div>

        {/* Ledger body */}
        <div ref={listHeightRef} className="min-h-[320px]">
          {loading ? (
            <ActivityListSkeleton />
          ) : events.length === 0 ? (
            <div className="data-empty-in flex min-h-[320px] flex-col items-center justify-center gap-2 px-6 py-12 text-center">
              <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <Activity className="size-4" />
              </span>
              <p className="text-sm font-medium text-foreground">{t("暂无操作记录")}</p>
              <p className="max-w-72 text-xs leading-relaxed text-muted-foreground">
                {t("上传、下载、删除、移动等操作会记录在这里。")}
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="data-empty-in flex min-h-[320px] flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
              <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <Search className="size-4" />
              </span>
              <p className="text-sm font-medium text-foreground">{t("没有符合筛选条件的记录")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={resetFilters}
                className="mt-1 h-8 rounded-lg px-3 text-xs font-medium"
              >
                {t("重置筛选")}
              </Button>
            </div>
          ) : (
            <div className="data-refresh-in">
              {grouped.map((group, groupIndex) => (
                <div
                  key={group.key}
                  ref={(node) => {
                    if (node) groupRefs.current.set(group.key, node);
                    else groupRefs.current.delete(group.key);
                  }}
                >
                  <div
                    className={cn(
                      "flex items-center justify-between border-b border-border/65 bg-slate-100/75 px-5 py-1.5 text-[11px] font-medium select-none dark:border-white/[0.08] dark:bg-[#1b1d24]",
                      groupIndex > 0 && "border-t",
                    )}
                  >
                    <span className="text-foreground/85">{group.label}</span>
                    <span className="rounded bg-black/[0.045] px-1.5 py-0.5 text-[10.5px] text-muted-foreground tabular-nums dark:bg-white/[0.06]">
                      {t("{count} 条", { count: group.items.length })}
                    </span>
                  </div>

                  <div className="divide-y divide-border/50 dark:divide-white/[0.05]">
                    {group.items.map((event) => {
                      const meta = ACTIVITY_META[event.type] ?? ACTIVITY_META.move;
                      const tone = ACTIVITY_TONE_STYLES[meta.tone];
                      const Icon = meta.Icon;
                      const conn = connectionsById.get(event.connectionId);
                      const targetLabel = activityTargetLabel(event, t);
                      const bucketLabel = bucketDisplayName(conn, event.bucket);
                      const crossBucket = activitySourceBucket(event);
                      const sourceBucketLabel = crossBucket
                        ? bucketDisplayName(conn, crossBucket)
                        : null;
                      const bucketRouteLabel = sourceBucketLabel
                        ? `${sourceBucketLabel} → ${bucketLabel}`
                        : bucketLabel;
                      const sourceBucketForPath = event.sourceBucket
                        ? bucketDisplayName(conn, event.sourceBucket)
                        : bucketLabel;
                      const hasTransferSource = Boolean(
                        event.sourceBucket || event.sourceKey,
                      );
                      const sourcePath = event.sourceKey ?? event.key ?? "";
                      const targetPath = event.key ?? "";
                      const sourceLocation = sourcePath
                        ? `${sourceBucketForPath}/${sourcePath}`
                        : sourceBucketForPath;
                      const targetLocation = targetPath
                        ? `${bucketLabel}/${targetPath}`
                        : bucketLabel;
                      const canOpen =
                        Boolean(onOpenLocation) &&
                        Boolean(conn) &&
                        Boolean(event.bucket) &&
                        event.type !== "delete";
                      const timeText = formatTimeOfDay(event.at);
                      const isExpanded = expandedId === event.id;
                      const isFailed = event.status === "failed";

                      return (
                        <div key={event.id} className="group">
                          <div
                            role="button"
                            tabIndex={0}
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedId((current) =>
                                current === event.id ? null : event.id,
                              )
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setExpandedId((current) =>
                                  current === event.id ? null : event.id,
                                );
                              }
                            }}
                            className={cn(
                              ROW_GRID,
                              "cursor-pointer px-5 py-2.5 text-left transition-colors hover:bg-slate-900/[0.025] focus-visible:bg-slate-900/[0.04] focus-visible:outline-none dark:hover:bg-white/[0.03] dark:focus-visible:bg-white/[0.045]",
                              isFailed &&
                                "bg-destructive/[0.025] shadow-[inset_2px_0_0_rgba(220,38,38,0.6)] dark:bg-[#eb5757]/[0.04] dark:shadow-[inset_2px_0_0_rgba(248,113,113,0.65)]",
                              isExpanded && "bg-slate-900/[0.03] dark:bg-white/[0.035]",
                            )}
                          >
                            {/* 1. Status indicator (shape + semantic color, independent of action) */}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span
                                  data-optical-align="icon"
                                  className="inline-flex items-center justify-center"
                                  aria-label={isFailed ? t("Failed") : t("Success")}
                                >
                                  {isFailed ? (
                                    <XCircle className="size-3.5 text-[#dc2626] dark:text-[#f87171]" />
                                  ) : (
                                    <CheckCircle2 className="size-3.5 text-[#16a34a] dark:text-[#34d399]" />
                                  )}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>
                                {isFailed ? t("Failed") : t("Success")}
                              </TooltipContent>
                            </Tooltip>

                            {/* 2. Unified Action badge (Icon + Verb combined ONCE — zero duplication) */}
                            <div className="min-w-0">
                              <span
                                data-optical-pill="compact"
                                className={cn(
                                  "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
                                  tone.badgeClass,
                                )}
                              >
                                <Icon className="size-3 shrink-0" />
                                <span className="truncate">{t(meta.label)}</span>
                              </span>
                            </div>

                            {/* 3. Target path with pure-CSS middle ellipsis */}
                            <div className="min-w-0">
                              <MiddleTruncate
                                text={targetLabel}
                                className="text-[13px] font-medium text-foreground"
                              />
                              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground md:hidden">
                                <span className="truncate">{bucketRouteLabel}</span>
                                {typeof event.size === "number" && event.size > 0 ? (
                                  <>
                                    <span aria-hidden>·</span>
                                    <span className="shrink-0 tabular-nums sm:hidden">
                                      {formatBytes(event.size)}
                                    </span>
                                  </>
                                ) : null}
                              </div>
                              {isFailed && event.error && !isExpanded ? (
                                <p className="mt-0.5 truncate text-[11px] text-destructive/85">
                                  {event.error}
                                </p>
                              ) : null}
                            </div>

                            {/* 4. Bucket (+ connection hint on tooltip) */}
                            <div className="hidden min-w-0 md:block">
                              <span
                                className="block truncate text-xs text-muted-foreground"
                                
                              >
                                {bucketRouteLabel}
                              </span>
                            </div>

                            {/* 5. Size */}
                            <span className="hidden text-right text-xs text-muted-foreground tabular-nums sm:block">
                              {typeof event.size === "number" && event.size > 0
                                ? formatBytes(event.size)
                                : "—"}
                            </span>

                            {/* 6. Time */}
                            <time
                              dateTime={event.at}
                              
                              className="text-right font-mono text-[11.5px] text-muted-foreground tabular-nums"
                            >
                              {timeText}
                            </time>

                            {/* 7. Quick jump */}
                            <div className="flex justify-end">
                              {canOpen && conn ? (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenLocation?.(
                                          conn,
                                          event.bucket,
                                          activityFolderPrefix(event),
                                        );
                                      }}
                                      aria-label={t("打开所在位置")}
                                      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 group-hover:opacity-100"
                                    >
                                      <ArrowUpRight className="size-3.5" />
                                    </button>
                                  </TooltipTrigger>
                                  <TooltipContent>{t("打开所在位置")}</TooltipContent>
                                </Tooltip>
                              ) : (
                                <span className="inline-block size-6" aria-hidden />
                              )}
                            </div>
                          </div>

                          {/* Smoothly expanding detail ledger drawer (full path + actions + structured metadata + error) */}
                          <div
                            className={cn(
                              "grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none",
                              isExpanded
                                ? "grid-rows-[1fr] opacity-100"
                                : "pointer-events-none grid-rows-[0fr] opacity-0",
                            )}
                            aria-hidden={!isExpanded}
                          >
                            <div className="overflow-hidden">
                              {(() => {
                                const metaCells: Array<{
                                  label: string;
                                  value: string;
                                  mono?: boolean;
                                }> = [];
                                if (conn) {
                                  metaCells.push({
                                    label: t("所属连接"),
                                    value: conn.name,
                                  });
                                }
                                if (hasTransferSource && event.sourceBucket) {
                                  metaCells.push({
                                    label: t("来源 Bucket"),
                                    value: sourceBucketForPath,
                                    mono: true,
                                  });
                                }
                                metaCells.push({
                                  label:
                                    hasTransferSource && event.sourceBucket
                                      ? t("目标 Bucket")
                                      : t("Bucket"),
                                  value: bucketLabel,
                                  mono: true,
                                });
                                metaCells.push({
                                  label: t("精确时间"),
                                  value: formatDate(event.at),
                                  mono: true,
                                });
                                if (typeof event.size === "number" && event.size > 0) {
                                  metaCells.push({
                                    label: t("大小"),
                                    value: formatBytes(event.size),
                                    mono: true,
                                  });
                                }
                                const gridColsClass =
                                  metaCells.length >= 5
                                    ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5"
                                    : metaCells.length === 4
                                    ? "grid-cols-2 sm:grid-cols-4"
                                    : metaCells.length === 3
                                      ? "grid-cols-2 sm:grid-cols-3"
                                      : "grid-cols-2";

                                return (
                                  <div className="space-y-3 border-t border-border/55 bg-slate-50/75 px-5 py-3.5 text-xs shadow-[inset_0_1px_3px_rgba(15,23,42,0.03)] dark:border-white/[0.07] dark:bg-[#0d0e12] dark:shadow-[inset_0_1px_4px_rgba(0,0,0,0.4)]">
                                    {/* Top bar: section label + aligned action group */}
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                                        {hasTransferSource
                                          ? t("来源 → 目标")
                                          : t("完整路径")}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          tabIndex={isExpanded ? 0 : -1}
                                          onClick={() =>
                                            handleCopyPath(event.id, event.key || targetLabel)
                                          }
                                          className="h-7 shrink-0 gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium"
                                        >
                                          {copiedId === event.id ? (
                                            <Check className="size-3 text-emerald-600 dark:text-emerald-400" />
                                          ) : (
                                            <Copy className="size-3 text-muted-foreground" />
                                          )}
                                          <span>{t("复制")}</span>
                                        </Button>
                                        {canOpen && conn ? (
                                          <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            tabIndex={isExpanded ? 0 : -1}
                                            onClick={() =>
                                              onOpenLocation?.(
                                                conn,
                                                event.bucket,
                                                activityFolderPrefix(event),
                                              )
                                            }
                                            className="h-7 shrink-0 gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium"
                                          >
                                            <ArrowUpRight className="size-3.5 text-muted-foreground" />
                                            <span>{t("打开所在位置")}</span>
                                          </Button>
                                        ) : null}
                                      </div>
                                    </div>

                                    {/* Full-width recessed path well */}
                                    {hasTransferSource ? (
                                      <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/85 px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.025]">
                                        <div className="flex items-start gap-2">
                                          <span className="w-8 shrink-0 pt-px text-[10.5px] font-medium text-muted-foreground">
                                            {t("来源")}
                                          </span>
                                          <code className="block min-w-0 break-all font-mono text-[12px] leading-[1.6] text-foreground/95 select-all">
                                            {sourceLocation}
                                          </code>
                                        </div>
                                        <div className="flex items-start gap-2">
                                          <span className="w-8 shrink-0 pt-px text-[10.5px] font-medium text-muted-foreground">
                                            {t("目标")}
                                          </span>
                                          <code className="block min-w-0 break-all font-mono text-[12px] leading-[1.6] text-foreground/95 select-all">
                                            {targetLocation}
                                          </code>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="rounded-lg border border-border/70 bg-background/85 px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.025]">
                                        <code className="block break-all font-mono text-[12px] leading-[1.6] text-foreground/95 select-all">
                                          {event.key || targetLabel}
                                        </code>
                                      </div>
                                    )}

                                    {/* Hairline-divided key-value metadata strip */}
                                    <dl
                                      className={cn(
                                        "grid divide-y divide-border/55 overflow-hidden rounded-lg border border-border/60 bg-background/60 sm:divide-x sm:divide-y-0 dark:divide-white/[0.06] dark:border-white/[0.06] dark:bg-white/[0.02]",
                                        gridColsClass,
                                      )}
                                    >
                                      {metaCells.map((cell) => (
                                        <div key={cell.label} className="min-w-0 px-3 py-2">
                                          <dt className="truncate text-[10.5px] font-medium text-muted-foreground/75">
                                            {cell.label}
                                          </dt>
                                          <dd
                                            
                                            className={cn(
                                              "mt-0.5 truncate font-medium text-foreground tabular-nums",
                                              cell.mono ? "font-mono text-[11.5px]" : "text-[12px]",
                                            )}
                                          >
                                            {cell.value}
                                          </dd>
                                        </div>
                                      ))}
                                    </dl>

                                    {isFailed && event.error ? (
                                      <InlineError>
                                        <span className="block text-[11px] font-medium opacity-75">
                                          {t("错误信息")}
                                        </span>
                                        <span className="mt-0.5 block break-words font-mono text-[11.5px] leading-relaxed">
                                          {event.error}
                                        </span>
                                      </InlineError>
                                    ) : null}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {events.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/65 bg-slate-50/75 px-5 py-2.5 text-[11px] text-muted-foreground/80 dark:border-white/[0.07] dark:bg-[#101115]">
            <span>{t("点击任意行可展开完整路径与详情")}</span>
            <span>{t("本地日志最多展示最近 200 条操作记录。")}</span>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function ActivityListSkeleton() {
  return (
    <div className="data-placeholder divide-y divide-border/50" aria-hidden>
      {Array.from({ length: 7 }, (_, index) => (
        <div key={index} className={cn(ROW_GRID, "px-5 py-3")}>
          <div className="size-3.5 animate-pulse rounded-full bg-muted" />
          <div className="h-5 w-16 animate-pulse rounded-md bg-muted" />
          <div className="h-3.5 w-3/4 max-w-64 animate-pulse rounded bg-muted" />
          <div className="hidden h-3 w-20 animate-pulse rounded bg-muted/75 md:block" />
          <div className="ml-auto hidden h-3 w-12 animate-pulse rounded bg-muted/75 sm:block" />
          <div className="ml-auto h-3 w-14 animate-pulse rounded bg-muted/75" />
          <div className="size-5" />
        </div>
      ))}
    </div>
  );
}
