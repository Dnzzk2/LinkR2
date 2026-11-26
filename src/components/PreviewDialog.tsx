import { useEffect, useRef, useState } from "react";
import {
  Clipboard,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { Dialog } from "./Dialog";
import { extensionOf, fileKind, formatBytes, messageOf } from "@/lib/format";
import {
  getCachedPreview,
  previewCacheKey,
  setCachedPreview,
} from "@/lib/previewCache";
import type { FileEntry } from "@/types";
import { CodeBlock } from "./preview/CodeBlock";
import { CsvPreview } from "./preview/CsvPreview";
import { DocxPreview } from "./preview/DocxPreview";
import { JsonPreview } from "./preview/JsonPreview";
import { MarkdownPreview } from "./preview/MarkdownPreview";
import { XlsxPreview } from "./preview/XlsxPreview";
import { ZipPreview } from "./preview/ZipPreview";

const TEXT_LIMIT = 2 * 1024 * 1024;
const BINARY_LIMIT = 25 * 1024 * 1024;

type PreviewDialogProps = {
  file: FileEntry | null;
  bucket: string;
  connectionId: string;
  onClose: () => void;
  onDownload: (file: FileEntry) => void;
};

export function PreviewDialog({
  file,
  bucket,
  connectionId,
  onClose,
  onDownload,
}: PreviewDialogProps) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<"rich" | "source">("rich");
  const lastFile = useRef<FileEntry | null>(null);
  if (file) lastFile.current = file;
  const displayFile = file ?? lastFile.current;

  useEffect(() => {
    setMode(file && fileKind(file.name) === "html" ? "source" : "rich");
  }, [file?.key]);

  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    let cancelled = false;
    const kind = fileKind(file.name);
    const needsText = ["markdown", "csv", "json", "code", "text", "html"].includes(kind);
    const needsBuffer = ["xlsx", "docx", "zip"].includes(kind);
    const textCacheKey =
      needsText && file.size > 0 && file.size <= TEXT_LIMIT
        ? previewCacheKey(connectionId, bucket, file)
        : null;

    setUrl(null);
    setText(null);
    setBuffer(null);
    setError(null);
    setNotice(null);
    setImageLoaded(false);

    if (textCacheKey) {
      const cached = getCachedPreview(textCacheKey);
      if (cached !== null) {
        setText(cached);
        setLoading(false);
        return () => {
          cancelled = true;
          controller.abort();
        };
      }
    }

    setLoading(true);

    api
      .presignDownload(bucket, file.key, false)
      .then(async ({ url: signedUrl }) => {
        if (cancelled) return;
        setUrl(signedUrl);

        if (needsText) {
          if (file.size > TEXT_LIMIT) {
            setNotice(t("文件超过 {size}，暂不解析内容。", { size: formatBytes(TEXT_LIMIT) }));
            return;
          }
          if (file.size === 0) {
            setText("");
            return;
          }
          const response = await fetch(signedUrl, { signal: controller.signal });
          if (!response.ok) throw new Error(t("读取失败（HTTP {status}）", { status: response.status }));
          const body = await response.text();
          if (!cancelled) {
            setText(body);
            if (textCacheKey) setCachedPreview(textCacheKey, body);
          }
        }

        if (needsBuffer) {
          if (file.size > BINARY_LIMIT) {
            setNotice(t("文件超过 {size}，暂不解析内容。", { size: formatBytes(BINARY_LIMIT) }));
            return;
          }
          const response = await fetch(signedUrl, { signal: controller.signal });
          if (!response.ok) throw new Error(t("读取失败（HTTP {status}）", { status: response.status }));
          const body = await response.arrayBuffer();
          if (!cancelled) setBuffer(body);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled && !(cause instanceof DOMException && cause.name === "AbortError")) {
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [file, bucket, connectionId, attempt]);

  const kind = displayFile ? fileKind(displayFile.name) : "other";
  const isTextKind = ["markdown", "csv", "json", "code", "text", "html"].includes(
    kind,
  );
  const supportsRich = ["markdown", "csv", "json", "code"].includes(kind);
  const sourceMode = mode === "source" && isTextKind && text !== null;


  async function copyText(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(message);
    } catch {
      toast.error(t("复制内容失败"));
    }
  }

  function copyContent() {
    if (text === null) return;
    void copyText(text, t("已复制内容"));
  }

  function renderRich() {
    if (!displayFile) return null;
    if (sourceMode) {
      return (
        <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-4 text-xs leading-relaxed">
          {text}
        </pre>
      );
    }
    if (kind === "image") {
      return (
        <div className="flex h-[65vh] items-center justify-center">
          <img
            className={
              "max-h-full max-w-full object-contain transition-opacity duration-[var(--duration-sm)] ease-[var(--ease-out)] " +
              (imageLoaded ? "opacity-100" : "opacity-0")
            }
            src={url ?? undefined}
            alt={displayFile.name}
            onLoad={() => setImageLoaded(true)}
          />
        </div>
      );
    }
    if (kind === "video") {
      return (
        <video
          className="max-h-[65vh] w-full rounded-lg bg-black"
          src={url ?? undefined}
          controls
          playsInline
          preload="metadata"
        />
      );
    }
    if (kind === "audio") {
      return (
        <div className="flex h-[65vh] items-center justify-center p-6">
          <audio className="w-4/5" src={url ?? undefined} controls preload="metadata" />
        </div>
      );
    }
    if (kind === "pdf") {
      return (
        <iframe
          className="h-[65vh] w-full rounded-lg border-0 bg-white"
          src={url ?? undefined}
          aria-label={displayFile.name}
        />
      );
    }
    if (kind === "markdown" && text !== null) return <MarkdownPreview text={text} />;
    if (kind === "csv" && text !== null) {
      return (
        <CsvPreview
          text={text}
          delimiter={extensionOf(displayFile.name) === "tsv" ? "\t" : ","}
        />
      );
    }
    if (kind === "json" && text !== null) return <JsonPreview text={text} />;
    if (kind === "code" && text !== null) {
      return <CodeBlock code={text} language={extensionOf(displayFile.name)} />;
    }
    if (kind === "text" && text !== null) {
      return (
        <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-4 text-xs leading-relaxed">
          {text}
        </pre>
      );
    }
    if (kind === "html" && text !== null) {
      return (
        <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background p-4 text-xs leading-relaxed">
          {text}
        </pre>
      );
    }
    if (kind === "xlsx" && buffer) return <XlsxPreview buffer={buffer} />;
    if (kind === "docx" && buffer) return <DocxPreview buffer={buffer} />;
    if (kind === "zip" && buffer) return <ZipPreview buffer={buffer} />;
    return (
      <div className="flex min-h-72 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">{t("不支持预览这个类型。")}</p>
        <Button type="button" size="sm" onClick={() => onDownload(displayFile)}>
          {t("下载")}
        </Button>
      </div>
    );
  }

  return (
    <Dialog
      open={file !== null}
      title={displayFile?.name ?? t("预览")}
      onClose={onClose}
      className="sm:max-w-5xl"
      footer={
        displayFile ? (
          <div className="flex w-full items-center gap-3">
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatBytes(displayFile.size)}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {displayFile.key}
            </span>
            <Button type="button" size="sm" onClick={() => onDownload(displayFile)}>
              {t("下载")}
            </Button>
          </div>
        ) : null
      }
    >
      {displayFile ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {supportsRich ? (
              <div className="flex rounded-md border border-border/70 bg-muted/30 p-0.5">
                <button
                  type="button"
                  aria-pressed={mode === "rich"}
                  className={
                    "rounded px-2.5 py-1 text-xs transition-colors " +
                    (mode === "rich"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground")
                  }
                  onClick={() => setMode("rich")}
                >
                  {t("富预览")}
                </button>
                <button
                  type="button"
                  aria-pressed={mode === "source"}
                  className={
                    "rounded px-2.5 py-1 text-xs transition-colors " +
                    (mode === "source"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground")
                  }
                  onClick={() => setMode("source")}
                >
                  {t("原格式")}
                </button>
              </div>
            ) : null}

            <div className="ml-auto flex items-center gap-0.5">

              {isTextKind ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("复制内容")}
                  title={t("复制内容")}
                  disabled={text === null}
                  onClick={copyContent}
                >
                  <Clipboard />
                </Button>
              ) : null}

            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="min-w-0 flex-1 overflow-hidden rounded-lg bg-muted/40">
              {loading ? (
                <div className="flex min-h-72 items-center justify-center">
                  <p className="p-6 text-sm text-muted-foreground">{t("加载中…")}</p>
                </div>
              ) : null}

              {!loading && error ? (
                <div className="flex min-h-72 flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm text-destructive">{error}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    {t("重试")}
                  </Button>
                </div>
              ) : null}

              {!loading && !error && notice ? (
                <div className="flex min-h-72 flex-col items-center justify-center gap-3 p-6 text-center">
                  <p className="text-sm text-muted-foreground">{notice}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onDownload(displayFile)}
                  >
                    {t("下载")}
                  </Button>
                </div>
              ) : null}

              {!loading && !error && !notice && (url !== null || text !== null || buffer !== null) ? (
                <div className="w-full">{renderRich()}</div>
              ) : null}
            </div>

          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
