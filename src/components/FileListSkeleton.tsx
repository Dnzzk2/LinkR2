import { useI18n } from "@/lib/i18n";
import { Skeleton } from "@/components/ui/skeleton";

export function FileListSkeleton({
  rows = 6,
  viewMode = "list",
}: {
  rows?: number;
  viewMode?: "list" | "grid";
}) {
  const { t } = useI18n();
  if (viewMode === "grid") {
    return (
      <div
        className="file-list mt-4 space-y-4"
        role="status"
        aria-label={t("加载文件列表")}
        aria-busy="true"
      >
        {rows > 0 ? (
          <>
            <div className="flex items-center justify-between px-0.5">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3.5 w-16" />
            </div>
            <div className="loading-enter grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {Array.from({ length: Math.max(rows, 8) }, (_, index) => (
                <div key={index} className="space-y-2">
                  <div className="aspect-[4/3] w-full animate-pulse rounded-xl bg-muted/55 ring-1 ring-border/45" />
                  <div className="space-y-1.5 px-0.5">
                    <Skeleton
                      className="h-3"
                      style={{ width: `${55 + ((index * 13) % 35)}%` }}
                    />
                    <Skeleton className="h-2.5 w-16" />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="min-h-[320px]" aria-hidden="true" />
        )}
      </div>
    );
  }

  return (
    <div
      className="file-list mt-4 overflow-hidden rounded-xl border border-border bg-card"
      role="status"
      aria-label={t("加载文件列表")}
      aria-busy="true"
    >
      <div className="flex items-center gap-3 border-b border-border bg-muted/30 px-4 py-3 text-xs font-medium text-muted-foreground">
        <span className="w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">{t("名称")}</span>
        <span className="w-14 shrink-0 text-right">{t("大小")}</span>
        <span className="hidden w-20 shrink-0 sm:block">{t("修改时间")}</span>
        <span className="w-6 shrink-0" aria-hidden="true" />
      </div>

      {rows > 0 ? (
        <div className="loading-enter">
          {Array.from({ length: rows }, (_, index) => (
            <div
              key={index}
              className="flex items-center gap-3 border-b border-border/40 px-4 py-3 last:border-0"
            >
              <Skeleton className="size-4 shrink-0" />
              <Skeleton className="size-4 shrink-0 rounded" />
              <Skeleton
                className="h-3"
                style={{ width: `${42 + ((index * 17) % 32)}%` }}
              />
              <Skeleton className="ml-auto h-3 w-10 shrink-0" />
              <Skeleton className="hidden h-3 w-20 shrink-0 sm:block" />
              <Skeleton className="size-6 shrink-0 rounded-md" />
            </div>
          ))}
        </div>
      ) : (
        <div className="min-h-[320px]" aria-hidden="true" />
      )}
    </div>
  );
}
