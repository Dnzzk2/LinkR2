import { useI18n } from "@/lib/i18n";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function FileListSkeleton({
  rows = 6,
  viewMode = "list",
  className,
}: {
  rows?: number;
  viewMode?: "list" | "grid";
  className?: string;
}) {
  const { t } = useI18n();
  if (viewMode === "grid") {
    return (
      <div
        className={cn("file-list mt-4 space-y-4", className)}
        role="status"
        aria-label={t("加载文件列表")}
        aria-busy="true"
      >
        {rows > 0 ? (
          <div className="loading-enter -mx-2 grid grid-cols-[repeat(auto-fill,108px)] justify-start gap-x-5 gap-y-5">
            {Array.from({ length: Math.max(rows, 10) }, (_, slot) => slot).map((slot) => (
              <div key={`grid-skel-${slot}`} className="flex flex-col items-center">
                <div className="rounded-xl p-2">
                  <div className="size-[92px] animate-pulse rounded-lg bg-muted/55" />
                </div>
                <div className="mt-2 flex w-full flex-col items-center gap-1">
                  <Skeleton
                    className="my-0.5 h-3.5"
                    style={{ width: `${46 + ((slot * 13) % 34)}%` }}
                  />
                  <Skeleton className="my-0.5 h-3 w-10" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="min-h-[320px]" aria-hidden="true" />
        )}
      </div>
    );
  }

  return (
    <div className={cn("file-list min-w-0", className)}>
      {rows > 0 ? (
        <FileTableSkeleton label={t("加载文件列表")} rows={rows} />
      ) : (
        <div className="min-h-[320px]" aria-busy="true" />
      )}
    </div>
  );
}

export function FileTableSkeleton({ label, rows }: { label: string; rows: number }) {
  const { t } = useI18n();
  return (
    <div
      className="data-placeholder overflow-hidden rounded-xl border border-border/80 bg-card"
      role="status"
      aria-label={label}
      aria-busy="true"
    >
      <span className="sr-only">{t("加载中…")}</span>
      <div
        className="grid grid-cols-[28px_minmax(0,1fr)_88px_72px] items-center gap-3 border-b border-border/60 bg-muted/25 px-3.5 py-2.5 md:grid-cols-[28px_minmax(0,1fr)_96px_112px_72px_96px]"
        aria-hidden="true"
      >
        <Skeleton className="size-4 rounded-[4px]" />
        <Skeleton className="h-3 w-12 rounded" />
        <Skeleton className="hidden h-3 w-10 rounded md:block" />
        <Skeleton className="h-3 w-14 rounded" />
        <Skeleton className="ml-auto h-3 w-8 rounded" />
        <Skeleton className="hidden h-3 w-14 rounded md:block" />
      </div>
      <div className="divide-y divide-border/45" aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="grid grid-cols-[28px_minmax(0,1fr)_88px_72px] items-center gap-3 px-3.5 py-3 md:grid-cols-[28px_minmax(0,1fr)_96px_112px_72px_96px]"
          >
            <Skeleton className="size-4 rounded-[4px]" />
            <div className="flex min-w-0 items-center gap-2.5">
              <Skeleton className="size-4 shrink-0 rounded" />
              <Skeleton
                className="h-3.5 rounded"
                style={{ width: `${38 + ((index * 17) % 38)}%` }}
              />
            </div>
            <Skeleton className="hidden h-3 w-14 rounded md:block" />
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="ml-auto h-3 w-12 rounded" />
            <Skeleton className="hidden h-3 w-16 rounded md:block" />
          </div>
        ))}
      </div>
    </div>
  );
}
