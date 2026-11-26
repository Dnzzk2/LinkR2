import { useCallback, useEffect, useRef, useState } from "react";
import { ImageIcon, Link2, LoaderCircle, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { extensionForType, isProcessableImage, processImage } from "@/lib/imageProcessing";
import { uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import type { ConnectionInfo } from "@/types";

const PREFIX = "img/";
const IMAGE_PATTERN = /\.(webp|jpe?g|png|avif)$/i;

type GalleryImage = {
  key: string;
  thumbKey: string;
  size: number;
  thumbUrl?: string;
  failed?: boolean;
};

type Job = {
  id: string;
  name: string;
  progress: number;
  status: "processing" | "uploading" | "done" | "error";
  error?: string;
};

type GalleryViewProps = {
  connection: ConnectionInfo | null;
  bucket: string;
  onPickBucket: () => void;
};

function baseUrlKey(connectionId: string): string {
  return `r2lab:gallery:base:${connectionId}`;
}

export function GalleryView({ connection, bucket, onPickBucket }: GalleryViewProps) {
  const { t } = useI18n();
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setBaseUrl(connection ? (localStorage.getItem(baseUrlKey(connection.id)) ?? "") : "");
  }, [connection]);

  const load = useCallback(async () => {
    if (!connection || !bucket) return;
    setLoading(true);
    setError(null);
    try {
      const collected: GalleryImage[] = [];
      let token: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const listing = await api.objects(bucket, PREFIX, token, connection.id, true);
        for (const file of listing.files) {
          if (!IMAGE_PATTERN.test(file.key) || /\.thumb\.[a-z0-9]+$/i.test(file.key)) continue;
          collected.push({
            key: file.key,
            thumbKey: file.key.replace(IMAGE_PATTERN, (match) => `.thumb${match}`),
            size: file.size,
          });
        }
        token = listing.nextToken;
        if (!token) break;
      }

      // Presign thumbnails in small batches so a big bucket stays responsive.
      const withUrls: GalleryImage[] = [];
      for (let index = 0; index < collected.length; index += 4) {
        const chunk = collected.slice(index, index + 4);
        const resolved = await Promise.all(
          chunk.map(async (image) => {
            try {
              const { url } = await api.presignDownload(bucket, image.thumbKey, false, { expiresIn: 3600 });
              return { ...image, thumbUrl: url };
            } catch {
              return { ...image, failed: true };
            }
          }),
        );
        withUrls.push(...resolved);
      }
      setImages(withUrls);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [bucket, connection]);

  useEffect(() => {
    void load();
  }, [load]);

  const uploadBlob = useCallback(
    async (key: string, blob: Blob, type: string, jobId: string, from: number, to: number) => {
      if (!connection) return;
      const file = new File([blob], key.split("/").pop() ?? key, { type });
      await uploadFile({
        bucket,
        key,
        file,
        contentType: type,
        connectionId: connection.id,
        signal: new AbortController().signal,
        onProgress: (progress) =>
          setJobs((current) =>
            current.map((job) =>
              job.id === jobId
                ? { ...job, status: "uploading", progress: from + (to - from) * progress }
                : job,
            ),
          ),
      });
    },
    [bucket, connection],
  );

  const handleFiles = useCallback(
    async (files: File[]) => {
      if (!connection || !bucket) {
        onPickBucket();
        return;
      }
      const imagesOnly = files.filter(isProcessableImage);
      if (imagesOnly.length === 0) {
        toast.error(t("只支持图片文件"));
        return;
      }
      for (const file of imagesOnly) {
        const jobId = crypto.randomUUID();
        setJobs((current) => [
          { id: jobId, name: file.name, progress: 0, status: "processing" },
          ...current,
        ]);
        try {
          const processed = await processImage(file);
          const now = new Date();
          const folder = `${PREFIX}${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/`;
          const extension = extensionForType(processed.type);
          const key = `${folder}${processed.hash}.${extension}`;
          const thumbKey = `${folder}${processed.hash}.thumb.${extension}`;
          await uploadBlob(key, processed.blob, processed.type, jobId, 0, 0.85);
          await uploadBlob(thumbKey, processed.thumb, processed.type, jobId, 0.85, 1);
          setJobs((current) =>
            current.map((job) =>
              job.id === jobId ? { ...job, progress: 1, status: "done" } : job,
            ),
          );
        } catch (cause) {
          setJobs((current) =>
            current.map((job) =>
              job.id === jobId
                ? { ...job, status: "error", error: cause instanceof Error ? cause.message : String(cause) }
                : job,
            ),
          );
        }
      }
      await load();
    },
    [bucket, connection, load, onPickBucket, t, uploadBlob],
  );

  const copyMarkdown = useCallback(
    async (image: GalleryImage) => {
      if (!bucket) return;
      const name = image.key.split("/").pop() ?? "image";
      let url: string;
      if (baseUrl.trim()) {
        url = `${baseUrl.trim().replace(/\/+$/, "")}/${image.key}`;
      } else {
        const presigned = await api.presignDownload(bucket, image.key, false, { expiresIn: 3600 });
        url = presigned.url;
      }
      try {
        await navigator.clipboard.writeText(`![${name}](${url})`);
        toast.success(baseUrl.trim() ? t("已复制 Markdown 链接") : t("已复制临时链接（未绑定域名，会过期）"));
      } catch {
        toast.error(t("复制失败，请手动选择。"));
      }
    },
    [baseUrl, bucket, t],
  );

  const remove = useCallback(
    async (image: GalleryImage) => {
      if (!bucket) return;
      if (!window.confirm(t("删除这张图片？已经引用它的链接会失效。"))) return;
      try {
        await api.deleteObject(bucket, image.key);
        await api.deleteObject(bucket, image.thumbKey).catch(() => undefined);
        toast.success(t("已删除"));
        await load();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [bucket, load, t],
  );

  if (!connection) {
    return <p className="text-sm text-muted-foreground">{t("先添加一个连接。")}</p>;
  }
  if (!bucket) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("图库需要一个桶。选一个桶后再回来。")}</p>
        <Button type="button" size="sm" onClick={onPickBucket}>
          {t("选择桶")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl leading-none tracking-tight">{t("图库")}</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            {connection.name} · {bucket} · {t("图片在本机处理好再上传")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {t("公开域名")}
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              onBlur={() => {
                if (!connection) return;
                const value = baseUrl.trim();
                if (value) localStorage.setItem(baseUrlKey(connection.id), value);
                else localStorage.removeItem(baseUrlKey(connection.id));
              }}
              placeholder="https://cdn.example.com"
              className="h-8 w-56 rounded-md border border-border/70 bg-background px-2 text-xs text-foreground"
            />
          </label>
          <Button type="button" size="sm" onClick={() => fileInput.current?.click()}>
            <Upload /> {t("上传图片")}
          </Button>
        </div>
      </div>

      <div
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files);
          if (files.length > 0) {
            event.preventDefault();
            void handleFiles(files);
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void handleFiles(Array.from(event.dataTransfer.files));
        }}
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition-colors",
          dragging ? "border-[var(--brand)] bg-[var(--brand-soft)]/40" : "border-border/70 bg-muted/20",
        )}
      >
        <ImageIcon className="size-5 text-muted-foreground" />
        <p className="text-sm">{t("拖拽或粘贴图片到这里")}</p>
        <p className="text-xs text-muted-foreground">
          {t("自动缩放、转 WebP、生成缩略图，按哈希命名")}
        </p>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void handleFiles(files);
          }}
        />
      </div>

      {jobs.length > 0 ? (
        <div className="space-y-1.5">
          {jobs.map((job) => (
            <div key={job.id} className="flex items-center gap-2 text-xs">
              {job.status === "done" ? (
                <span className="text-emerald-600 dark:text-emerald-500">✓</span>
              ) : job.status === "error" ? (
                <span className="text-destructive">!</span>
              ) : (
                <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{job.name}</span>
              <span className="tabular-nums text-muted-foreground">
                {job.status === "processing"
                  ? t("处理中…")
                  : job.status === "error"
                    ? job.error
                    : `${Math.round(job.progress * 100)}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {loading && images.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("读取中…")}</p>
      ) : images.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("还没有图片，拖一张进来。")}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((image) => (
            <div key={image.key} className="group relative overflow-hidden rounded-lg border border-border/70 bg-muted/20">
              <button
                type="button"
                className="block w-full text-left"
                onClick={() => void copyMarkdown(image)}
                title={t("点击复制 Markdown 链接")}
              >
                {image.thumbUrl ? (
                  <img
                    src={image.thumbUrl}
                    alt={image.key}
                    loading="lazy"
                    className="aspect-[4/3] w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-[4/3] items-center justify-center text-muted-foreground">
                    <ImageIcon className="size-5" />
                  </div>
                )}
                <div className="flex items-center gap-1 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {image.key.split("/").pop()}
                  </span>
                  <Link2 className="size-3 shrink-0 text-muted-foreground" />
                </div>
              </button>
              <button
                type="button"
                onClick={() => void remove(image)}
                aria-label={t("删除图片")}
                className="absolute top-1.5 right-1.5 rounded-md bg-background/80 p-1 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
