import { PreviewImage } from "@/components/PreviewMedia";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FolderInput,
  FolderOpen,
  Link as LinkIcon,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, type ObjectMetadata } from "@/lib/api";
import { fileKind, formatBytes, formatDate, messageOf } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { buildPublicUrl } from "@/lib/paths";
import { thumbnailUrl } from "@/lib/thumbnailCache";
import { cn } from "@/lib/utils";
import type { FileEntry, LocalReceiptMatch } from "@/types";
import type { CloudInspectorTarget } from "./inspectorTypes";
import {
  DOCK_BAR_CLASS,
  DOCK_ITEM_CLASS,
  GLASS_INSET,
  PRIMARY_ACTION_BTN,
  InfoRow,
} from "./inspectorShared";

type MetaPair = { id: string; key: string; value: string };
let metaPairCounter = 1;
const nextPairId = () => `ins-meta-${++metaPairCounter}`;

const CACHE_CONTROL_PRESETS = [
  { label: "1 年不可变", value: "public, max-age=31536000, immutable" },
  { label: "1 天缓存", value: "public, max-age=86400" },
  { label: "不缓存", value: "no-cache, no-store, must-revalidate" },
] as const;

export function CloudSingleInspector({ target, file }: { target: CloudInspectorTarget; file: FileEntry }) {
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
              aria-label={t("大图预览")}
              className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-[9px] bg-black/[0.04] ring-1 ring-black/[0.08] dark:bg-white/[0.05] dark:ring-white/12"
            >
              <PreviewImage
                src={microThumbUrl}
                alt={file.name}
                className="block size-full object-cover"
              />
            </button>
          ) : null}
          <div className="min-w-0 flex-1">
            <div>
              <MiddleTruncate
                text={file.name}
                className="text-[14px] leading-5 font-semibold tracking-[-0.01em] text-foreground"
              />
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
              <span className="truncate">{target.bucket}</span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{formatBytes(metadata?.size ?? file.size)}</span>
              {metadata?.storageClass ? (
                <Badge variant="outline" className="h-5 min-w-0 truncate px-1.5 text-[11px] font-normal">
                  {metadata.storageClass}
                </Badge>
              ) : null}
            </div>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t("大图预览")}
                onClick={() => target.onPreview(file)}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Eye className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent className="z-[60]">
              {t("大图预览")} <kbd className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">Space</kbd>
            </TooltipContent>
          </Tooltip>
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
              <span>{t("复制公网链接")}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => target.onShare([file])}
              className={PRIMARY_ACTION_BTN}
            >
              <Share2 className="size-3.5 shrink-0" />
              <span>{t("生成分享链接")}</span>
            </button>
          )}

          <div className={DOCK_BAR_CLASS}>
            <button
              type="button"
              onClick={() => target.onDownload(file)}
              className={DOCK_ITEM_CLASS}
            >
              <Download className="size-3.5 text-muted-foreground" />
              <span>{t("下载")}</span>
            </button>
            <button
              type="button"
              onClick={() => target.onShare([file])}
              className={DOCK_ITEM_CLASS}
            >
              <Share2 className="size-3.5 text-muted-foreground" />
              <span>{t("分享")}</span>
            </button>
            <button
              type="button"
              onClick={() => target.onMove([file])}
              className={DOCK_ITEM_CLASS}
            >
              <FolderInput className="size-3.5 text-muted-foreground" />
              <span>{t("移动")}</span>
            </button>
            <button
              type="button"
              onClick={() => target.onCopy([file])}
              className={DOCK_ITEM_CLASS}
            >
              <CopyPlus className="size-3.5 text-muted-foreground" />
              <span>{t("复制")}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Object Key (compact single-click copy row) */}
      <div className="space-y-1.5 border-t border-border/45 pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground/85">{t("对象 Key")}</span>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(file.key)
                .then(() => notify(t("已复制对象 key"), "success"))
            }
            className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Copy className="size-3" />
            {t("复制")}
          </button>
        </div>
        <div
          className={cn(GLASS_INSET, "max-h-28 overflow-y-auto px-2.5 py-2 font-mono text-xs leading-relaxed slashed-zero break-all text-foreground/90 select-text")}
        >
          <bdi>{file.key}</bdi>
        </div>
      </div>

      {/* Local origin match (read-only hint if uploaded from a local space) */}
      {localSources.length > 0 ? (
        <div className="space-y-1.5 border-t border-border/45 pt-4">
          <p className="text-xs font-medium text-foreground/85">{t("关联本地来源")}</p>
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
          <span className="text-xs font-medium text-foreground/85">{t("元数据与响应头")}</span>
          {!editing ? (
            <button
              type="button"
              disabled={loading}
              onClick={startEdit}
              className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              <Pencil className="size-3" />
              {t("编辑")}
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
                {t("重试")}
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
              <label className="text-xs text-muted-foreground">Content-Type</label>
              <Input
                aria-label="Content-Type"
                value={contentType}
                onChange={(e) => setContentType(e.target.value)}
                placeholder="image/webp"
                disabled={saving}
                className="h-7 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Cache-Control</label>
              <div className="flex flex-wrap gap-1">
                {CACHE_CONTROL_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    disabled={saving}
                    onClick={() => setCacheControl(preset.value)}
                    className="cursor-pointer rounded border border-border/80 bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                  >
                    {t(preset.label)}
                  </button>
                ))}
              </div>
              <Input
                aria-label="Cache-Control"
                value={cacheControl}
                onChange={(e) => setCacheControl(e.target.value)}
                placeholder="public, max-age=31536000"
                disabled={saving}
                className="h-7 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Content-Disposition</label>
              <Input
                aria-label="Content-Disposition"
                value={contentDisposition}
                onChange={(e) => setContentDisposition(e.target.value)}
                placeholder="inline"
                disabled={saving}
                className="h-7 font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Content-Encoding</label>
              <Input
                aria-label="Content-Encoding"
                value={contentEncoding}
                onChange={(e) => setContentEncoding(e.target.value)}
                placeholder="gzip / br"
                disabled={saving}
                className="h-7 font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5 border-t border-border/60 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">x-amz-meta-*</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  onClick={() =>
                    setPairs((cur) => [...cur, { id: nextPairId(), key: "", value: "" }])
                  }
                >
                  <Plus className="size-3" /> {t("添加")}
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
                    aria-label="x-amz-meta-* key"
                    placeholder="key"
                    disabled={saving}
                    className="h-7 flex-1 font-mono text-xs"
                  />
                  <Input
                    value={pair.value}
                    onChange={(e) =>
                      setPairs((cur) =>
                        cur.map((p) => (p.id === pair.id ? { ...p, value: e.target.value } : p)),
                      )
                    }
                    aria-label="x-amz-meta-* value"
                    placeholder="value"
                    disabled={saving}
                    className="h-7 flex-1 font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("删除元数据")}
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
                {t("取消")}
              </Button>
              <AsyncButton
                type="button"
                size="xs"
                busy={saving}
                onClick={() => void saveMetadata()}
              >
                {t("保存")}
              </AsyncButton>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            <InfoRow label={t("体积")} mono value={formatBytes(metadata?.size ?? file.size)} />
            <InfoRow
              label={t("修改时间")}
              mono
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
              value={loading ? t("读取中…") : (metadata?.contentType ?? "—")}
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

