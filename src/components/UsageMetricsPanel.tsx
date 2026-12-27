import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";

import { KpiValue } from "@/components/KpiValue";
import { RefreshIcon } from "@/components/RefreshIcon";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog } from "./Dialog";
import { api } from "@/lib/api";
import { formatStorage } from "@/lib/usage";
import { formatBytes, messageOf } from "@/lib/format";
import { SegmentedControl } from "@/components/SegmentedControl";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { UsageMetrics, UsageMetricsPoint, UsageRange } from "@/types";

const STACK_GAP = 1.5;

type Tab = "storage" | "operations" | "objects" | "bandwidth";
type Series = {
  label: string;
  color: string;
  value: (point: UsageMetricsPoint) => number;
};

const TABS: Tab[] = ["storage", "operations", "objects", "bandwidth"];

function chartValue(value: number, rate: boolean): number {
  return rate ? value / 3600 : value;
}

/// Matches MetricChart's compact viewBox (800x280) so the loading, error and
/// empty states reserve exactly the space the chart will occupy.
const CHART_PLACEHOLDER = { aspectRatio: "800 / 280" } as const;

const EN_INT_FORMAT = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
const METRIC_TIME_FORMATS = {
  zh: new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit" }),
  en: new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit" }),
};

function formatNumber(value: number): string {
  return EN_INT_FORMAT.format(value);
}

/** Keep sub-1/s rates visible instead of rounding them all to "0/s". */
function formatRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 100) return formatNumber(value);
  if (value >= 1) return EN_DECIMAL_FORMAT.format(value);
  return EN_SIGNIFICANT_FORMAT.format(value);
}

const EN_DECIMAL_FORMAT = new Intl.NumberFormat("en", {
  maximumFractionDigits: 2,
});
const EN_SIGNIFICANT_FORMAT = new Intl.NumberFormat("en", {
  maximumSignificantDigits: 2,
});

