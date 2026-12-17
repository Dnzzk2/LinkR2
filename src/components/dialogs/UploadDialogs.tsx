import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import type { UseUploadsApi } from "@/hooks/useUploads";

/** Conflict prompt shown before a batch overwrites or renames existing keys. */
export function UploadDialogs({ uploads }: { uploads: UseUploadsApi }) {
  const { t } = useI18n();
  const {
    pendingUpload,
    setPendingUpload,
    lastPendingUpload,
    resolvePendingUpload,
    pendingRoute,
    lastPendingRoute,
    resolvePendingRoute,
  } = uploads;
  const remoteConflictCount = lastPendingUpload
    ? (lastPendingUpload.remoteConflicts?.length ?? lastPendingUpload.conflicts.length)
    : 0;
  const duplicatePathCount = lastPendingUpload?.duplicatePaths?.length ?? 0;

  return (
    <>
  <Dialog
    open={pendingRoute !== null}
    title={t("切换上传目标？")}
    onClose={() => resolvePendingRoute(false)}
    footer={
      <div className="flex w-full flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => resolvePendingRoute(false)}
        >
          {t("取消")}
        </Button>
        <Button type="button" onClick={() => resolvePendingRoute(true)}>
          {t("继续上传")}
        </Button>
      </div>
    }
  >
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        {t("本次上传的目标与当前浏览位置不同。确认后才会检查同名文件并开始写入。")}
      </p>
      {lastPendingRoute ? (
        <div className="space-y-1 rounded-md bg-muted p-2 text-xs">
          <p>
            <span className="text-muted-foreground">{t("目标连接")}：</span>
            {lastPendingRoute.target.connection.name}
          </p>
          <p>
            <span className="text-muted-foreground">{t("目标存储桶")}：</span>
            {lastPendingRoute.target.bucket}
          </p>
          <p>
            <span className="text-muted-foreground">{t("目录")}：</span>
            {`/${lastPendingRoute.prefix}`}
          </p>
          <p>
            <span className="text-muted-foreground">{t("原因")}：</span>
            {lastPendingRoute.reason}
          </p>
        </div>
      ) : null}
      <p className="text-muted-foreground">
        {t("文件的相对目录会保留。取消后不会写入任何对象。")}
      </p>
    </div>
  </Dialog>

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
      {remoteConflictCount > 0 ? (
        <p className="text-muted-foreground">
          {t("目标目录已有 {count} 个同名文件。选择处理方式后开始上传。", {
            count: remoteConflictCount,
          })}
        </p>
      ) : null}
      {duplicatePathCount > 0 ? (
        <>
          <p className="text-muted-foreground">
            {t("本批输入中有 {count} 个重复的目标路径。", { count: duplicatePathCount })}
          </p>
          <p className="text-muted-foreground">
            {t("同批重复路径在跳过或覆盖时只上传一份；自动重命名会为每份生成唯一名称。")}
          </p>
        </>
      ) : null}
      <ScrollArea
        className="max-h-40 rounded-md bg-muted"
        viewportClassName="p-2 pr-5 font-mono text-xs"
      >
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
      </ScrollArea>
    </div>
  </Dialog>
    </>
  );
}
