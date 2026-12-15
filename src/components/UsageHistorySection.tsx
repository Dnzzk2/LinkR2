import { useEffect, useId, useMemo, useState } from "react";
import { CircleAlert, Info, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedControl } from "@/components/SegmentedControl";
import { api } from "@/lib/api";
import { formatBytes, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ConnectionInfo, UsageMetrics } from "@/types";

type HistoryRange = "7d" | "30d" | "90d";

export type HistoryAccountOption = {
  key: string;
  label: string;
  hasAnalyticsToken: boolean;
  connection: ConnectionInfo;
};

type DailyBucket = {
  date: string;
  storageBytes: number;
  classA: number;
  classB: number;
};

function aggregateDaily(metrics: UsageMetrics | null): DailyBucket[] {
  if (!metrics || metrics.points.length === 0) return [];
  const map = new Map<string, DailyBucket>();
  for (const point of metrics.points) {
    const date = point.t.slice(0, 10);
    const existing = map.get(date);
    if (!existing) {
      map.set(date, {
        date,
        storageBytes: point.storageBytes,
        classA: point.classA,
        classB: point.classB,
      });
    } else {
      existing.storageBytes = Math.max(existing.storageBytes, point.storageBytes);
      existing.classA += point.classA;
      existing.classB += point.classB;
    }
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function StorageAreaChart({
  days,
  dateFormat,
}: {
  days: DailyBucket[];
  dateFormat: Intl.DateTimeFormat;
}) {
  const { t } = useI18n();
  const gradientId = useId();
  const [hover, setHover] = useState<{
    index: number;
    x: number;
    y: number;
    px: number;
    py: number;
    width: number;
  } | null>(null);

  if (days.length < 2) {
    return (
      <p className="flex h-36 items-center justify-center text-xs text-muted-foreground">
        {t("这个时间范围内没有数据。")}
      </p>
    );
  }

  const width = 720;
  const height = 144;
  const pad = 8;
  const max = Math.max(...days.map((d) => d.storageBytes));
  const min = Math.min(...days.map((d) => d.storageBytes));
  const span = Math.max(1, max - min);
  const step = width / Math.max(1, days.length - 1);
  // Keep axis labels on the same 25/50/75 gridlines the chart already draws.
  const yTicks = [0.25, 0.5, 0.75].map((fraction) => {
    const y = height * fraction;
    return {
      fraction,
      label: formatBytes(min + ((height - pad - y) / (height - pad * 2)) * span),
    };
  });
  const coords = days.map((point, index) => {
    const x = (index * step).toFixed(2);
    const y = (
      height -
      pad -
      ((point.storageBytes - min) / span) * (height - pad * 2)
    ).toFixed(2);
    return `${x},${y}`;
  });
  const line = `M${coords.join(" L")}`;

  const first = days[0];
  const last = days[days.length - 1];

  return (
    <>
      <div className="flex items-stretch gap-3">
        <div
          className="relative min-w-0 flex-1"
          onPointerLeave={() => setHover(null)}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width <= 0 || days.length < 2) return;
            const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
            const position = ratio * (days.length - 1);
            const before = Math.floor(position);
            const after = Math.min(days.length - 1, before + 1);
            const frac = position - before;
            const yAt = (bytes: number) => height - pad - ((bytes - min) / span) * (height - pad * 2);
            const y = yAt(days[before].storageBytes) * (1 - frac) + yAt(days[after].storageBytes) * frac;
            setHover({
              index: Math.min(days.length - 1, Math.round(position)),
              x: ratio * 100,
              y: (y / height) * 100,
              px: event.clientX - rect.left,
              py: event.clientY - rect.top,
              width: rect.width,
            });
          }}
        >
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            className="h-36 w-full"
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.2" />
                <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1={height * 0.25} x2={width} y2={height * 0.25} stroke="currentColor" strokeOpacity="0.06" strokeDasharray="3 3" />
            <line x1="0" y1={height * 0.5} x2={width} y2={height * 0.5} stroke="currentColor" strokeOpacity="0.06" strokeDasharray="3 3" />
            <line x1="0" y1={height * 0.75} x2={width} y2={height * 0.75} stroke="currentColor" strokeOpacity="0.06" strokeDasharray="3 3" />
            <path d={`${line} L${width},${height} L0,${height} Z`} fill={`url(#${gradientId})`} />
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
          {hover && days[hover.index] ? (
            <>
              <span
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--brand)]/35"
                style={{ left: `${hover.x}%` }}
              />
              <span
                className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--brand)] ring-2 ring-[var(--card)]"
                style={{ left: `${hover.x}%`, top: `${hover.y}%` }}
              />
              <div
                className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2 py-1 text-xs leading-none whitespace-nowrap text-background tabular-nums shadow-sm"
                style={{
                  left: Math.min(Math.max(hover.px, 52), Math.max(52, hover.width - 52)),
                  top: Math.max(2, hover.py - 10),
                }}
              >
                {dateFormat.format(new Date(`${days[hover.index].date}T00:00:00Z`))} ·{" "}
                {formatBytes(days[hover.index].storageBytes)}
              </div>
            </>
          ) : null}
        </div>
        <div className="relative h-36 w-12 shrink-0" aria-hidden="true">
          {yTicks.map((tick) => (
            <span
              key={tick.fraction}
              className="absolute right-0 -translate-y-1/2 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums"
              style={{ top: `${tick.fraction * 100}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>
      </div>
      <div className="mt-2.5 flex items-baseline justify-between text-xs text-muted-foreground tabular-nums">
        <span>{dateFormat.format(new Date(`${first.date}T00:00:00Z`))}</span>
        <span>{dateFormat.format(new Date(`${last.date}T00:00:00Z`))}</span>
      </div>
    </>
  );
}

function OpsBarChart({
  days,
  accessor,
  dateFormat,
  numberFormat,
  barColorClass = "bg-[var(--accent-write)]/75",
  barHoverClass = "bg-[var(--accent-write)]",
}: {
  days: DailyBucket[];
  accessor: (day: DailyBucket) => number;
  dateFormat: Intl.DateTimeFormat;
  numberFormat: Intl.NumberFormat;
  barColorClass?: string;
  barHoverClass?: string;
}) {
  const { t } = useI18n();
  const [hover, setHover] = useState<{
    index: number;
    px: number;
    py: number;
    width: number;
  } | null>(null);

  if (days.length === 0) {
    return (
      <p className="flex h-28 items-center justify-center text-xs text-muted-foreground">
        {t("这个时间范围内没有数据。")}
      </p>
    );
  }

  const values = days.map(accessor);
  const max = Math.max(1, ...values);
  const average = values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const first = days[0];
  const last = days[days.length - 1];

  return (
    <>
      <div
        className="relative"
        onPointerLeave={() => setHover(null)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || days.length === 0) return;
          const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
          const index = Math.min(days.length - 1, Math.round(ratio * (days.length - 1)));
          setHover({
            index,
            px: event.clientX - rect.left,
            py: event.clientY - rect.top,
            width: rect.width,
          });
        }}
      >
        <div
          className={cn(
            "chart-hatch flex h-28 items-end rounded-xl px-2 pt-2 pb-1",
            days.length > 45 ? "gap-[1.5px]" : "gap-[3px]",
          )}
          aria-hidden="true"
        >
          {days.map((day, index) => {
            const val = values[index];
            const pct = val <= 0 ? 3 : Math.max(6, (val / max) * 100);
            return (
              <span
                key={day.date}
                className={cn(
                  "min-w-0 flex-1 rounded-[3px] transition-colors duration-150",
                  hover?.index === index
                    ? barHoverClass
                    : val <= 0
                      ? "bg-muted"
                      : barColorClass,
                )}
                style={{ height: `${pct}%` }}
              />
            );
          })}
        </div>
        {average > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-foreground/25"
            style={{ bottom: `${Math.min(100, (average / max) * 100)}%` }}
          />
        ) : null}
        {hover && days[hover.index] ? (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2 py-1 text-xs leading-none whitespace-nowrap text-background tabular-nums shadow-sm"
            style={{
              left: Math.min(Math.max(hover.px, 48), Math.max(48, hover.width - 48)),
              top: Math.max(2, hover.py - 10),
            }}
          >
            {dateFormat.format(new Date(`${days[hover.index].date}T00:00:00Z`))} ·{" "}
            {numberFormat.format(values[hover.index])}
          </div>
        ) : null}
      </div>
      <div className="mt-2.5 flex items-baseline justify-between text-xs text-muted-foreground tabular-nums">
        <span>{dateFormat.format(new Date(`${first.date}T00:00:00Z`))}</span>
        <span>{dateFormat.format(new Date(`${last.date}T00:00:00Z`))}</span>
      </div>
    </>
  );
}

export function UsageHistorySection({
  accounts,
  defaultAccountKey,
  refreshRevision = 0,
  onConfigure,
}: {
  accounts: HistoryAccountOption[];
  defaultAccountKey: string;
  refreshRevision?: number;
  onConfigure: (connection: ConnectionInfo) => void;
}) {
  const { locale, t } = useI18n();
  const [range, setRange] = useState<HistoryRange>("30d");
  const [accountKey, setAccountKey] = useState<string>(defaultAccountKey);
  const [metrics, setMetrics] = useState<UsageMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [revealEpoch, setRevealEpoch] = useState(0);

  const selected =
    accounts.find((a) => a.key === accountKey) ??
    accounts.find((a) => a.key === defaultAccountKey) ??
    accounts[0];

  useEffect(() => {
    if (!selected) return;
    if (!selected.hasAnalyticsToken) {
      setMetrics(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .metrics(selected.connection.id, range, "")
      .then((res) => {
        if (!cancelled) {
          setMetrics(res.metrics);
          setRevealEpoch((epoch) => epoch + 1);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setMetrics(null);
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected?.connection.id, selected?.hasAnalyticsToken, range, attempt, refreshRevision]);

  const days = useMemo(() => aggregateDaily(metrics), [metrics]);
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
    [locale],
  );
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en"),
    [locale],
  );

  const storageFirst = days[0]?.storageBytes;
  const storageLast = days[days.length - 1]?.storageBytes;
  const storagePeak = days.length > 0 ? Math.max(...days.map((d) => d.storageBytes)) : 0;
  const storageDelta =
    storageFirst !== undefined && storageLast !== undefined ? storageLast - storageFirst : null;
  const storageDeltaPct =
    storageDelta !== null && storageFirst ? (storageDelta / storageFirst) * 100 : null;

  const totalClassA = days.reduce((sum, d) => sum + d.classA, 0);
  const totalClassB = days.reduce((sum, d) => sum + d.classB, 0);
  const daySpan = Math.max(1, days.length);

  if (!selected) return null;

  return (
    <section className="overview-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3.5">
        <div>
          <h2 className="text-[13px] font-semibold text-foreground">{t("历史趋势")}</h2>
          <p className="text-[11px] text-muted-foreground">
            {t("存储容量变化与 Class A / Class B 请求趋势")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {accounts.length > 1 ? (
            <Select value={selected.key} onValueChange={setAccountKey}>
              <SelectTrigger size="sm" className="h-7 w-40 py-0 text-xs" aria-label={t("账号")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((item) => (
                  <SelectItem key={item.key} value={item.key}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <SegmentedControl
            value={range}
            onChange={setRange}
            options={[
              { value: "7d", label: "7d" },
              { value: "30d", label: "30d" },
              { value: "90d", label: "90d" },
            ]}
            ariaLabel={t("时间范围")}
          />

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("刷新")}
            title={t("刷新")}
            onClick={() => setAttempt((v) => v + 1)}
            disabled={loading}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} />
          </Button>
        </div>
      </div>

      {!selected.hasAnalyticsToken ? (
        <div className="flex min-h-[430px] flex-col items-center justify-center gap-2.5 px-5 py-10 text-center">
          <Info className="size-5 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            {t("尚未配置 Cloudflare API Token")}
          </p>
          <p className="max-w-md text-xs text-muted-foreground">
            {t("配置包含 Account Analytics: Read 权限的 Cloudflare API Token 后，即可查看最近 7 / 30 / 90 天的存储容量和请求趋势。")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1"
            onClick={() => onConfigure(selected.connection)}
          >
            {t("配置 API Token")}
          </Button>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex min-h-[430px] flex-col items-center justify-center gap-2.5 bg-destructive/5 px-5 py-10 text-center"
        >
          <CircleAlert className="size-5 text-destructive" />
          <p className="text-sm font-medium text-destructive">
            {t("无法获取历史趋势数据")}
          </p>
          <p className="max-w-md text-xs text-muted-foreground">{error}</p>
          <div className="mt-1 flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAttempt((v) => v + 1)}
            >
              {t("重试")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onConfigure(selected.connection)}
            >
              {t("检查 API Token")}
            </Button>
          </div>
        </div>
      ) : !loading && days.length === 0 ? (
        <div className="flex min-h-[430px] flex-col items-center justify-center gap-2 px-5 py-10 text-center">
          <Info className="size-5 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            {t("所选时间范围内暂无 R2 活动数据")}
          </p>
          <p className="max-w-md text-xs text-muted-foreground">
            {t("新创建的存储桶或刚产生的请求在 Cloudflare 侧可能有短暂延迟，稍后刷新即可查看。")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1"
            onClick={() => setAttempt((v) => v + 1)}
          >
            {t("刷新")}
          </Button>
        </div>
      ) : (
        <div
          key={revealEpoch > 0 ? `history-${revealEpoch}` : "history-initial"}
          className={cn("divide-y divide-border/60", revealEpoch > 0 && "data-refresh-in")}
        >
          <div className="p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-[13px] font-medium text-foreground">{t("存储容量变化")}</h3>
                {!loading && storageDelta !== null ? (
                  <span className="text-xs font-medium text-foreground/85 tabular-nums">
                    {storageDelta >= 0 ? "↑" : "↓"} {formatBytes(Math.abs(storageDelta))}
                    {storageDeltaPct !== null ? (
                      <span className="ml-1 text-muted-foreground">
                        ({storageDelta >= 0 ? "+" : ""}
                        {storageDeltaPct.toFixed(1)}%)
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              {!loading && days.length > 0 ? (
                <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {t("最新")}{" "}
                    <strong className="font-medium text-foreground">
                      {formatBytes(storageLast ?? 0)}
                    </strong>
                  </span>
                  <span>
                    {t("峰值")}{" "}
                    <strong className="font-medium text-foreground">
                      {formatBytes(storagePeak)}
                    </strong>
                  </span>
                </div>
              ) : null}
            </div>

            {loading ? (
              <div>
                <Skeleton className="h-36 w-full rounded-md" />
                <div className="mt-2.5 flex justify-between">
                  <Skeleton className="h-3.5 w-14" />
                  <Skeleton className="h-3.5 w-14" />
                </div>
              </div>
            ) : (
              <StorageAreaChart days={days} dateFormat={dateFormat} />
            )}
          </div>

          <div className="grid grid-cols-1 divide-y divide-border/60 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            <div className="p-5">
              <div className="mb-3 flex min-h-10 items-baseline justify-between gap-2">
                <div>
                  <h3 className="text-[13px] font-medium text-foreground">{t("Class A 请求趋势")}</h3>
                  <p className="text-[11px] text-muted-foreground">{t("写入与列表")}</p>
                </div>
                {!loading && days.length > 0 ? (
                  <div className="text-right tabular-nums">
                    <span className="inline-block rounded-full bg-[var(--accent-write-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-write)]">
                      {numberFormat.format(totalClassA)}
                    </span>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {t("日均 {value}", {
                        value: numberFormat.format(Math.round(totalClassA / daySpan)),
                      })}
                    </p>
                  </div>
                ) : null}
              </div>

              {loading ? (
                <div>
                  <Skeleton className="h-28 w-full rounded-md" />
                  <div className="mt-2.5 flex justify-between">
                    <Skeleton className="h-3.5 w-14" />
                    <Skeleton className="h-3.5 w-14" />
                  </div>
                </div>
              ) : (
                <OpsBarChart
                  days={days}
                  accessor={(d) => d.classA}
                  dateFormat={dateFormat}
                  numberFormat={numberFormat}
                  barColorClass="bg-[var(--accent-write)]/65"
                  barHoverClass="bg-[var(--accent-write)]"
                />
              )}
            </div>

            <div className="p-5">
              <div className="mb-3 flex min-h-10 items-baseline justify-between gap-2">
                <div>
                  <h3 className="text-[13px] font-medium text-foreground">{t("Class B 请求趋势")}</h3>
                  <p className="text-[11px] text-muted-foreground">{t("读取与下载")}</p>
                </div>
                {!loading && days.length > 0 ? (
                  <div className="text-right tabular-nums">
                    <span className="inline-block rounded-full bg-[var(--accent-read-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-read)]">
                      {numberFormat.format(totalClassB)}
                    </span>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {t("日均 {value}", {
                        value: numberFormat.format(Math.round(totalClassB / daySpan)),
                      })}
                    </p>
                  </div>
                ) : null}
              </div>

              {loading ? (
                <div>
                  <Skeleton className="h-28 w-full rounded-md" />
                  <div className="mt-2.5 flex justify-between">
                    <Skeleton className="h-3.5 w-14" />
                    <Skeleton className="h-3.5 w-14" />
                  </div>
                </div>
              ) : (
                <OpsBarChart
                  days={days}
                  accessor={(d) => d.classB}
                  dateFormat={dateFormat}
                  numberFormat={numberFormat}
                  barColorClass="bg-[var(--accent-read)]/65"
                  barHoverClass="bg-[var(--accent-read)]"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
