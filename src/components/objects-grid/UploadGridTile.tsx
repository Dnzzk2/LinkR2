import { useState, type CSSProperties } from "react";
import { AlertCircle, CheckCircle2, CircleSlash, X } from "lucide-react";

import { FILE_LIST_ROW, FileListCells } from "@/components/FileList";
import { FILE_STATUS_BADGE } from "@/components/LocalStatusBadge";
import { TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { shortUploadFailureReason } from "@/lib/errorFeedback";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { UploadItem } from "@/types";

function UploadProgressGlyph({
  progress,
  status,
}: {
  progress: number;
  status: UploadItem["status"];
}) {
  if (status === "done") {
    return (
      <CheckCircle2
        className="size-7 text-emerald-600 dark:text-emerald-400"
        aria-hidden="true"
      />
    );
  }
  if (status === "error") {
    return <AlertCircle className="size-6 text-destructive" aria-hidden="true" />;
  }
  if (status === "canceled") {
    return <CircleSlash className="size-6 text-muted-foreground" aria-hidden="true" />;
  }
  const percent = Math.round(progress * 100);
  return (
    <svg viewBox="0 0 24 24" className="size-7 -rotate-90" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        className="text-muted-foreground/20"
      />
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        pathLength="100"
        strokeDasharray={`${percent} 100`}
        strokeLinecap="round"
        className="text-foreground transition-[stroke-dasharray] duration-[var(--duration-sm)] ease-[var(--ease-out)]"
      />
    </svg>
  );
}

function UploadKindIcon({ name }: { name: string }) {
  return <FileTypeIcon name={name} size={14} />;
}

export function UploadGridTile({
  list = false,
  rowHeight,
  upload,
  enterDelayMs = 0,
  onCancel,
  onRetry,
  onDismiss,
}: {
  upload: UploadItem;
  list?: boolean;
  rowHeight?: number;
  enterDelayMs?: number;
  onCancel?: (id: string) => void;
  onRetry?: (upload: UploadItem) => void;
  onDismiss?: (id: string) => void;
}) {
  const { t } = useI18n();
  const [lockedDelayMs] = useState(enterDelayMs);
  const statusText =
    upload.status === "uploading"
      ? `${Math.round(upload.progress * 100)}%`
      : upload.status === "done"
        ? t("完成")
        : upload.status === "canceled"
          ? t("已取消")
          : undefined;
  const failureReason =
    upload.status === "error"
      ? shortUploadFailureReason(
          upload.error,
          t("网络连接已断开"),
          t("上传未完成"),
        )
      : undefined;
  const canRetry = Boolean(upload.file && upload.bucket && upload.connectionId);
  const reselect = upload.status === "error" && !canRetry;
  const inlineFailure = reselect ? t("请重新选择文件后上传。") : failureReason;

  const controls = (
    <div className={cn("flex items-center gap-0.5", !list && "absolute top-2 right-2 z-20")}>
      {upload.status === "uploading" && onCancel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("取消上传")}
          onClick={() => onCancel(upload.id)}
        >
          <X />
        </Button>
      ) : null}
      {upload.status === "error" && onRetry && canRetry ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 px-1.5 text-[11px] font-medium text-foreground/80 hover:text-foreground"
          aria-label={t("重试")}
          onClick={() => onRetry(upload)}
        >
          {t("重试")}
        </Button>
      ) : null}
      {(upload.status === "error" || upload.status === "canceled") && onDismiss ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("移除")}
          onClick={() => onDismiss(upload.id)}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );

  if (list) {
    const renderStatus = (className?: string) => {
      const badge = (
        <span className={cn(FILE_STATUS_BADGE, "max-w-28 tabular-nums", inlineFailure && "text-destructive", className)}>
          <span className="truncate">{statusText ?? inlineFailure}</span>
        </span>
      );
      return inlineFailure ? (
        <Tooltip>
          <TooltipTrigger asChild>{badge}</TooltipTrigger>
          <TooltipContent className="z-[60]">{inlineFailure}</TooltipContent>
        </Tooltip>
      ) : badge;
    };
    return (
      <TableRow
        data-grid-upload="true"
        data-upload-id={upload.id}
        aria-busy={upload.status === "uploading"}
        className={FILE_LIST_ROW}
        style={{ height: rowHeight }}
      >
        <FileListCells file={upload} focused renderStatus={renderStatus}>
          {controls}
        </FileListCells>
      </TableRow>
    );
  }

  return (
    <div
      data-grid-upload="true"
      data-upload-id={upload.id}
      aria-busy={upload.status === "uploading"}
      style={{ "--tile-delay": `${lockedDelayMs}ms` } as CSSProperties}
      className="file-tile-enter relative flex flex-col items-center text-center"
    >
      {controls}
      <div className="rounded-xl p-2">
        <div
          className={cn(
            "relative flex size-[92px] flex-col items-center justify-center gap-1.5 rounded-[14px] bg-muted/45 ring-1 ring-border/70",
            upload.status === "done" && "bg-emerald-500/5 ring-emerald-500/35",
          )}
        >
          <UploadProgressGlyph progress={upload.progress} status={upload.status} />
          {statusText ? (
            <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
              {statusText}
            </span>
          ) : inlineFailure ? (
            <span className="line-clamp-2 max-w-[76px] text-center text-[10.5px] leading-[14px] font-medium text-muted-foreground">
              {inlineFailure}
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-2 w-full min-w-0 px-0.5">
        <div className="flex min-w-0 items-center justify-center gap-1">
          <UploadKindIcon name={upload.name} />
          <MiddleTruncate
            text={upload.name}
            className="min-w-0 text-[12.5px] leading-4 font-medium text-foreground/95"
          />
        </div>
        <p className="mt-0.5 truncate text-xs leading-4 tabular-nums text-muted-foreground">
          {typeof upload.size === "number" ? formatBytes(upload.size) : "—"}
          {upload.status !== "error" && statusText ? ` · ${statusText}` : ""}
        </p>
        {upload.status === "uploading" && upload.detail ? (
          <p className="mt-0.5 truncate text-[10px] leading-[13px] text-muted-foreground/75">
            {upload.detail}
          </p>
        ) : null}
      </div>
    </div>
  );
}
