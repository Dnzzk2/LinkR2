import { useEffect, useState } from "react";
import { Copy, Download, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { AsyncButton } from "@/components/AsyncButton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAnimatedHeight } from "@/hooks/useAnimatedHeight";
import { useLastValue } from "@/hooks/useLastValue";
import { api, type ObjectMetadata } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import type { FileEntry } from "@/types";
import { Dialog } from "./Dialog";

type MetaPair = { id: string; key: string; value: string };

let pairCounter = 1;
function nextPairId(): string {
  pairCounter += 1;
  return `meta-${pairCounter}`;
}

const CACHE_CONTROL_PRESETS = [
  { label: "1 年不可变", value: "public, max-age=31536000, immutable" },
  { label: "1 天缓存", value: "public, max-age=86400" },
  { label: "不缓存", value: "no-cache, no-store, must-revalidate" },
] as const;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-md border border-border px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-all text-sm tabular-nums">{value || "—"}</dd>
    </div>
  );
}

function MetadataEditorForm({
  contentType,
  cacheControl,
  contentDisposition,
  contentEncoding,
  pairs,
  saving,
  error,
  onContentTypeChange,
  onCacheControlChange,
  onContentDispositionChange,
  onContentEncodingChange,
  onAddPair,
  onChangePair,
  onRemovePair,
}: {
  contentType: string;
  cacheControl: string;
  contentDisposition: string;
  contentEncoding: string;
  pairs: MetaPair[];
  saving: boolean;
  error: string | null;
  onContentTypeChange: (value: string) => void;
  onCacheControlChange: (value: string) => void;
  onContentDispositionChange: (value: string) => void;
  onContentEncodingChange: (value: string) => void;
  onAddPair: () => void;
  onChangePair: (id: string, patch: Partial<Pick<MetaPair, "key" | "value">>) => void;
  onRemovePair: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      {error ? (
        <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="meta-content-type" className="text-xs text-muted-foreground">
            Content-Type
          </label>
          <Input
            id="meta-content-type"
            value={contentType}
            onChange={(e) => onContentTypeChange(e.target.value)}
            placeholder="image/webp"
            disabled={saving}
            className="h-8 font-mono text-xs"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="meta-content-encoding" className="text-xs text-muted-foreground">
            Content-Encoding
          </label>
          <Input
            id="meta-content-encoding"
            value={contentEncoding}
            onChange={(e) => onContentEncodingChange(e.target.value)}
            placeholder="gzip / br"
            disabled={saving}
            className="h-8 font-mono text-xs"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <label htmlFor="meta-cache-control" className="text-xs text-muted-foreground">
            Cache-Control
          </label>
          <div className="flex flex-wrap items-center gap-1">
            {CACHE_CONTROL_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                disabled={saving}
                onClick={() => onCacheControlChange(preset.value)}
                className="cursor-pointer rounded border border-border/80 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t(preset.label)}
              </button>
            ))}
          </div>
        </div>
        <Input
          id="meta-cache-control"
          value={cacheControl}
          onChange={(e) => onCacheControlChange(e.target.value)}
          placeholder="public, max-age=31536000, immutable"
          disabled={saving}
          className="h-8 font-mono text-xs"
        />
      </div>

      <div className="space-y-1">
        <label htmlFor="meta-content-disposition" className="text-xs text-muted-foreground">
          Content-Disposition
        </label>
        <Input
          id="meta-content-disposition"
          value={contentDisposition}
          onChange={(e) => onContentDispositionChange(e.target.value)}
          placeholder='inline / attachment; filename="example.png"'
          disabled={saving}
          className="h-8 font-mono text-xs"
        />
      </div>

      <div className="space-y-2 border-t border-border/60 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">
            {t("自定义元数据")} <span className="font-mono text-[11px] text-muted-foreground">(x-amz-meta-*)</span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={saving}
            onClick={onAddPair}
          >
            <Plus /> {t("添加")}
          </Button>
        </div>

        {pairs.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("暂无自定义元数据。")}</p>
        ) : (
          <div className="space-y-1.5">
            {pairs.map((pair) => (
              <div key={pair.id} className="flex items-center gap-1.5">
                <Input
                  value={pair.key}
                  onChange={(e) => onChangePair(pair.id, { key: e.target.value })}
                  placeholder="key"
                  disabled={saving}
                  aria-label={t("元数据键名")}
                  className="h-8 flex-1 font-mono text-xs"
                />
                <Input
                  value={pair.value}
                  onChange={(e) => onChangePair(pair.id, { value: e.target.value })}
                  placeholder="value"
                  disabled={saving}
                  aria-label={t("元数据值")}
                  className="h-8 flex-[1.4] font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("删除")}
                  disabled={saving}
                  onClick={() => onRemovePair(pair.id)}
                >
                  <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground">
        {t("通过 S3 原地 CopyObject (REPLACE) 更新响应头，无需重新上传文件内容。")}
      </p>
    </div>
  );
}

export function DetailsDialog({
  file,
  bucket,
  connectionId,
  onClose,
  onPreview,
  onDownload,
}: {
  file: FileEntry | null;
  bucket: string;
  connectionId: string;
  onClose: () => void;
  onPreview: (file: FileEntry) => void;
  onDownload: (file: FileEntry) => void;
}) {
  const { t } = useI18n();
  const [metadata, setMetadata] = useState<ObjectMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const bodyHeightRef = useAnimatedHeight<HTMLDivElement>(260);
  const [contentType, setContentType] = useState("");
  const [cacheControl, setCacheControl] = useState("");
  const [contentDisposition, setContentDisposition] = useState("");
  const [contentEncoding, setContentEncoding] = useState("");
  const [pairs, setPairs] = useState<MetaPair[]>([]);
  const displayFile = useLastValue(file);

  const fileKey = file?.key ?? null;
  const [prevFileKey, setPrevFileKey] = useState<string | null>(fileKey);
  if (fileKey !== prevFileKey) {
    setPrevFileKey(fileKey);
    setEditing(false);
    setSaveError(null);
  }

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMetadata(null);

    api
      .headObject(bucket, file.key, connectionId)
      .then((result) => {
        if (!cancelled) setMetadata(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(messageOf(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file, bucket, connectionId, attempt]);

  function startEdit() {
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
  }

  async function saveMetadata() {
    if (!displayFile || saving) return;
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
        bucket,
        displayFile.key,
        {
          contentType: contentType.trim() || undefined,
          cacheControl: cacheControl.trim() || undefined,
          contentDisposition: contentDisposition.trim() || undefined,
          contentEncoding: contentEncoding.trim() || undefined,
          metadata: customMeta,
        },
        connectionId,
      );
      setMetadata(updated);
      setEditing(false);
      toast.success(t("已更新对象响应头与元数据"));
    } catch (cause) {
      setSaveError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  }

  async function copyKey() {
    if (!displayFile) return;
    try {
      await navigator.clipboard.writeText(displayFile.key);
      toast.success(t("已复制对象 key"));
    } catch {
      toast.error(t("复制失败，请手动选择。"));
    }
  }

  return (
    <Dialog
      open={file !== null}
      title={t(editing ? "编辑响应头与元数据" : "对象详情")}
      onClose={() => {
        if (!saving) onClose();
      }}
      className="sm:max-w-lg"
      footer={
        displayFile ? (
          editing ? (
            <div className="flex w-full flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                {t("取消")}
              </Button>
              <AsyncButton
                type="button"
                busy={saving}
                onClick={() => void saveMetadata()}
              >
                {t("保存")}
              </AsyncButton>
            </div>
          ) : (
            <div className="flex w-full flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                {t("关闭")}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={startEdit}
              >
                <Pencil /> {t("编辑元数据")}
              </Button>
              <Button type="button" variant="outline" onClick={() => onPreview(displayFile)}>
                <Eye /> {t("预览")}
              </Button>
              <Button type="button" onClick={() => onDownload(displayFile)}>
                <Download /> {t("下载")}
              </Button>
            </div>
          )
        ) : null
      }
    >
      {displayFile ? (
        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Key</p>
                <p className="mt-0.5 break-all font-mono text-xs">{displayFile.key}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void copyKey()}
              >
                <Copy /> {t("复制")}
              </Button>
            </div>
          </div>

          <div ref={bodyHeightRef} className="space-y-4">
          {editing ? (
            <MetadataEditorForm
              contentType={contentType}
              cacheControl={cacheControl}
              contentDisposition={contentDisposition}
              contentEncoding={contentEncoding}
              pairs={pairs}
              saving={saving}
              error={saveError}
              onContentTypeChange={setContentType}
              onCacheControlChange={setCacheControl}
              onContentDispositionChange={setContentDisposition}
              onContentEncodingChange={setContentEncoding}
              onAddPair={() =>
                setPairs((current) => [...current, { id: nextPairId(), key: "", value: "" }])
              }
              onChangePair={(id, patch) =>
                setPairs((current) =>
                  current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
                )
              }
              onRemovePair={(id) =>
                setPairs((current) => current.filter((item) => item.id !== id))
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="font-normal">
                  {bucket}
                </Badge>
                {metadata?.storageClass ? (
                  <Badge variant="outline" className="font-normal">
                    {metadata.storageClass}
                  </Badge>
                ) : null}
                {loading ? (
                  <span className="text-xs text-muted-foreground">{t("读取元数据…")}</span>
                ) : null}
              </div>

              {error ? (
                <div className="flex items-center justify-between gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  <span className="min-w-0 break-all">{error}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    {t("重试")}
                  </Button>
                </div>
              ) : null}

              <dl className="grid gap-2 sm:grid-cols-2">
                <Row label={t("大小")} value={formatBytes(metadata?.size ?? displayFile.size)} />
                <Row
                  label={t("最后修改")}
                  value={formatDate(metadata?.lastModified ?? displayFile.lastModified)}
                />
                <Row label="ETag" value={metadata?.etag ?? displayFile.etag ?? "—"} />
                <Row label="Content-Type" value={metadata?.contentType ?? "—"} />
                <Row label="Cache-Control" value={metadata?.cacheControl ?? "—"} />
                <Row label="Content-Disposition" value={metadata?.contentDisposition ?? "—"} />
                {metadata?.contentEncoding ? (
                  <Row label="Content-Encoding" value={metadata.contentEncoding} />
                ) : null}
              </dl>

              {metadata && Object.keys(metadata.metadata).length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">{t("自定义元数据")}</h3>
                  <dl className="grid gap-2 sm:grid-cols-2">
                    {Object.entries(metadata.metadata).map(([key, value]) => (
                      <Row key={key} label={key} value={value} />
                    ))}
                  </dl>
                </div>
              ) : null}
            </>
          )}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
