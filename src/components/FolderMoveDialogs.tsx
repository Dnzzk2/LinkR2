import { CircleAlert } from "lucide-react";

import { Dialog } from "@/components/Dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useLastValue } from "@/hooks/useLastValue";
import type { UseFileActionsApi } from "@/hooks/useFileActions";
import { batchTransferOutcome } from "@/lib/batchTransfer";
import { sanitizeErrorDetail } from "@/lib/errorFeedback";
import { folderMoveCounts } from "@/lib/folderMove";
import { useI18n } from "@/lib/i18n";
import { baseOf } from "@/lib/paths";
import type { BatchTransferItem } from "@/types";

function NoticeItem({
  item,
  targetBucket,
  t,
}: {
  item: BatchTransferItem;
  targetBucket: string;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const status =
    item.status === "copy_failed"
      ? t("未复制")
      : item.status === "review_required"
        ? t("待核对")
        : item.status === "not_started"
          ? t("未执行")
          : t("已复制，未能确认原文件是否已删除");
  const detail = sanitizeErrorDetail(item.error);
  return (
    <div className="py-2.5 first:pt-2 last:pb-2">
      <p className="min-w-0 text-xs leading-[18px] font-medium text-foreground">
        {baseOf(item.from)}
      </p>
      <p className="mt-0.5 break-all text-[11px] leading-4 text-muted-foreground">
        {t("目标位置")}：{targetBucket}/{item.to}
      </p>
      <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-4 text-muted-foreground">
        <CircleAlert
          className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{status}</span>
      </p>
      {detail ? (
        <p className="mt-0.5 pl-5 text-[11px] leading-4 text-muted-foreground/80 [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
    </div>
  );
}

/** Conflict decision and per-item result for dragging files into a folder. */
export function FolderMoveDialogs({ actions }: { actions: UseFileActionsApi }) {
  const { t } = useI18n();
  const {
    pendingFolderMove,
    lastPendingFolderMove,
    resolveFolderMove,
    transferNotice,
    setTransferNotice,
  } = actions;
  const lastNotice = useLastValue(transferNotice);
  const conflict = lastPendingFolderMove;

  const outcome = lastNotice ? batchTransferOutcome(lastNotice.result) : null;
  const counts = lastNotice
    ? folderMoveCounts(lastNotice.result, lastNotice.skippedCount)
    : null;
  const unconfirmedItems =
    outcome?.incomplete.filter(
      (item) => item.status === "copy_failed" || item.status === "source_delete_failed",
    ) ?? [];
  const reviewItems =
    outcome?.incomplete.filter((item) => item.status === "review_required") ?? [];
  const notStartedItems =
    outcome?.incomplete.filter((item) => item.status === "not_started") ?? [];

  return (
    <>
      <Dialog
        open={pendingFolderMove !== null}
        title={t("目标目录已有同名文件")}
        onClose={() => resolveFolderMove(null)}
        footer={
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => resolveFolderMove(null)}
            >
              {t("取消")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resolveFolderMove("skip")}
            >
              {t("跳过同名")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => resolveFolderMove("overwrite")}
            >
              {t("覆盖同名")}
            </Button>
            <Button type="button" onClick={() => resolveFolderMove("keepBoth")}>
              {t("保留两份")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            {t(
              "目标目录已有 {count} 个同名文件。选择处理方式后才会写入或删除任何文件。",
              { count: conflict?.inspection.conflicts.length ?? 0 },
            )}
          </p>
          <ScrollArea
            className="max-h-48 rounded-md bg-muted"
            viewportClassName="p-2 pr-5 font-mono text-xs"
          >
            {conflict?.inspection.conflicts.slice(0, 30).map((item) => (
              <p key={item.from} className="break-all py-0.5">
                {item.from} → {item.to}
              </p>
            ))}
            {conflict && conflict.inspection.conflicts.length > 30 ? (
              <p className="py-0.5 text-muted-foreground">
                {t("…还有 {count} 个", {
                  count: conflict.inspection.conflicts.length - 30,
                })}
              </p>
            ) : null}
          </ScrollArea>
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              "“保留两份”会为同名文件生成新名称，并在写入前再次确认新名称可用。未显式覆盖的写入会附带条件保护；若检查后出现同名对象，写入会失败并保留源文件。",
            )}
          </p>
        </div>
      </Dialog>

      <Dialog
        open={transferNotice !== null}
        title={t("移动结果")}
        onClose={() => setTransferNotice(null)}
        footer={
          <div className="flex w-full justify-end">
            <Button type="button" onClick={() => setTransferNotice(null)}>
              {t("完成")}
            </Button>
          </div>
        }
      >
        {lastNotice && counts && outcome ? (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-muted/50 px-2 py-2 text-center">
                <p className="text-lg font-semibold tabular-nums">{counts.success}</p>
                <p className="text-[11px] text-muted-foreground">{t("成功")}</p>
              </div>
              <div className="rounded-lg bg-muted/50 px-2 py-2 text-center">
                <p className="text-lg font-semibold tabular-nums">{counts.failed}</p>
                <p className="text-[11px] text-muted-foreground">{t("失败")}</p>
              </div>
              <div className="rounded-lg bg-muted/50 px-2 py-2 text-center">
                <p className="text-lg font-semibold tabular-nums">{counts.unconfirmed}</p>
                <p className="text-[11px] text-muted-foreground">{t("未确认")}</p>
              </div>
            </div>
            {counts.reviewRequired > 0 || counts.notStarted > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-muted/50 px-2 py-2 text-center">
                  <p className="text-lg font-semibold tabular-nums">{counts.reviewRequired}</p>
                  <p className="text-[11px] text-muted-foreground">{t("待核对")}</p>
                </div>
                <div className="rounded-lg bg-muted/50 px-2 py-2 text-center">
                  <p className="text-lg font-semibold tabular-nums">{counts.notStarted}</p>
                  <p className="text-[11px] text-muted-foreground">{t("未执行")}</p>
                </div>
              </div>
            ) : null}
            {counts.skipped > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("已跳过 {count} 个同名文件。", { count: counts.skipped })}
              </p>
            ) : null}
            <p className="text-xs leading-5 text-muted-foreground">
              {t(
                "未确认的项目未计入成功。请核对下列目标位置与两处列表，避免重复复制或再次删除。",
              )}
            </p>
            {unconfirmedItems.length > 0 ? (
              <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-background/60 px-3">
                {unconfirmedItems.map((item) => (
                  <NoticeItem
                    key={`${item.from}:${item.to}`}
                    item={item}
                    targetBucket={lastNotice.targetBucket}
                    t={t}
                  />
                ))}
              </div>
            ) : null}
            {reviewItems.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-foreground">{t("待核对")}</p>
                <p className="text-[11px] leading-4 text-muted-foreground">
                  {t("这一批请求已发出但连接中断，对象是否写入尚待核对，不会自动重试。")}
                </p>
                <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-background/60 px-3">
                  {reviewItems.map((item) => (
                    <NoticeItem
                      key={`${item.from}:${item.to}`}
                      item={item}
                      targetBucket={lastNotice.targetBucket}
                      t={t}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            {notStartedItems.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-foreground">{t("未执行")}</p>
                <p className="text-[11px] leading-4 text-muted-foreground">
                  {t("这些项目因前一批请求中断而未执行，不会自动重试。")}
                </p>
                <div className="divide-y divide-border/60 rounded-xl border border-border/60 bg-background/60 px-3">
                  {notStartedItems.map((item) => (
                    <NoticeItem
                      key={`${item.from}:${item.to}`}
                      item={item}
                      targetBucket={lastNotice.targetBucket}
                      t={t}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