function MetricChart({
  points,
  series,
  kind,
  quota,
  rate,
  formatValue,
  expanded = false,
}: {
  points: UsageMetricsPoint[];
  series: Series[];
  kind: "line" | "bar";
  quota?: number;
  rate?: boolean;
  formatValue: (value: number) => string;
  expanded?: boolean;
}) {
  const { locale, t } = useI18n();
  // Inline and fullscreen charts mount together, so gradient ids must not clash.
  const gradientId = useRef(`metric-chart-${Math.random().toString(36).slice(2, 9)}`).current;
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{ left: number; top: number } | null>(null);
  const width = 800;
  const height = expanded ? 420 : 280;
  const right = 16;
  const top = 18;
  const bottom = 34;
  const plotHeight = height - top - bottom;
  const count = Math.max(1, points.length);
  const totals = points.map((point) =>
    series.reduce((sum, item) => sum + chartValue(item.value(point), Boolean(rate)), 0),
  );
  const max = Math.max(1, ...totals, quota ? 1 : 0);
  const ticks = [0.25, 0.5, 0.75, 1].map(ratio => ({ ratio, label: formatValue(max * ratio) }));
  // Reserve the widest formatted tick, including grouping separators and units.
  const left = Math.max(68, ...ticks.map(({ label }) => label.length * 7 + 12));
  const plotWidth = width - left - right;
  const x = (index: number) => left + (count === 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth);
  const y = (value: number) => top + plotHeight - (value / max) * plotHeight;
  const time = locale === "zh" ? METRIC_TIME_FORMATS.zh : METRIC_TIME_FORMATS.en;
  const barWidth = Math.max(1.5, plotWidth / count - 2);

  return (
    <div className="chart-hatch relative rounded-xl p-1.5">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label={t("指标")}
        onMouseLeave={() => {
          setHover(null);
          setCursor(null);
        }}
        onMouseMove={(event) => {
          if (points.length === 0) return;
          const svg = event.currentTarget;
          const bounds = svg.getBoundingClientRect();
          const svgX = ((event.clientX - bounds.left) / bounds.width) * width;
          const ratio = Math.max(0, Math.min(1, (svgX - left) / plotWidth));
          setHover(Math.min(points.length - 1, Math.max(0, Math.round(ratio * (points.length - 1)))));
          setCursor({
            left: ((event.clientX - bounds.left) / bounds.width) * 100,
            top: ((event.clientY - bounds.top) / bounds.height) * 100,
          });
        }}
      >
        <defs>
          {series.map((item, index) => (
            <linearGradient
              key={item.label}
              id={`${gradientId}-${index}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={item.color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={item.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {ticks.map(({ ratio, label }) => (
          <g key={ratio}>
            <line
              x1={left}
              x2={width - right}
              y1={top + plotHeight * (1 - ratio)}
              y2={top + plotHeight * (1 - ratio)}
              stroke="var(--border)"
              strokeDasharray="3 4"
              strokeOpacity="0.55"
            />
            <text
              x={left - 8}
              y={top + plotHeight * (1 - ratio) + 4}
              textAnchor="end"
              className="fill-muted-foreground font-mono text-[11px] tabular-nums"
            >
              {label}
            </text>
          </g>
        ))}
        <line x1={left} x2={width - right} y1={top + plotHeight} y2={top + plotHeight} stroke="var(--border)" />
        {quota ? (
          <g>
            <line
              x1={left}
              x2={width - right}
              y1={y(quota)}
              y2={y(quota)}
              stroke="var(--chart-4)"
              strokeDasharray="6 5"
              strokeOpacity="0.75"
            />
            <text x={width - right} y={y(quota) - 6} textAnchor="end" className="fill-[var(--chart-4)] font-mono text-[11px] tabular-nums font-medium">
              {t("额度")}
            </text>
          </g>
        ) : null}
        {kind === "line"
          ? series.map((item, seriesIndex) => {
              const path = points
                .map((point, index) => {
                  const value = chartValue(item.value(point), Boolean(rate));
                  return `${index === 0 ? "M" : "L"} ${x(index)} ${y(value)}`;
                })
                .join(" ");
              const area = `${path} L${x(points.length - 1)},${top + plotHeight} L${x(0)},${top + plotHeight} Z`;
              return (
                <g key={item.label}>
                  <path
                    d={area}
                    className="chart-area"
                    fill={`url(#${gradientId}-${seriesIndex})`}
                  />
                  <path
                    d={path}
                    className="chart-line"
                    fill="none"
                    stroke={item.color}
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              );
            })
          : points.map((point, index) => {
              let offset = 0;
              return (
                <g key={point.t}>
                  {series.map((item, seriesIndex) => {
                    const value = chartValue(item.value(point), Boolean(rate));
                    const heightValue = (value / max) * plotHeight;
                    const yValue = top + plotHeight - offset - heightValue;
                    offset += heightValue;
                    const gap = seriesIndex > 0 && heightValue > STACK_GAP * 2 ? STACK_GAP : 0;
                    return (
                      <rect
                        key={item.label}
                        className="chart-bar"
                        style={{ animationDelay: `${Math.min(index * 3, 180)}ms` }}
                        x={x(index) - barWidth / 2}
                        y={yValue}
                        width={barWidth}
                        height={Math.max(0, heightValue - gap)}
                        rx={Math.min(barWidth / 2, 4)}
                        fill={item.color}
                        opacity="0.9"
                      />
                    );
                  })}
                </g>
              );
            })}
        {points.length > 1 ? (
          <>
            <text x={left} y={height - 10} className="fill-muted-foreground font-mono text-[11px] tabular-nums">
              {time.format(new Date(points[0].t))}
            </text>
            <text x={width - right} y={height - 10} textAnchor="end" className="fill-muted-foreground font-mono text-[11px] tabular-nums">
              {time.format(new Date(points[points.length - 1].t))}
            </text>
          </>
        ) : null}
        {hover !== null ? (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={top}
            y2={top + plotHeight}
            stroke="var(--foreground)"
            strokeOpacity="0.2"
          />
        ) : null}
        {hover !== null && points[hover]
          ? series.map((item) => (
              <circle
                key={`dot-${item.label}`}
                cx={x(hover)}
                cy={y(chartValue(item.value(points[hover]), Boolean(rate)))}
                r={3.5}
                fill={item.color}
                stroke="var(--card)"
                strokeWidth="2"
              />
            ))
          : null}
      </svg>
      {hover !== null && cursor && points[hover] ? (
        <div
          className="pointer-events-none absolute z-10 min-w-40 rounded-md border bg-popover p-2.5 text-xs shadow-md"
          style={{
            left: `${cursor.left}%`,
            top: `${cursor.top}%`,
            transform: `translate(${
              cursor.left > 68 ? "calc(-100% - 12px)" : "12px"
            }, ${cursor.top > 68 ? "calc(-100% - 12px)" : "12px"})`,
          }}
        >
          <div className="mb-1 font-mono text-muted-foreground tabular-nums">{time.format(new Date(points[hover].t))}</div>
          {series.map((item) => {
            const val = formatValue(chartValue(item.value(points[hover]), Boolean(rate)));
            return (
              <div key={item.label} className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5">
                  <span data-slot="status-dot" className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
                  {item.label}
                </span>
                <span className="text-right font-mono font-medium whitespace-nowrap tabular-nums">
                  {rate ? `${val}/s` : val}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function UsageMetricsPanel({
  connectionId,
  billingStart,
  buckets,
  quotaStorage,
  lockedBucket,
  refreshRevision = 0,
  onConfigure,
}: {
  connectionId: string;
  billingStart?: string | null;
  buckets: string[];
  quotaStorage: number;
  lockedBucket?: string;
  refreshRevision?: number;
  onConfigure?: () => void;
}) {
  const { t } = useI18n();
  const [range, setRange] = useState<UsageRange>("30d");
  const [selection, setSelection] = useState({ connectionId, bucket: "all" });
  const bucket = lockedBucket || (selection.connectionId === connectionId ? selection.bucket : "all");
  const [tab, setTab] = useState<Tab>("storage");
  const [rate, setRate] = useState(false);
  // Keep a chart visible during refresh only for the exact same query.
  const scope = JSON.stringify([connectionId, range, bucket, range === "mtd" ? billingStart : null]);
  const [result, setResult] = useState<{
    scope: string;
    metrics: UsageMetrics | null;
    error: string | null;
  } | null>(null);
  const metrics = result?.scope === scope ? result.metrics : null;
  const missingPeriod = range === "mtd" && billingStart === null;
  const error = missingPeriod ? t("账期待确认，请同步 Cloudflare 账期或填写账单日。")
    : result?.scope === scope ? result.error : null;
  const [pending, setPending] = useState<"manual" | "external" | null>(null);
  const loading = pending !== null;
  const showPlaceholder = Boolean(connectionId) && !metrics && !error;
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const lastAttempt = useRef(attempt);
  const lastRefreshRevision = useRef(refreshRevision);

  const options = useMemo(() => [...new Set(buckets.filter(Boolean))], [buckets]);

  useEffect(() => {
    if (!connectionId || missingPeriod) {
      setPending(null);
      return;
    }
    let cancelled = false;
    // Range/bucket switches can reuse the server cache; explicit sync and the
    // panel refresh button must bypass it so the chart matches the freshly
    // fetched quota totals instead of showing stale class totals for 5 minutes.
    const manual = attempt !== lastAttempt.current;
    const forceRefresh = manual || refreshRevision !== lastRefreshRevision.current;
    lastAttempt.current = attempt;
    lastRefreshRevision.current = refreshRevision;
    // The page toolbar already signals a full sync. Only spin here for a local click.
    setPending(manual ? "manual" : "external");
    setResult((previous) => previous?.scope === scope ? previous : null);
    api
      .metrics(connectionId, range, bucket === "all" ? "" : bucket, forceRefresh)
      .then(({ metrics }) => {
        if (!cancelled) setResult({ scope, metrics, error: null });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setResult({ scope, metrics: null, error: messageOf(cause) });
      })
      .finally(() => {
        if (!cancelled) setPending(null);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, range, bucket, attempt, refreshRevision, scope, missingPeriod]);

  const points = metrics?.points ?? [];
  const series: Series[] =
    tab === "storage"
      ? [{ label: t("存储"), color: "var(--accent-storage)", value: (point) => point.storageBytes }]
      : tab === "objects"
        ? [{ label: t("对象数"), color: "var(--brand)", value: (point) => point.objectCount }]
        : tab === "operations"
          ? [
              { label: "Class A", color: "var(--accent-write)", value: (point) => point.classA },
              { label: "Class B", color: "var(--accent-read)", value: (point) => point.classB },
            ]
          : [
              { label: t("上传"), color: "var(--accent-write)", value: (point) => point.bytesUpload },
              { label: t("下载"), color: "var(--accent-read)", value: (point) => point.bytesDownload },
            ];

  // The rate toggle belongs to Operations. Switching to another tab must not
  // keep dividing storage/object/bandwidth values by seconds.
  const rateActive = tab === "operations" && rate;
  const formatter =
    tab === "storage" ? formatStorage : tab === "bandwidth"
      ? formatBytes
      : rateActive
        ? formatRate
        : formatNumber;

  const summaryItems = useMemo<Array<{ label: string; value: string }>>(() => {
    if (points.length === 0) return [];
    if (tab === "storage") {
      const vals = points.map((p) => p.storageBytes);
      const latest = vals[vals.length - 1] ?? 0;
      const peak = Math.max(...vals);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const delta = latest - (vals[0] ?? 0);
      return [
        { label: t("最新存储"), value: formatStorage(latest) },
        { label: t("区间峰值"), value: formatStorage(peak) },
        { label: t("区间均值"), value: formatStorage(avg) },
        {
          label: t("区间变化"),
          value: `${delta >= 0 ? "+" : "−"}${formatStorage(Math.abs(delta))}`,
        },
      ];
    }
    if (tab === "objects") {
      const vals = points.map((p) => p.objectCount);
      const latest = vals[vals.length - 1] ?? 0;
      const peak = Math.max(...vals);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const delta = latest - (vals[0] ?? 0);
      return [
        { label: t("最新对象数"), value: formatNumber(latest) },
        { label: t("区间峰值"), value: formatNumber(peak) },
        { label: t("区间均值"), value: formatNumber(avg) },
        {
          label: t("区间变化"),
          value: `${delta >= 0 ? "+" : "−"}${formatNumber(Math.abs(delta))}`,
        },
      ];
    }
    if (tab === "operations") {
      const sumA = points.reduce((s, p) => s + p.classA, 0);
      const sumB = points.reduce((s, p) => s + p.classB, 0);
      const peakRaw = Math.max(...points.map((p) => p.classA + p.classB));
      return [
        { label: t("Class A 总计"), value: formatNumber(sumA) },
        { label: t("Class B 总计"), value: formatNumber(sumB) },
        { label: t("Class A + B"), value: formatNumber(sumA + sumB) },
        {
          label: t(rate ? "峰值速率" : "峰值小时"),
          value: rateActive ? `${formatRate(peakRaw / 3600)}/s` : formatNumber(peakRaw),
        },
      ];
    }
    const up = points.reduce((s, p) => s + p.bytesUpload, 0);
    const down = points.reduce((s, p) => s + p.bytesDownload, 0);
    const peak = Math.max(...points.map((p) => p.bytesUpload + p.bytesDownload));
    return [
      { label: t("上传流量"), value: formatBytes(up) },
      { label: t("下载流量"), value: formatBytes(down) },
      { label: t("总流量"), value: formatBytes(up + down) },
      { label: t("峰值小时"), value: formatBytes(peak) },
    ];
  }, [points, tab, rateActive, t]);

  return (
    <div className="space-y-4">
      <Card className="overview-card gap-0 overflow-hidden py-0">
        <CardHeader className="grid-rows-1 border-b border-border/60 px-5 py-3 [.border-b]:pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {TABS.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={tab === value}
                  data-optical-pill="fixed"
                  // `font-medium` is shared by both states: bolding only the
                  // active tab changes its text metrics, so the tab the user
                  // just clicked (and the ones after it) jumps sideways.
                  className={cn(
                    "inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-2.5 text-xs font-medium transition-colors",
                    tab === value
                      ? "bg-foreground/[0.08] text-foreground dark:bg-white/[0.09]"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setTab(value)}
                >
                  {t(
                    value === "storage"
                      ? "存储"
                      : value === "operations"
                        ? "操作"
                        : value === "objects"
                          ? "对象"
                          : "带宽",
                  )}
                </button>
              ))}
            </div>

            {tab === "operations" ? (
              <SegmentedControl
                value={rate ? "rate" : "count"}
                onChange={(next) => setRate(next === "rate")}
                options={[
                  { value: "count", label: t("计数") },
                  { value: "rate", label: t("速率") },
                ]}
                ariaLabel={t("显示方式")}
              />
            ) : null}

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {options.length > 1 && !lockedBucket ? (
                <Select
                  value={bucket}
                  onValueChange={(value) => setSelection({ connectionId, bucket: value })}
                >
                  <SelectTrigger size="sm" className="w-32 rounded-lg py-0 text-xs" aria-label={t("Bucket")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("全部桶")}</SelectItem>
                    {options.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}

              <SegmentedControl
                value={range}
                onChange={setRange}
                options={(["24h", "7d", "30d", "mtd"] as const).map((value) => ({
                  value,
                  label: value === "mtd" ? t("本周期") : t(value),
                }))}
                ariaLabel={t("时间范围")}
              />

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className={cn("rounded-lg text-muted-foreground hover:text-foreground",
                  loading && "disabled:pointer-events-auto disabled:opacity-100")}
                aria-label={t("刷新")}
                aria-busy={loading}
                onClick={() => setAttempt((value) => value + 1)}
                disabled={loading || missingPeriod}
              >
                <RefreshIcon busy={pending === "manual"} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="rounded-lg text-muted-foreground hover:text-foreground"
                aria-label={t("全屏")}
                onClick={() => setFullscreen(true)}
                disabled={!metrics}
              >
                <Maximize2 className="size-3.5" />
              </Button>
            </div>
          </div>
        </CardHeader>

        <div className="grid grid-cols-2 divide-y border-b border-border/60 bg-muted/20 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          {showPlaceholder
            ? Array.from({ length: 4 }, (_, idx) => (
                <div key={idx} className="data-placeholder flex min-w-0 flex-col gap-0.5 px-5 py-3">
                  <Skeleton className="my-0.5 h-3 w-16 max-w-full" />
                  <Skeleton className="my-0.5 h-4 w-20 max-w-full" />
                </div>
              ))
            : summaryItems.length > 0
              ? summaryItems.map((item) => (
                  <div key={item.label} className="data-refresh-in min-w-0 px-5 py-3">
                    <p className="truncate text-xs leading-4 text-muted-foreground">{item.label}</p>
                    <KpiValue compact value={item.value} className="mt-0.5" />
                  </div>
                ))
              : Array.from({ length: 4 }, (_, idx) => (
                  <div key={idx} className="min-w-0 px-5 py-3">
                    <p className="truncate text-xs leading-4 text-muted-foreground">—</p>
                    <KpiValue compact value="—" className="mt-0.5 text-muted-foreground/60" />
                  </div>
                ))}
        </div>

        <CardContent className="px-5 py-4" aria-busy={loading || showPlaceholder}>
          <div className="mb-2 flex min-h-4 flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs leading-4 text-muted-foreground">
            {points.length > 0 && series.length > 1
              ? series.map((item) => (
                  <span key={item.label} className="inline-flex items-center gap-1.5">
                    <span data-slot="status-dot" className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
                    <span>{item.label}</span>
                    {rateActive ? <span className="opacity-70">/s</span> : null}
                  </span>
                ))
              : null}
          </div>
          {showPlaceholder ? (
            <div className="data-placeholder flex w-full flex-col justify-between gap-2 p-1.5" style={CHART_PLACEHOLDER} aria-busy="true">
              <Skeleton className="min-h-0 w-full flex-1 rounded-lg opacity-65" />
              <div className="flex shrink-0 justify-between">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          ) : missingPeriod ? (
            <div className="flex flex-col items-center justify-center gap-2 text-sm text-muted-foreground" style={CHART_PLACEHOLDER}>
              <span>{error}</span>
              {onConfigure ? (
                <Button type="button" variant="outline" size="sm" onClick={onConfigure}>{t("用量与额度")}</Button>
              ) : null}
            </div>
          ) : error ? (
            <ErrorState
              compact
              title={t("无法加载监控数据")}
              detail={error}
              style={CHART_PLACEHOLDER}
              actions={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    {t("重试")}
                  </Button>
                  {onConfigure ? (
                    <Button type="button" variant="outline" size="sm" onClick={onConfigure}>
                      {t("配置 Analytics Token")}
                    </Button>
                  ) : null}
                </>
              }
            />
          ) : points.length === 0 ? (
            <div className="data-empty-in flex w-full items-center justify-center p-1.5 text-sm text-muted-foreground" style={CHART_PLACEHOLDER}>
              {t("这个时间范围内没有数据。")}
            </div>
          ) : (
            <MetricChart
              key={`${tab}-${range}-${bucket}-${rateActive ? "rate" : "count"}`}
              points={points}
              series={series}
              kind={tab === "operations" || tab === "bandwidth" ? "bar" : "line"}
              quota={tab === "storage" && quotaStorage > 0 ? quotaStorage : undefined}
              rate={rateActive}
              formatValue={formatter}
            />
          )}
        </CardContent>
      </Card>

      <Dialog
        open={fullscreen}
        title={t(tab === "storage" ? "存储" : tab === "operations" ? "操作" : tab === "objects" ? "对象" : "带宽")}
        onClose={() => setFullscreen(false)}
        className="sm:max-w-6xl"
        footer={
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setFullscreen(false)}>
              {t("关闭")}
            </Button>
          </div>
        }
      >
        {metrics && points.length > 0 ? (
          <MetricChart
            key={`${tab}-${range}-${bucket}-full-${rateActive ? "rate" : "count"}`}
            points={points}
            series={series}
            kind={tab === "operations" || tab === "bandwidth" ? "bar" : "line"}
            quota={tab === "storage" && quotaStorage > 0 ? quotaStorage : undefined}
            rate={rateActive}
            formatValue={formatter}
            expanded
          />
        ) : null}
      </Dialog>
    </div>
  );
}
