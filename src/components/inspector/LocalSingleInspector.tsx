import { PreviewImage, PreviewVideo } from "@/components/PreviewMedia";
import { useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  CloudCheck,
  CloudUpload,
  Copy,
  CopyPlus,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Link as LinkIcon,
  Pencil,
  RefreshCw,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { api } from "@/lib/api";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { isMasonryImage, isMasonryVideo } from "@/lib/localMasonry";
import { copyReceiptLink } from "@/lib/localPromotion";
import { localFileTypeLabel } from "@/lib/localSort";
import {
  localMaterialStatus,
  receiptIdentity,
} from "@/lib/localStatus";
import { notify } from "@/lib/notify";
import { openExternalUrl } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { LocalFileEntry, UploadReceipt } from "@/types";
import type { LocalInspectorTarget } from "./inspectorTypes";
import {
  DOCK_BAR_CLASS,
  DOCK_ITEM_CLASS,
  GLASS_INSET,
  PRIMARY_ACTION_BTN,
  InfoRow,
} from "./inspectorShared";

export function LocalSingleInspector({ target, file }: { target: LocalInspectorTarget; file: LocalFileEntry }) {
  const checks = target.cloudChecksByPath.get(file.relativePath);
  const { t } = useI18n();
  const [removingSig, setRemovingSig] = useState<string | null>(null);
  const materialStatus = target.statusByPath.get(file.relativePath) ?? localMaterialStatus(file);

  const handleRemoveDeadReceipt = async (receipt: UploadReceipt) => {
    const sig = receiptIdentity(receipt);
    setRemovingSig(sig);
    try {
      await api.removeLocalReceipt(target.spaceId, file.relativePath, receipt);
      notify(t("已移除失效云端记录（本机文件不受影响）"), "success");
      target.onReceiptMutated();
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setRemovingSig(null);
    }
  };

  const isImg = isMasonryImage(file.contentType, file.name);
  const isVid = !isImg && isMasonryVideo(file.contentType, file.name);
  const showMicroThumb = Boolean(target.showThumbnail) && (isImg || isVid);

  return (
    <div className="space-y-5">
      {/* File Identity (clean single-line MiddleTruncate, compact 44x44 thumb in list view only) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2.5">
          {showMicroThumb ? (
            <button
              type="button"
              onClick={() => target.onPreview(file)}
              aria-label={t("大图预览")}
              className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-[9px] bg-black/[0.04] ring-1 ring-black/[0.08] dark:bg-white/[0.05] dark:ring-white/12"
            >
              {isImg ? (
                <PreviewImage
                  src={api.localThumbUrl(target.spaceId, file.relativePath, 160)}
                  alt={file.name}
                  className="block size-full object-cover"
                />
              ) : (
                <PreviewVideo
                  src={api.localFileUrl(target.spaceId, file.relativePath)}
                  muted
                  playsInline
                  preload="metadata"
                  className="block size-full bg-zinc-950 object-cover"
                />
              )}
            </button>
          ) : null}
          <div className="min-w-0 flex-1">
            <MiddleTruncate
              text={file.name}
              className="text-[14px] leading-5 font-semibold tracking-[-0.01em] text-foreground"
            />
            <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">
              {target.spaceName}
              {file.width && file.height ? ` · ${file.width}×${file.height}` : ""}
              {` · ${formatBytes(file.size)}`}
            </p>
            <div className="mt-1">
              <LocalStatusBadge status={materialStatus} />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("大图预览")}
              onClick={() => target.onPreview(file)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Eye className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("重命名")}
              onClick={() => target.onRename(file.relativePath, file.name)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Pencil className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={target.busyAction}
            onClick={() => target.onCopyCloudLink([file.relativePath])}
            className={PRIMARY_ACTION_BTN}
          >
            <LinkIcon className="size-3.5 shrink-0" />
            <span>{t(file.uploads.length > 0 ? "复制云端链接" : "上传并复制链接")}</span>
          </button>

          <div className={DOCK_BAR_CLASS}>
            <button
              type="button"
              disabled={target.busyAction}
              onClick={() => target.onPromote([file.relativePath])}
              className={DOCK_ITEM_CLASS}
            >
              <CloudUpload className="size-3.5 text-muted-foreground" />
              <span>{t("传到桶")}</span>
            </button>
            <button
              type="button"
              disabled={target.busyAction}
              onClick={() => target.onMove([file.relativePath])}
              className={DOCK_ITEM_CLASS}
            >
              <FolderInput className="size-3.5 text-muted-foreground" />
              <span>{t("移动")}</span>
            </button>
            <button
              type="button"
              onClick={() => target.onReveal(file.relativePath)}
              className={DOCK_ITEM_CLASS}
            >
              <FolderOpen className="size-3.5 text-muted-foreground" />
              <span>{t("访达")}</span>
            </button>
            <button
              type="button"
              onClick={() => target.onDuplicate(file.relativePath)}
              className={DOCK_ITEM_CLASS}
            >
              <CopyPlus className="size-3.5 text-muted-foreground" />
              <span>{t("副本")}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Clean typographic metadata (no nested box clutter) */}
      <div className="space-y-1 border-t border-border/45 pt-4">
        <p className="pb-0.5 text-xs font-medium text-foreground/85">{t("文件信息")}</p>
        <div className="divide-y divide-border/40">
          <InfoRow label={t("类型")} value={localFileTypeLabel(file, t)} />
          {file.width && file.height ? (
            <InfoRow label={t("分辨率")} mono value={`${file.width} × ${file.height}`} />
          ) : null}
          <InfoRow label={t("体积")} mono value={formatBytes(file.size)} />
          <InfoRow label={t("修改时间")} mono value={formatDate(file.lastModified)} />
          <InfoRow
            label={t("本地路径")}
            value={file.relativePath}
            mono
            truncateMiddle
            copyLabel={t("路径")}
          />
        </div>
      </div>

      {/* Capture source webpage */}
      {file.sourcePageUrl ? (
        <div className="space-y-1.5 border-t border-border/45 pt-4">
          <p className="text-xs font-medium text-foreground/85">{t("采集来源")}</p>
          <button
            type="button"
            onClick={() => void openExternalUrl(file.sourcePageUrl!)}
            className={cn(
              GLASS_INSET,
              "flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left text-xs text-[var(--brand)] transition-colors hover:bg-white/80 dark:hover:bg-white/[0.06]",
            )}
          >
            <ExternalLink className="size-3.5 shrink-0" />
            <span className="truncate">{file.sourceTitle || file.sourcePageUrl}</span>
          </button>
        </div>
      ) : null}

      {/* Cloud delivery receipts (shared with the listing) */}
      <div className="space-y-2 border-t border-border/45 pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground/85">{t("云端投递记录")}</span>
          {file.uploads.length > 0 ? (
            <button
              type="button"
              onClick={target.onReceiptMutated}
              className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <RefreshCw className="size-3" />
              {t("校验状态")}
            </button>
          ) : (
            <span className="text-xs text-muted-foreground/75">{t(file.metadataPending ? "暂未验证" : "仅存本地")}</span>
          )}
        </div>

        {file.uploads.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
                {file.metadataPending ? t("正在核对本地文件版本…") : file.locallyModified
                  ? t("本地文件已修改或旧版本无法确认，原有云端副本保持不变。")
                  : t("当前版本尚未上传到 R2。")}
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {t("云端更改不会自动写回本地。删除云端副本请前往存储桶。")}
            </p>
            {file.uploads.map((receipt) => {
              const sig = receiptIdentity(receipt);
              const check = checks?.get(sig);
              const isMissing = check?.status === "missing";
              const isChecking = check?.status === "checking";
              const isRemoving = removingSig === sig;

              return (
                <div
                  key={sig}
                  className={cn(
                    "space-y-2 rounded-[10px] border p-2.5 text-xs",
                    isMissing
                      ? "border-amber-500/35 bg-amber-500/[0.06]"
                      : GLASS_INSET,
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground">
                      <CloudCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span className="truncate">{receipt.bucket}</span>
                      {receipt.processed ? <span className="shrink-0 text-xs text-muted-foreground">{t("处理版")}</span> : null}
                    </span>
                    <span className="max-w-[65%] text-right text-xs">
                      {check?.paused ? (
                        <span className="text-muted-foreground">{t("额度保护已暂停校验")}</span>
                      ) : !check ? (
                        <span className="text-muted-foreground">{t("暂未验证")}</span>
                      ) : isChecking ? (
                        <span className="text-muted-foreground">{t("校验中…")}</span>
                      ) : check.status === "ok" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="size-3" />
                          {t("有效")}
                        </span>
                      ) : check.status === "changed" ? (
                        <span className="text-amber-600 dark:text-amber-400">{t("云端已修改")}</span>
                      ) : check.status === "missing" ? (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="size-3" />
                          {t("路径已失效")}
                        </span>
                      ) : check.status === "error" && check.associationIssue ? (
                        <span className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                          <AlertTriangle className="size-3" />
                          {t("连接不可用")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{t("暂未验证")}</span>
                      )}
                    </span>
                  </div>

                  {(check?.paused || check?.status === "error") && check.message ? (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {t(check.message)}
                    </p>
                  ) : null}

                  <p className="break-all font-mono text-xs slashed-zero leading-relaxed text-muted-foreground">
                    {receipt.key}
                  </p>

                  {isMissing ? (
                    <div className="space-y-1.5 pt-0.5">
                      <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300/90">
                        {t("该对象在原路径已不存在（可能在云端被移动、改名或删除）。")}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button type="button" size="xs" variant="outline"
                          onClick={() => target.onOpenRemoteLocation(receipt.connectionId, receipt.bucket, receipt.key)}>
                          {t("在存储桶中查看")}
                        </Button>
                        <AsyncButton
                          type="button"
                          size="xs"
                          variant="ghost"
                          busy={isRemoving}
                          disabled={!receipt.uploadId}
                          onClick={() => void handleRemoveDeadReceipt(receipt)}
                          className="text-xs text-muted-foreground hover:text-destructive"
                        >
                          {t("移除记录")}
                        </AsyncButton>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1 pt-0.5">
                      <span className="min-w-0 text-xs text-muted-foreground tabular-nums">
                        {t(receipt.isPublicHost ? "公网外链" : "临时签名")} ·{" "}
                        {formatDate(receipt.uploadedAt)}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t("复制链接")}
                          onClick={() =>
                            void copyReceiptLink(target.spaceId, file.relativePath, receipt, t)
                          }
                        >
                          <Copy className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t("在存储桶中查看")}
                          onClick={() =>
                            target.onOpenRemoteLocation(
                              receipt.connectionId,
                              receipt.bucket,
                              receipt.key,
                            )
                          }
                        >
                          <ArrowUpRight className="size-3" />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

