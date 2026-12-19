import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/lib/i18n";

/**
 * Page-shaped placeholder for lazily loaded view chunks. Replaces the old
 * `Suspense fallback={null}` so the first visit to a screen keeps its layout
 * rhythm instead of painting an empty hole.
 */
export function ViewLoading() {
  const { t } = useI18n();
  return (
    <div className="space-y-5" aria-busy="true">
      <span className="sr-only">{t("加载中…")}</span>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <Skeleton className="h-8 w-28 rounded-lg" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24 rounded-lg" />
          <Skeleton className="h-8 w-28 rounded-lg" />
        </div>
      </div>
      <div className="bento-card grid grid-cols-2 divide-y divide-border/60 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="px-6 py-5">
            <div className="flex items-center gap-2">
              <Skeleton className="size-6 rounded-[7px]" />
              <Skeleton className="h-3 w-16 rounded-full" />
            </div>
            <Skeleton className="mt-3 h-[26px] w-20 rounded-md" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {[0, 1].map((index) => (
          <div key={index} className="overview-card p-5">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-24 rounded" />
              <Skeleton className="h-6 w-16 rounded-full" />
            </div>
            <Skeleton className="mt-4 h-44 w-full rounded-xl" />
          </div>
        ))}
      </div>
    </div>
  );
}
