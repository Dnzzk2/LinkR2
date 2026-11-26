import { useEffect, useRef, useState } from "react";
import { Copy, Download, Eye } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatBytes, formatDate, messageOf } from "@/lib/format";
import type { FileEntry } from "@/types";
import { Dialog } from "./Dialog";

type Metadata = Awaited<ReturnType<typeof api.headObject>>;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-md border border-border px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-all text-sm tabular-nums">{value || "—"}</dd>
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
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lastFile = useRef<FileEntry | null>(null);
  if (file) lastFile.current = file;
  const displayFile = file ?? lastFile.current;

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
      title={t("对象详情")}
      onClose={onClose}
      className="sm:max-w-lg"
      footer={
        displayFile ? (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("关闭")}
            </Button>
            <Button type="button" variant="outline" onClick={() => onPreview(displayFile)}>
              <Eye /> {t("预览")}
            </Button>
            <Button type="button" onClick={() => onDownload(displayFile)}>
              <Download /> {t("下载")}
            </Button>
          </div>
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
        </div>
      ) : null}
    </Dialog>
  );
}
