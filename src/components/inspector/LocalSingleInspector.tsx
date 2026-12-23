import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Search,
  Trash2,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import { isMasonryImage, isMasonryVideo } from "@/lib/localMasonry";
import { copyReceiptLink } from "@/lib/localPromotion";
import { localFileTypeLabel } from "@/lib/localSort";
import {
  isAssociationErrorMessage,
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

type ReceiptCheckState =
  | { status: "checking" }
  | { status: "ok"; etag?: string }
  | { status: "missing" }
  | { status: "error"; message?: string };

export function LocalSingleInspector({ target, file }: { target: LocalInspectorTarget; file: LocalFileEntry }) {
  const [checks, setChecks] = useState<Record<string, ReceiptCheckState>>({});
  const [relocatingSig, setRelocatingSig] = useState<string | null>(null);
  const [removingSig, setRemovingSig] = useState<string | null>(null);
  const verifyEpochRef = useRef(0);
  const materialStatus =
    target.statusByPath.get(file.relativePath) ??
    localMaterialStatus(
      file,
      file.uploads.map((receipt) => {
        const check = checks[receiptIdentity(receipt)] ?? { status: "checking" as const };
        return {
          status: check.status,
          message: "message" in check ? check.message : undefined,
          associationIssue:
            check.status === "error" && isAssociationErrorMessage(check.message),
        };
      }),
    );

  const verifyAllReceipts = useCallback(
    (receipts: UploadReceipt[]) => {
      const epoch = ++verifyEpochRef.current;
      if (receipts.length === 0) {
        setChecks({});
        return;
      }
      const initial: Record<string, ReceiptCheckState> = {};
      for (const r of receipts) {
        initial[receiptIdentity(r)] = { status: "checking" };
      }
      setChecks(initial);

      for (const r of receipts) {
        const sig = receiptIdentity(r);
        void api
          .verifyLocalReceipt(r.connectionId, r.bucket, r.key)
          .then((res) => {
            if (verifyEpochRef.current !== epoch) return;
            setChecks((prev) => ({
              ...prev,
              [sig]:
                res.status === "ok"
                  ? { status: "ok", etag: res.etag }
                  : res.status === "missing"
                    ? { status: "missing" }
                    : { status: "error", message: res.message },
            }));
          })
          .catch((cause) => {
            if (verifyEpochRef.current !== epoch) return;
            setChecks((prev) => ({
              ...prev,
              [sig]: { status: "error", message: messageOf(cause) },
            }));
          });
      }
    },
    [],
  );

  const receiptsKey = useMemo(
    () => file.uploads.map((r) => receiptIdentity(r)).join("|"),
    [file.uploads],
  );

  useEffect(() => {
    verifyAllReceipts(file.uploads);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.relativePath, receiptsKey]);

  const handleRelocate = async (receipt: UploadReceipt) => {
    const sig = receiptIdentity(receipt);
    setRelocatingSig(sig);
    try {
      const res = await api.relocateLocalReceipt({
        connectionId: receipt.connectionId,
        bucket: receipt.bucket,
        key: receipt.key,
        etag: receipt.etag,
        fileSize: file.size,
      });
      if (res.found && res.bucket && res.key) {
        notify(`已找回云端文件：${res.bucket} / ${res.key}`, "success");
        target.onReceiptMutated();
      } else {
        notify("未在当前连接各存储桶中找到匹配对象，可能已被彻底删除。", "error");
      }
    } catch (cause) {
      notify(messageOf(cause), "error");
    } finally {
      setRelocatingSig(null);
    }
  };

  const handleRemoveDeadReceipt = async (receipt: UploadReceipt) => {
    const sig = receiptIdentity(receipt);
    setRemovingSig(sig);
    try {
      await api.removeLocalReceipt(receipt.connectionId, receipt.bucket, receipt.key);
      notify("已移除失效云端记录（本机文件不受影响）", "success");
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
              aria-label="大图预览"
              title="点击查看大图预览"
              className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-[9px] bg-black/[0.04] ring-1 ring-black/[0.08] dark:bg-white/[0.05] dark:ring-white/12"
            >
              {isImg ? (
                <img
                  src={api.localThumbUrl(target.spaceId, file.relativePath, 160)}
                  alt={file.name}
                  className="block size-full object-cover"
                />
              ) : (
                <video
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
            <div title={file.name}>
              <MiddleTruncate
                text={file.name}
                className="text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-foreground"
              />
            </div>
            <p className="mt-0.5 truncate text-[11px] tabular-nums text-muted-foreground">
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
              aria-label="大图预览"
              title="大图预览 (Space)"
              onClick={() => target.onPreview(file)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Eye className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="重命名"
              title="重命名 (F2)"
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
            <span>{file.uploads.length > 0 ? "复制云端链接" : "上传并复制链接"}</span>
          </button>

          <div className={DOCK_BAR_CLASS}>
            <button
              type="button"
              disabled={target.busyAction}
              onClick={() => target.onPromote([file.relativePath])}
              className={DOCK_ITEM_CLASS}
            >
              <CloudUpload className="size-3.5 text-muted-foreground" />
              <span>传到桶</span>
            </button>
            <button
              type="button"
              disabled={target.busyAction}
              onClick={() => target.onMove([file.relativePath])}
              className={DOCK_ITEM_CLASS}
            >
              <FolderInput className="size-3.5 text-muted-foreground" />
              <span>移动</span>
            </button>
            <button
              type="button"
              onClick={() => target.onReveal(file.relativePath)}
              className={DOCK_ITEM_CLASS}
            >
              <FolderOpen className="size-3.5 text-muted-foreground" />
              <span>访达</span>
            </button>
            <button
              type="button"
              onClick={() => target.onDuplicate(file.relativePath)}
              className={DOCK_ITEM_CLASS}
            >
              <CopyPlus className="size-3.5 text-muted-foreground" />
              <span>副本</span>
            </button>
          </div>
        </div>
      </div>

      {/* Clean typographic metadata (no nested box clutter) */}
      <div className="space-y-1 border-t border-border/45 pt-4">
        <p className="pb-0.5 text-[11px] font-medium text-muted-foreground">文件信息</p>
        <div className="divide-y divide-border/40">
          <InfoRow label="类型" value={localFileTypeLabel(file)} />
          {file.width && file.height ? (
            <InfoRow label="分辨率" value={`${file.width} × ${file.height}`} />
          ) : null}
          <InfoRow label="体积" value={formatBytes(file.size)} />
          <InfoRow label="修改时间" value={formatDate(file.lastModified)} />
          <InfoRow
            label="本地路径"
            value={file.relativePath}
            mono
            truncateMiddle
            copyLabel="路径"
          />
        </div>
      </div>

      {/* Capture source webpage */}
      {file.sourcePageUrl ? (
        <div className="space-y-1.5 border-t border-border/45 pt-4">
          <p className="text-[11px] font-medium text-muted-foreground">采集来源</p>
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

      {/* Cloud delivery receipts (read-only + on-demand verify & ETag rediscovery) */}
      <div className="space-y-2 border-t border-border/45 pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">云端投递记录</span>
          {file.uploads.length > 0 ? (
            <button
              type="button"
              onClick={() => verifyAllReceipts(file.uploads)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            >
              <RefreshCw className="size-3" />
              校验状态
            </button>
          ) : (
            <span className="text-[11px] text-muted-foreground/75">仅存本地</span>
          )}
        </div>

        {file.uploads.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-muted-foreground/80">
                {file.locallyModified
                  ? "本地文件已修改或旧版本无法确认，原有云端副本保持不变。"
                  : "当前版本尚未上传到 R2。"}
          </p>
        ) : (
          <div className="space-y-2">
            {file.uploads.map((receipt) => {
              const sig = receiptIdentity(receipt);
              const check = checks[sig];
              const isMissing = check?.status === "missing";
              const isChecking = !check || check.status === "checking";
              const isRelocating = relocatingSig === sig;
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
                    </span>
                    <span className="shrink-0 text-[10.5px]">
                      {isChecking ? (
                        <span className="text-muted-foreground">校验中…</span>
                      ) : check.status === "ok" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="size-3" />
                          有效
                        </span>
                      ) : check.status === "missing" ? (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="size-3" />
                          路径已失效
                        </span>
                      ) : check.status === "error" && isAssociationErrorMessage(check.message) ? (
                        <span className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                          <AlertTriangle className="size-3" />
                          连接不可用
                        </span>
                      ) : (
                        <span className="text-muted-foreground">未校验</span>
                      )}
                    </span>
                  </div>

                  {check?.status === "error" && check.message ? (
                    <p className="text-[10.5px] leading-relaxed text-muted-foreground">
                      {check.message}
                    </p>
                  ) : null}

                  <p className="break-all font-mono text-[10.5px] leading-relaxed text-muted-foreground">
                    {receipt.key}
                  </p>

                  {isMissing ? (
                    <div className="space-y-1.5 pt-0.5">
                      <p className="text-[10.5px] leading-relaxed text-amber-700 dark:text-amber-300/90">
                        该对象在原路径已不存在（可能在云端被移动、改名或删除）。
                      </p>
                      <div className="flex items-center gap-1.5">
                        <AsyncButton
                          type="button"
                          size="xs"
                          variant="outline"
                          busy={isRelocating}
                          disabled={isRemoving}
                          onClick={() => void handleRelocate(receipt)}
                          className="flex-1 gap-1 text-[11px]"
                        >
                          <Search className="size-3" />
                          重新找回
                        </AsyncButton>
                        <AsyncButton
                          type="button"
                          size="xs"
                          variant="ghost"
                          busy={isRemoving}
                          disabled={isRelocating}
                          onClick={() => void handleRemoveDeadReceipt(receipt)}
                          className="text-[11px] text-muted-foreground hover:text-destructive"
                        >
                          移除记录
                        </AsyncButton>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1 pt-0.5">
                      <span className="text-[10px] text-muted-foreground">
                        {receipt.isPublicHost ? "公网外链" : "临时签名"} ·{" "}
                        {formatDate(receipt.uploadedAt)}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="复制链接"
                          onClick={() =>
                            void copyReceiptLink(target.spaceId, file.relativePath, receipt)
                          }
                        >
                          <Copy className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="在存储桶中定位"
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="仅删云端副本"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => target.onDeleteRemoteOnly(receipt)}
                        >
                          <Trash2 className="size-3" />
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

