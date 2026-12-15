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
          <div className="loading-enter -mx-2 grid grid-cols-[repeat(auto-fill,108px)] justify-between gap-x-4 gap-y-5">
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
