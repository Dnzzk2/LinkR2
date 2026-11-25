import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import type { UseUploadsApi } from "@/hooks/useUploads";

/** Conflict prompt shown before a batch overwrites or renames existing keys. */
export function UploadDialogs({ uploads }: { uploads: UseUploadsApi }) {
  const { t } = useI18n();
  const { pendingUpload, setPendingUpload, lastPendingUpload, resolvePendingUpload } = uploads;

  return (
    <>
  <Dialog
    open={pendingUpload !== null}
    title={t("存在同名文件")}
    onClose={() => setPendingUpload(null)}
    footer={
      <div className="flex w-full flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPendingUpload(null)}
        >
          {t("取消")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => resolvePendingUpload("skip")}
        >
          {t("跳过同名")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => resolvePendingUpload("rename")}
        >
          {t("自动重命名")}
        </Button>
        <Button type="button" onClick={() => resolvePendingUpload("overwrite")}>
          {t("覆盖")}
        </Button>
      </div>
    }
  >
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        {t("目标目录已有 {count} 个同名文件。选择处理方式后开始上传。", {
          count: lastPendingUpload?.conflicts.length ?? 0,
        })}
      </p>
      <div className="max-h-40 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs">
        {lastPendingUpload?.conflicts.slice(0, 12).map((path) => (
          <p key={path} className="truncate py-0.5">
            {path}
          </p>
        ))}
        {lastPendingUpload && lastPendingUpload.conflicts.length > 12 ? (
          <p className="py-0.5 text-muted-foreground">
            {t("…还有 {count} 个", { count: lastPendingUpload.conflicts.length - 12 })}
          </p>
        ) : null}
      </div>
    </div>
  </Dialog>
    </>
  );
}
