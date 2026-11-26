import { AlertCircle, LoaderCircle, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ArchiveJob } from "@/types";

/** Corner notice for the streamed ZIP download. */
export function ArchiveJobNotice({
  job,
  onCancel,
  onDismiss,
}: {
  job: ArchiveJob;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();

  return (
    <div className="fixed right-4 bottom-20 z-[60] w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover p-3 text-sm shadow-lg">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          {job.status === "running" ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <AlertCircle className="size-4 text-destructive" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {job.status === "running"
              ? t("正在打包 {count} 个文件", { count: job.count })
              : t("打包失败")}
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
            {job.status === "running"
              ? t("已接收 {size}", { size: formatBytes(job.bytes) })
              : job.error}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={job.status === "running" ? t("取消打包") : t("关闭")}
          onClick={job.status === "running" ? onCancel : onDismiss}
        >
          <X />
        </Button>
      </div>
    </div>
  );
}
