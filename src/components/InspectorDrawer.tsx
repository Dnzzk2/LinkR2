import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  CloudCheck,
  CloudUpload,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Info,
  Link as LinkIcon,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { api, type ObjectMetadata } from "@/lib/api";
import { fileKind, formatBytes, formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { isMasonryImage, isMasonryVideo } from "@/lib/localMasonry";
import { copyReceiptLink } from "@/lib/localPromotion";
import { localFileTypeLabel } from "@/lib/localSort";
import { notify } from "@/lib/notify";
import { buildPublicUrl } from "@/lib/paths";
import { openExternalUrl } from "@/lib/platform";
import { thumbnailUrl } from "@/lib/thumbnailCache";
import { cn } from "@/lib/utils";
import type { FileEntry, LocalFileEntry, LocalReceiptMatch, UploadReceipt } from "@/types";

const INSPECTOR_OPEN_KEY = "linkr2:inspector-open";

/** Shared translucent surface language matching LinkR2's frosted stage pills & cards. */
const GLASS_INSET =
  "rounded-[10px] border border-black/[0.06] bg-white/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:border-white/[0.07] dark:bg-white/[0.03] dark:shadow-none";
const PRIMARY_ACTION_BTN =
  "btn-toolbar-primary inline-flex h-[34px] w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] px-3 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
const DOCK_BAR_CLASS =
  "grid grid-cols-4 divide-x divide-black/[0.055] overflow-hidden rounded-[10px] border border-black/[0.06] bg-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:divide-white/[0.06] dark:border-white/[0.07] dark:bg-white/[0.035] dark:shadow-none";
const DOCK_ITEM_CLASS =
  "flex cursor-pointer flex-col items-center justify-center gap-1 py-2 text-[10.5px] font-medium text-foreground/85 transition-colors hover:bg-white/75 hover:text-foreground disabled:pointer-events-none disabled:opacity-45 dark:hover:bg-white/[0.06]";
const SECONDARY_FULL_BTN =
  "btn-toolbar-secondary inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] px-2.5 text-xs font-medium text-foreground/90 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50";

export function readStoredInspectorOpen(): boolean {
  try {
    return localStorage.getItem(INSPECTOR_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStoredInspectorOpen(open: boolean): void {
  try {
    localStorage.setItem(INSPECTOR_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage unavailability.
  }
}

export type LocalInspectorTarget = {
  kind: "local";
  spaceId: string;
  spaceName: string;
  folderPath?: string;
  onRevealFolder?: () => void;
  /** Compact 44x44 inline micro-thumbnail enabled ONLY in list view. */
  showThumbnail?: boolean;
  files: LocalFileEntry[];
  busyAction?: boolean;
  onPreview: (file: LocalFileEntry) => void;
  onCopyCloudLink: (paths: string[]) => void;
  onPromote: (paths: string[]) => void;
  onMove: (paths: string[]) => void;
  onDuplicate: (path: string) => void;
  onRename: (path: string, name: string) => void;
  onReveal: (path: string) => void;
  onDelete: (files: LocalFileEntry[]) => void;
  onOpenRemoteLocation: (connectionId: string, bucket: string, key: string) => void;
  onDeleteRemoteOnly: (receipt: UploadReceipt) => void;
  onReceiptMutated: () => void;
};

export type CloudInspectorTarget = {
  kind: "r2";
  connectionId: string;
  bucket: string;
  publicBaseUrl?: string;
  /** Compact 44x44 inline micro-thumbnail enabled ONLY in list view. */
  showThumbnail?: boolean;
  files: FileEntry[];
  onPreview: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
  onDownloadMany?: (files: FileEntry[]) => void;
  onShare: (files: FileEntry[]) => void;
  onMove: (files: FileEntry[]) => void;
  onCopy: (files: FileEntry[]) => void;
  onDelete: (files: FileEntry[]) => void;
  onOpenLocalSource?: (match: LocalReceiptMatch) => void;
};

export type InspectorTarget = LocalInspectorTarget | CloudInspectorTarget;

type ReceiptCheckState =
  | { status: "checking" }
  | { status: "ok"; etag?: string }
  | { status: "missing" }
  | { status: "error"; message?: string };

type MetaPair = { id: string; key: string; value: string };
let metaPairCounter = 1;
const nextPairId = () => `ins-meta-${++metaPairCounter}`;

const CACHE_CONTROL_PRESETS = [
  { label: "1 年不可变", value: "public, max-age=31536000, immutable" },
  { label: "1 天缓存", value: "public, max-age=86400" },
  { label: "不缓存", value: "no-cache, no-store, must-revalidate" },
] as const;

function InfoRow({
  label,
  value,
  mono = false,
  truncateMiddle = false,
  copyLabel,
}: {
  label: string;
  value: string;
  mono?: boolean;
  truncateMiddle?: boolean;
  copyLabel?: string;
}) {
  const display = value || "—";
  const content = truncateMiddle && value ? (
    <MiddleTruncate
      text={value}
      className={cn(
        "justify-end text-foreground tabular-nums",
        mono && "font-mono text-[11px]",
      )}
    />
  ) : (
    <span
      className={cn(
        "min-w-0 break-all text-right text-foreground tabular-nums",
        mono && "font-mono text-[11px]",
      )}
    >
      {display}
    </span>
  );

  return (
    <div className="flex items-center justify-between gap-3 py-2 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {copyLabel && value ? (
        <button
          type="button"
          title={`点击复制 ${copyLabel}`}
          onClick={() =>
            void navigator.clipboard
              ?.writeText(value)
              .then(() => notify(`已复制 ${copyLabel}`, "success"))
          }
          className="min-w-0 max-w-[66%] cursor-pointer text-right transition-opacity hover:opacity-75"
        >
          {content}
        </button>
      ) : (
        <div className={cn("min-w-0", truncateMiddle ? "max-w-[66%]" : "flex-1 text-right")}>
          {content}
        </div>
      )}
    </div>
  );
}

function receiptSig(r: Pick<UploadReceipt, "connectionId" | "bucket" | "key">): string {
  return `${r.connectionId}::${r.bucket}::${r.key}`;
}

function LocalSingleInspector({ target, file }: { target: LocalInspectorTarget; file: LocalFileEntry }) {
  const [checks, setChecks] = useState<Record<string, ReceiptCheckState>>({});
  const [relocatingSig, setRelocatingSig] = useState<string | null>(null);
  const [removingSig, setRemovingSig] = useState<string | null>(null);
  const verifyEpochRef = useRef(0);

  const verifyAllReceipts = useCallback(
    (receipts: UploadReceipt[]) => {
      const epoch = ++verifyEpochRef.current;
      if (receipts.length === 0) {
        setChecks({});
        return;
      }
      const initial: Record<string, ReceiptCheckState> = {};
      for (const r of receipts) {
        initial[receiptSig(r)] = { status: "checking" };
      }
      setChecks(initial);

      for (const r of receipts) {
        const sig = receiptSig(r);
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
    () => file.uploads.map((r) => receiptSig(r)).join("|"),
    [file.uploads],
  );

  useEffect(() => {
    verifyAllReceipts(file.uploads);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.relativePath, receiptsKey]);

  const handleRelocate = async (receipt: UploadReceipt) => {
    const sig = receiptSig(receipt);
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
    const sig = receiptSig(receipt);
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
              const sig = receiptSig(receipt);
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
                      ) : (
                        <span className="text-muted-foreground">未校验</span>
                      )}
                    </span>
                  </div>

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

function CloudSingleInspector({ target, file }: { target: CloudInspectorTarget; file: FileEntry }) {
  const { t } = useI18n();
  const [metadata, setMetadata] = useState<ObjectMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [contentType, setContentType] = useState("");
  const [cacheControl, setCacheControl] = useState("");
  const [contentDisposition, setContentDisposition] = useState("");
  const [contentEncoding, setContentEncoding] = useState("");
  const [pairs, setPairs] = useState<MetaPair[]>([]);
  const [localSources, setLocalSources] = useState<LocalReceiptMatch[]>([]);

  const publicUrl = target.publicBaseUrl ? buildPublicUrl(target.publicBaseUrl, file.key) : null;
  const microThumbUrl =
    target.showThumbnail && fileKind(file.name) === "image"
      ? thumbnailUrl(target.connectionId, target.bucket, file)
      : null;

  useEffect(() => {
    let cancelled = false;
    setEditing(false);
    setSaveError(null);
    setLoading(true);
    setError(null);
    setMetadata(null);

    api
      .headObject(target.bucket, file.key, target.connectionId)
      .then((res) => {
        if (!cancelled) setMetadata(res);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    api
      .localReceiptsByRemote(target.connectionId, target.bucket, [file.key])
      .then((res) => {
        if (!cancelled) setLocalSources(res.matches ?? []);
      })
      .catch(() => {
        if (!cancelled) setLocalSources([]);
      });

    return () => {
      cancelled = true;
    };
  }, [target.bucket, target.connectionId, file.key, attempt]);

  const startEdit = () => {
    setContentType(metadata?.contentType ?? "");
    setCacheControl(metadata?.cacheControl ?? "");
    setContentDisposition(metadata?.contentDisposition ?? "");
    setContentEncoding(metadata?.contentEncoding ?? "");
    setPairs(
      Object.entries(metadata?.metadata ?? {}).map(([key, value]) => ({
        id: nextPairId(),
        key,
        value,
      })),
    );
    setSaveError(null);
    setEditing(true);
  };

  const saveMetadata = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const customMeta: Record<string, string> = {};
      for (const pair of pairs) {
        const k = pair.key.trim();
        const v = pair.value.trim();
        if (k && v) customMeta[k] = v;
      }
      const updated = await api.updateObjectMetadata(
        target.bucket,
        file.key,
        {
          contentType: contentType.trim() || undefined,
          cacheControl: cacheControl.trim() || undefined,
          contentDisposition: contentDisposition.trim() || undefined,
          contentEncoding: contentEncoding.trim() || undefined,
          metadata: customMeta,
        },
        target.connectionId,
      );
      setMetadata(updated);
      setEditing(false);
      notify(t("已更新对象响应头与元数据"), "success");
    } catch (cause) {
      setSaveError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* File Identity (clean single-line MiddleTruncate, compact 44x44 thumb in list view only) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2.5">
          {microThumbUrl ? (
            <button
              type="button"
              onClick={() => target.onPreview(file)}
              aria-label="大图预览"
              title="点击查看大图预览"
              className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-[9px] bg-black/[0.04] ring-1 ring-black/[0.08] dark:bg-white/[0.05] dark:ring-white/12"
            >
              <img
                src={microThumbUrl}
                alt={file.name}
                className="block size-full object-cover"
              />
            </button>
          ) : null}
          <div className="min-w-0 flex-1">
            <div title={file.name}>
              <MiddleTruncate
                text={file.name}
                className="text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-foreground"
              />
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
              <span className="truncate">{target.bucket}</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{formatBytes(metadata?.size ?? file.size)}</span>
              {metadata?.storageClass ? (
                <Badge variant="outline" className="h-4 px-1.5 text-[9.5px] font-normal">
                  {metadata.storageClass}
                </Badge>
              ) : null}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="大图预览"
            title="大图预览 (Space)"
            onClick={() => target.onPreview(file)}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <Eye className="size-3.5" />
          </Button>
        </div>

        <div className="space-y-2">
          {publicUrl ? (
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(publicUrl)
                  .then(() => notify(t("已复制公网链接"), "success"))
              }
              className={PRIMARY_ACTION_BTN}
            >
              <LinkIcon className="size-3.5 shrink-0" />
              <span>复制公网链接</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => target.onShare([file])}
              className={PRIMARY_ACTION_BTN}
            >
              <Share2 className="size-3.5 shrink-0" />
              <span>生成分享链接</span>
            </button>
          )}

          <div className={DOCK_BAR_CLASS}>
            <button
              type="button"
              onClick={() => target.onDownload(file)}
              className={DOCK_ITEM_CLASS}
            >
              <Download className="size-3.5 text-muted-foreground" />
              <span>下载</span>
            </button>
            <button
              type="button"
              onClick={() => target.onShare([file])}
              className={DOCK_ITEM_CLASS}
            >
              <Share2 className="size-3.5 text-muted-foreground" />
              <span>分享</span>
            </button>
            <button
              type="button"
              onClick={() => target.onMove([file])}
              className={DOCK_ITEM_CLASS}
            >
              <FolderInput className="size-3.5 text-muted-foreground" />
              <span>移动</span>
            </button>
            <button
              type="button"
              onClick={() => target.onCopy([file])}
              className={DOCK_ITEM_CLASS}
            >
              <CopyPlus className="size-3.5 text-muted-foreground" />
              <span>复制</span>
            </button>
          </div>
        </div>
      </div>

      {/* Object Key (compact single-click copy row) */}
      <div className="space-y-1.5 border-t border-border/45 pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">对象 Key</span>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(file.key)
                .then(() => notify(t("已复制对象 key"), "success"))
            }
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <Copy className="size-3" />
            复制
          </button>
        </div>
        <div
          title={file.key}
          className={cn(GLASS_INSET, "px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground/90")}
        >
          <MiddleTruncate text={file.key} />
        </div>
      </div>

      {/* Local origin match (read-only hint if uploaded from a local space) */}
      {localSources.length > 0 ? (
        <div className="space-y-1.5 border-t border-border/45 pt-4">
          <p className="text-[11px] font-medium text-muted-foreground">关联本地来源</p>
          {localSources.map((src) => (
            <button
              key={`${src.spaceId}:${src.relativePath}`}
              type="button"
              onClick={() => target.onOpenLocalSource?.(src)}
              className={cn(
                GLASS_INSET,
                "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-white/80 dark:hover:bg-white/[0.06]",
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <FolderOpen className="size-3.5 shrink-0 text-[var(--brand)]" />
                <span className="truncate">
                  {src.spaceName} / {src.relativePath}
                </span>
              </span>
              <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ))}
        </div>
      ) : null}

      {/* Metadata & HTTP headers (clean hairline-divided rows, inline editable) */}
      <div className="space-y-1.5 border-t border-border/45 pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">元数据与响应头</span>
          {!editing ? (
            <button
              type="button"
              disabled={loading}
              onClick={startEdit}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              <Pencil className="size-3" />
              编辑
            </button>
          ) : null}
        </div>

        {error ? (
          <InlineError
            action={
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setAttempt((v) => v + 1)}
              >
                重试
              </Button>
            }
          >
            {error}
          </InlineError>
        ) : null}

        {editing ? (
          <div className="space-y-2.5 rounded-xl border border-border/80 bg-muted/20 p-2.5">
            {saveError ? <InlineError>{saveError}</InlineError> : null}
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">Content-Type</label>
              <Input
                value={contentType}
                onChange={(e) => setContentType(e.target.value)}
                placeholder="image/webp"
                disabled={saving}
                className="h-7 font-mono text-[11px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">Cache-Control</label>
              <div className="flex flex-wrap gap-1">
                {CACHE_CONTROL_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    disabled={saving}
                    onClick={() => setCacheControl(preset.value)}
                    className="cursor-pointer rounded border border-border/80 bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <Input
                value={cacheControl}
                onChange={(e) => setCacheControl(e.target.value)}
                placeholder="public, max-age=31536000"
                disabled={saving}
                className="h-7 font-mono text-[11px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">Content-Disposition</label>
              <Input
                value={contentDisposition}
                onChange={(e) => setContentDisposition(e.target.value)}
                placeholder="inline"
                disabled={saving}
                className="h-7 font-mono text-[11px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground">Content-Encoding</label>
              <Input
                value={contentEncoding}
                onChange={(e) => setContentEncoding(e.target.value)}
                placeholder="gzip / br"
                disabled={saving}
                className="h-7 font-mono text-[11px]"
              />
            </div>
            <div className="space-y-1.5 border-t border-border/60 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-muted-foreground">x-amz-meta-*</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  onClick={() =>
                    setPairs((cur) => [...cur, { id: nextPairId(), key: "", value: "" }])
                  }
                >
                  <Plus className="size-3" /> 添加
                </Button>
              </div>
              {pairs.map((pair) => (
                <div key={pair.id} className="flex items-center gap-1">
                  <Input
                    value={pair.key}
                    onChange={(e) =>
                      setPairs((cur) =>
                        cur.map((p) => (p.id === pair.id ? { ...p, key: e.target.value } : p)),
                      )
                    }
                    placeholder="key"
                    disabled={saving}
                    className="h-7 flex-1 font-mono text-[11px]"
                  />
                  <Input
                    value={pair.value}
                    onChange={(e) =>
                      setPairs((cur) =>
                        cur.map((p) => (p.id === pair.id ? { ...p, value: e.target.value } : p)),
                      )
                    }
                    placeholder="value"
                    disabled={saving}
                    className="h-7 flex-1 font-mono text-[11px]"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={saving}
                    onClick={() => setPairs((cur) => cur.filter((p) => p.id !== pair.id))}
                  >
                    <Trash2 className="size-3 text-muted-foreground hover:text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-1.5 pt-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                取消
              </Button>
              <AsyncButton
                type="button"
                size="xs"
                busy={saving}
                onClick={() => void saveMetadata()}
              >
                保存
              </AsyncButton>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            <InfoRow label="体积" value={formatBytes(metadata?.size ?? file.size)} />
            <InfoRow
              label="修改时间"
              value={formatDate(metadata?.lastModified ?? file.lastModified)}
            />
            <InfoRow
              label="ETag"
              value={metadata?.etag ?? file.etag ?? ""}
              mono
              truncateMiddle
              copyLabel="ETag"
            />
            <InfoRow
              label="Content-Type"
              value={loading ? "读取中…" : (metadata?.contentType ?? "—")}
              mono
            />
            {metadata?.cacheControl ? (
              <InfoRow label="Cache-Control" value={metadata.cacheControl} mono truncateMiddle />
            ) : null}
            {metadata?.contentDisposition ? (
              <InfoRow label="Disposition" value={metadata.contentDisposition} mono truncateMiddle />
            ) : null}
            {metadata?.contentEncoding ? (
              <InfoRow label="Encoding" value={metadata.contentEncoding} mono />
            ) : null}
            {metadata &&
              Object.entries(metadata.metadata).map(([k, v]) => (
                <InfoRow key={k} label={`meta.${k}`} value={v} mono truncateMiddle />
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

const DRAWER_EXIT_MS = 240;

export function InspectorDrawer({
  open,
  target,
  hasFooter = true,
  onClose,
}: {
  open: boolean;
  target: InspectorTarget | null;
  hasFooter?: boolean;
  onClose: () => void;
}) {
  const isActive = open && target !== null;
  const [mounted, setMounted] = useState(isActive);
  const [shown, setShown] = useState(isActive);

  // Mount synchronously on the opening render so the width transition starts cleanly from w-0.
  if (isActive && !mounted) {
    setMounted(true);
  }

  const lastTargetRef = useRef<InspectorTarget | null>(target);
  if (target) {
    lastTargetRef.current = target;
  }
  const activeTarget = target ?? lastTargetRef.current;

  useEffect(() => {
    if (isActive) {
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(frame1);
        if (frame2) cancelAnimationFrame(frame2);
      };
    }

    if (!mounted) return;
    setShown(false);
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(
      () => {
        setMounted(false);
      },
      reduced ? 0 : DRAWER_EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isActive, mounted]);

  if (!mounted || !activeTarget) return null;

  const count = activeTarget.files.length;
  const totalBytes = activeTarget.files.reduce((sum, f) => sum + f.size, 0);

  return (
    <aside
      aria-label="文件详情检查器"
      aria-hidden={!shown}
      className={cn(
        "h-full shrink-0 overflow-hidden transition-[width] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        shown ? "w-[272px] xl:w-[288px]" : "pointer-events-none w-0",
      )}
    >
      <div
        className={cn(
          "flex h-full w-[272px] flex-col border-l border-border/60 bg-transparent transition-[transform,opacity] duration-[210ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none xl:w-[288px]",
          shown ? "translate-x-0 opacity-100" : "translate-x-3 opacity-0",
        )}
      >
      {/* Top h-12 header: aligns 1:1 with AppHeader's h-12 border-b across the full window */}
      <div
        data-window-drag
        className="flex h-12 shrink-0 select-none items-center justify-between border-b border-border/60 px-4"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground/90">
          <Info className="size-3.5 text-muted-foreground" />
          <span>{count > 1 ? `已选 ${count} 项` : "详情"}</span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label="收起详情栏"
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {count === 0 ? (
            <div className="space-y-4">
              {activeTarget.kind === "local" && activeTarget.folderPath ? (
                <div className={cn(GLASS_INSET, "space-y-2 p-3")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      当前文件夹路径
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(activeTarget.folderPath ?? "")
                          .then(() => notify("已复制目录路径", "success"));
                      }}
                      className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <Copy className="size-3" />
                      复制
                    </button>
                  </div>
                  <p className="break-all font-mono text-[11px] leading-relaxed text-foreground">
                    {activeTarget.folderPath}
                  </p>
                </div>
              ) : null}
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                <span className="flex size-9 items-center justify-center rounded-xl border border-black/[0.06] bg-white/55 text-muted-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:border-white/[0.07] dark:bg-white/[0.04] dark:shadow-none">
                  <Info className="size-4" />
                </span>
                <p className="text-xs font-medium text-foreground">未选中文件</p>
                <p className="max-w-[200px] text-[11px] leading-relaxed text-muted-foreground">
                  单击任意文件查看属性与操作，双击或按 Space 大图预览。
                </p>
              </div>
            </div>
          ) : count > 1 ? (
            <div className="space-y-4">
              <div className={cn(GLASS_INSET, "p-3 text-center")}>
                <p className="text-sm font-semibold tabular-nums text-foreground">
                  已选中 {count} 个项目
                </p>
                <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                  总大小 {formatBytes(totalBytes)}
                </p>
              </div>

              {activeTarget.kind === "local" ? (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={activeTarget.busyAction}
                    onClick={() =>
                      activeTarget.onCopyCloudLink(
                        activeTarget.files.map((f) => f.relativePath),
                      )
                    }
                    className={PRIMARY_ACTION_BTN}
                  >
                    <LinkIcon className="size-3.5 shrink-0" />
                    <span>
                      {activeTarget.files.every((f) => f.uploads.length > 0)
                        ? "复制云端链接"
                        : "上传并复制链接"}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={activeTarget.busyAction}
                    onClick={() =>
                      activeTarget.onPromote(activeTarget.files.map((f) => f.relativePath))
                    }
                    className={SECONDARY_FULL_BTN}
                  >
                    <CloudUpload className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>上传到桶</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeTarget.busyAction}
                    onClick={() =>
                      activeTarget.onMove(activeTarget.files.map((f) => f.relativePath))
                    }
                    className={SECONDARY_FULL_BTN}
                  >
                    <FolderInput className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>移动</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {activeTarget.onDownloadMany ? (
                    <button
                      type="button"
                      onClick={() => activeTarget.onDownloadMany?.(activeTarget.files)}
                      className={PRIMARY_ACTION_BTN}
                    >
                      <Download className="size-3.5 shrink-0" />
                      <span>打包下载</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => activeTarget.onShare(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <Share2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>批量分享</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => activeTarget.onMove(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <FolderInput className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>移动</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => activeTarget.onCopy(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <CopyPlus className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>复制</span>
                  </button>
                </div>
              )}
            </div>
          ) : activeTarget.kind === "local" ? (
            <LocalSingleInspector target={activeTarget} file={activeTarget.files[0]!} />
          ) : (
            <CloudSingleInspector target={activeTarget} file={activeTarget.files[0]!} />
          )}
        </div>
      </ScrollArea>

      {/* Bottom h-12 footer: aligns 1:1 with stage footer's h-12 border-t across the full window */}
      {hasFooter ? (
        <div className="flex h-12 shrink-0 items-center justify-center border-t border-border/60 px-4 select-none">
          {count > 0 ? (
            <button
              type="button"
              onClick={() =>
                activeTarget.kind === "local"
                  ? activeTarget.onDelete(activeTarget.files)
                  : activeTarget.onDelete(activeTarget.files)
              }
              className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-xs font-medium text-destructive/85 transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-3.5 shrink-0" />
              <span>{activeTarget.kind === "local" ? "移到废纸篓" : "删除云端对象"}</span>
            </button>
          ) : activeTarget.kind === "local" && activeTarget.onRevealFolder ? (
            <button
              type="button"
              onClick={activeTarget.onRevealFolder}
              className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-xs text-muted-foreground transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
            >
              <FolderOpen className="size-3.5 shrink-0" />
              <span>在访达中打开目录</span>
            </button>
          ) : (
            <span className="text-[11px] text-muted-foreground/65">⌘I 开关详情</span>
          )}
        </div>
      ) : null}
      </div>
    </aside>
  );
}
