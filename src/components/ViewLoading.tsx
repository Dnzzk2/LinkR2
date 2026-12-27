import { FileListSkeleton } from "@/components/FileListSkeleton";
import { LocalSpaceLoadingSkeleton } from "@/components/LocalSpacePlaceholders";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/lib/i18n";
import { readStoredLocalViewMode } from "@/lib/localSort";
import { cn } from "@/lib/utils";

export type ViewLoadingVariant =
  | "local"
  | "files"
  | "usage"
  | "bucket-usage"
  | "activity"
  | "preferences";

const ACTIVITY_ROW_GRID =
  "grid items-center gap-x-3 grid-cols-[20px_104px_minmax(0,1fr)_64px_24px] sm:grid-cols-[20px_112px_minmax(0,1fr)_72px_68px_26px] md:grid-cols-[20px_112px_minmax(0,1fr)_136px_74px_68px_26px]";

const USAGE_BOARD_GRID =
  "grid grid-cols-[minmax(160px,1.2fr)_repeat(3,minmax(0,1fr))_76px_64px] items-center gap-4";

function MetricsChartCardSkeleton() {
  return (
    <div className="overview-card p-5" aria-hidden="true">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1.5">
          <Skeleton className="h-4 w-24 rounded" />
          <Skeleton className="h-3 w-40 rounded" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-28 rounded-lg" />
          <Skeleton className="h-7 w-24 rounded-lg" />
        </div>
      </div>
      <div className="mt-4 flex h-44 items-end gap-1.5 rounded-xl bg-muted/20 px-3 pt-4 pb-2">
        {Array.from({ length: 24 }, (_, idx) => (
          <Skeleton
            key={idx}
            className="flex-1 rounded-[3px]"
            style={{ height: `${20 + ((idx * 23) % 68)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function QuotaKpiRowSkeleton() {
  return (
    <div className="grid gap-5 md:grid-cols-3" aria-hidden="true">
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="overview-card p-5">
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-[7px]" />
            <Skeleton className="h-3 w-24 rounded-full" />
          </div>
          <div className="mt-3.5 flex items-baseline justify-between gap-2">
            <Skeleton className="h-7 w-20 rounded-md" />
            <Skeleton className="h-3 w-14 rounded-full" />
          </div>
          <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
        </div>
      ))}
    </div>
  );
}

/**
 * Page-shaped placeholder for lazily loaded view chunks so each screen keeps
 * its own layout rhythm instead of reusing a generic overview skeleton.
 */
export function ViewLoading({
  variant = "usage",
}: {
  variant?: ViewLoadingVariant;
}) {
  const { t } = useI18n();

  if (variant === "local") {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        aria-busy="true"
      >
        <span className="sr-only">{t("加载中…")}</span>
        <div
          className="data-placeholder app-stage-rail shrink-0 px-5 pt-4 pb-3 md:px-7"
          aria-hidden="true"
        >
          <div className="flex min-h-8 items-center justify-between gap-3">
            <Skeleton className="h-8 w-full min-w-[116px] max-w-[240px] rounded-lg" />
            <div className="flex shrink-0 items-center gap-1.5">
              <Skeleton className="h-8 w-20 rounded-lg" />
              <Skeleton className="h-8 w-[104px] rounded-lg" />
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-8 w-16 rounded-lg" />
            </div>
          </div>
        </div>
        <div className="app-stage-rail min-h-0 flex-1 px-5 pt-1 pb-20 md:px-7">
          <LocalSpaceLoadingSkeleton viewMode={readStoredLocalViewMode()} />
        </div>
      </div>
    );
  }

  if (variant === "files") {
    return (
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        aria-busy="true"
      >
        <span className="sr-only">{t("加载中…")}</span>
        <div
          className="data-placeholder app-stage-rail shrink-0 px-5 pt-4 pb-3 md:px-7"
          aria-hidden="true"
        >
          <div className="flex min-h-8 items-center justify-between gap-3">
            <Skeleton className="h-8 w-full min-w-[128px] max-w-[260px] rounded-lg" />
            <div className="flex shrink-0 items-center gap-1.5">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-8 w-16 rounded-lg" />
            </div>
          </div>
        </div>
        <div className="app-stage-rail min-h-0 flex-1 px-5 pt-1 pb-20 md:px-7">
          <FileListSkeleton rows={10} viewMode="grid" className="mt-0" />
        </div>
      </div>
    );
  }

  if (variant === "bucket-usage") {
    return (
      <div className="data-placeholder space-y-5" aria-busy="true">
        <span className="sr-only">{t("加载中…")}</span>
        <div className="flex min-h-8 items-center justify-between gap-3" aria-hidden="true">
          <Skeleton className="h-4 w-44 rounded-full" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-16 rounded-lg" />
            <Skeleton className="h-8 w-16 rounded-lg" />
          </div>
        </div>
        <QuotaKpiRowSkeleton />
        <MetricsChartCardSkeleton />
      </div>
    );
  }

  if (variant === "activity") {
    return (
      <div className="data-placeholder space-y-5" aria-busy="true">
        <span className="sr-only">{t("加载中…")}</span>
        <div className="flex min-h-8 items-center justify-between gap-3" aria-hidden="true">
          <Skeleton className="h-4 w-40 rounded-full" />
          <Skeleton className="h-8 w-16 rounded-lg" />
        </div>
        <section className="overview-card overflow-hidden" aria-hidden="true">
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/60 px-5 py-3">
            <Skeleton className="h-8 w-full min-w-[160px] sm:max-w-72 rounded-lg" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-8 w-36 rounded-lg" />
              <Skeleton className="h-8 w-32 rounded-lg" />
              <Skeleton className="size-8 rounded-lg" />
            </div>
          </div>
          <div className="border-b border-border/75 bg-slate-50/75 dark:border-white/[0.08] dark:bg-[#101115]">
            <div className="flex items-center justify-between gap-4 border-b border-border/50 px-5 py-2 dark:border-white/[0.05]">
              <Skeleton className="h-3 w-36 rounded-full" />
              <Skeleton className="hidden h-3 w-52 rounded-full sm:block" />
            </div>
            <div className={cn(ACTIVITY_ROW_GRID, "px-5 py-2")}>
              <span />
              <Skeleton className="h-3 w-10 rounded" />
              <Skeleton className="h-3 w-16 rounded" />
              <Skeleton className="hidden h-3 w-12 rounded md:block" />
              <Skeleton className="ml-auto hidden h-3 w-10 rounded sm:block" />
              <Skeleton className="ml-auto h-3 w-10 rounded" />
              <span />
            </div>
          </div>
          <div className="divide-y divide-border/50">
            {Array.from({ length: 7 }, (_, index) => (
              <div key={index} className={cn(ACTIVITY_ROW_GRID, "px-5 py-3")}>
                <Skeleton className="size-3.5 rounded-full" />
                <Skeleton className="h-5 w-16 rounded-md" />
                <Skeleton
                  className="h-3.5 max-w-64 rounded"
                  style={{ width: `${45 + ((index * 15) % 40)}%` }}
                />
                <Skeleton className="hidden h-3 w-20 rounded md:block" />
                <Skeleton className="ml-auto hidden h-3 w-12 rounded sm:block" />
                <Skeleton className="ml-auto h-3 w-14 rounded" />
                <span className="size-5" />
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  if (variant === "preferences") {
    return (
      <div className="space-y-6" aria-busy="true">
        <span className="sr-only">{t("加载中…")}</span>
        <div
          className="flex items-center border-b border-border/55 pb-4 dark:border-white/[0.07]"
          aria-hidden="true"
        >
          <Skeleton className="h-8 w-80 max-w-full rounded-lg" />
        </div>
        <div
          className="divide-y divide-border/55 dark:divide-white/[0.07]"
          aria-hidden="true"
        >
          {[3, 2].map((rowCount, sectionIndex) => (
            <section
              key={sectionIndex}
              className="grid grid-cols-1 items-start gap-x-8 gap-y-3 py-7 first:pt-0 last:pb-0 lg:grid-cols-[232px_minmax(0,1fr)]"
            >
              <div className="space-y-2 pt-1">
                <Skeleton className="h-4 w-28 rounded" />
                <Skeleton className="h-3 w-48 max-w-full rounded-full" />
                <Skeleton className="h-3 w-36 max-w-full rounded-full" />
              </div>
              <div className="overview-card divide-y divide-border/60 overflow-hidden dark:divide-white/[0.06]">
                {Array.from({ length: rowCount }, (_, rowIndex) => (
                  <div
                    key={rowIndex}
                    className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton className="h-3.5 w-24 rounded" />
                      <Skeleton className="h-3 w-56 max-w-full rounded-full" />
                    </div>
                    <Skeleton className="h-8 w-36 shrink-0 rounded-lg" />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    );
  }

  // "usage"
  return (
    <div className="data-placeholder space-y-5" aria-busy="true">
      <span className="sr-only">{t("加载中…")}</span>
      <div className="flex min-h-8 items-center justify-between gap-3" aria-hidden="true">
        <Skeleton className="h-4 w-48 rounded-full" />
        <Skeleton className="h-8 w-24 rounded-lg" />
      </div>
      <QuotaKpiRowSkeleton />
      <MetricsChartCardSkeleton />
      <section className="overview-card overflow-hidden" aria-hidden="true">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-16 rounded" />
            <Skeleton className="h-5 w-7 rounded-full" />
          </div>
          <Skeleton className="h-3 w-32 rounded-full" />
        </div>
        <div className="overflow-x-auto">
          <div className="min-w-[740px]">
            <div className={cn(USAGE_BOARD_GRID, "border-b border-border/60 bg-muted/20 px-5 py-2")}>
              <Skeleton className="h-3 w-12 rounded" />
              <Skeleton className="h-3 w-12 rounded" />
              <Skeleton className="h-3 w-14 rounded" />
              <Skeleton className="h-3 w-14 rounded" />
              <Skeleton className="h-3 w-10 rounded" />
              <span />
            </div>
            <div className="divide-y divide-border/50">
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className={cn(USAGE_BOARD_GRID, "px-5 py-3.5")}>
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-28 rounded" />
                    <Skeleton className="h-3 w-20 rounded-full" />
                  </div>
                  <Skeleton className="h-2 w-full rounded-full" />
                  <Skeleton className="h-2 w-full rounded-full" />
                  <Skeleton className="h-2 w-full rounded-full" />
                  <Skeleton className="h-5 w-14 rounded-full" />
                  <Skeleton className="ml-auto h-7 w-12 rounded-lg" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
