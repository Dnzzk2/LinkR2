import { useEffect, useMemo, useRef, useState } from "react";
import {
  Braces,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  CloudUpload,
  Download,
  FolderOpen,
  Globe,
  Info,
  Link as LinkIcon,
  Save,
} from "lucide-react";
import { notify } from "@/lib/notify";

import { AsyncButton } from "@/components/AsyncButton";
import { Button } from "@/components/ui/button";
import { ErrorState, InlineError } from "@/components/ui/error-state";
import { useLastValue } from "@/hooks/useLastValue";
import { logActivity } from "@/lib/activity";
import { api, putFile } from "@/lib/api";
import { adjacentFiles, findFileIndex, stepGalleryIndex } from "@/lib/gallery";
import { useI18n } from "@/lib/i18n";
import { buildPublicUrl, contentTypeForFilename } from "@/lib/paths";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog } from "./Dialog";
import { extensionOf, fileKind, formatBytes, messageOf } from "@/lib/format";
import {
  getCachedPreview,
  getCachedPreviewUrl,
  previewCacheKey,
  setCachedPreview,
  setCachedPreviewUrl,
} from "@/lib/previewCache";
import type { FileEntry } from "@/types";
import { CodeBlock, CodeSkeleton } from "./preview/CodeBlock";
import { CodeEditor } from "./preview/CodeEditor";
import { CsvPreview } from "./preview/CsvPreview";
import { DocxPreview } from "./preview/DocxPreview";
import { ImagePreview } from "./preview/ImagePreview";
import { JsonPreview } from "./preview/JsonPreview";
import { MarkdownPreview } from "./preview/MarkdownPreview";
import { XlsxPreview } from "./preview/XlsxPreview";
import { ZipPreview } from "./preview/ZipPreview";

const TEXT_LIMIT = 2 * 1024 * 1024;
const BINARY_LIMIT = 25 * 1024 * 1024;

export type LocalPreviewActions = {
  hasUploads: boolean;
  dimensionsLabel?: string;
  onReveal: (relativePath: string) => void;
  onPromote: (relativePath: string) => void;
  onCopyCloudLink: (relativePath: string) => void;
};

type PreviewDialogProps = {
  file: FileEntry | null;
  files?: FileEntry[];
  bucket: string;
  connectionId: string;
  publicBaseUrl?: string;
  /** When provided, reads directly from a local inspiration space instead of R2. */
  localSpaceId?: string;
  localActions?: LocalPreviewActions;
  onOpenInspector?: () => void;
  onClose: () => void;
  onNavigate?: (file: FileEntry) => void;
  onDownload?: (file: FileEntry) => void;
  onSaved?: (file: FileEntry, updated: { size: number; lastModified: string }) => void;
};

const EMPTY_FILES: FileEntry[] = [];

export function PreviewDialog({
  file,
  files = EMPTY_FILES,
  bucket,
  connectionId,
  publicBaseUrl,
  localSpaceId,
  localActions,
  onOpenInspector,
  onClose,
  onNavigate,
  onDownload,
  onSaved,
}: PreviewDialogProps) {
  const { t } = useI18n();
  const isLocal = Boolean(localSpaceId);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const pendingNextFileRef = useRef<FileEntry | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<"rich" | "source" | "edit">("rich");
  const displayFile = useLastValue(file);
  const fileKey = file?.key ?? null;
  const [prevFileKey, setPrevFileKey] = useState<string | null>(fileKey);
  if (fileKey !== prevFileKey) {
    setPrevFileKey(fileKey);
    setMode(file && fileKind(file.name) === "html" ? "source" : "rich");
    setSaveError(null);
    setConfirmDiscard(false);
  }

  useEffect(() => {
    pendingNextFileRef.current = null;
  }, [fileKey]);

  useEffect(() => {
    if (text !== null) {
      setDraft(text);
    }
  }, [text]);

  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    let cancelled = false;
    const kind = fileKind(file.name);
    const needsText = ["markdown", "csv", "json", "code", "text", "html"].includes(kind);
    const needsBuffer = ["xlsx", "docx", "zip"].includes(kind);
    const itemCacheKey = isLocal
      ? `local::${localSpaceId}::${file.key}::${file.lastModified}::${file.size}`
      : previewCacheKey(connectionId, bucket, file);
    const textCacheKey =
      needsText && file.size > 0 && file.size <= TEXT_LIMIT ? itemCacheKey : null;
    const directLocalUrl = localSpaceId ? api.localFileUrl(localSpaceId, file.key) : null;
    const cachedUrl = directLocalUrl ?? getCachedPreviewUrl(itemCacheKey);

    setUrl(cachedUrl);
    setText(null);
    setBuffer(null);
    setError(null);
    setNotice(null);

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

    if (!needsText && !needsBuffer && cachedUrl) {
      setLoading(false);
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    setLoading(true);

    async function fetchObjectResponse(signedUrl: string): Promise<Response> {
      if (isLocal) {
        const res = await fetch(signedUrl, {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(t("读取失败（HTTP {status}）", { status: res.status }));
        }
        return res;
      }
      try {
        const direct = await fetch(signedUrl, { signal: controller.signal });
        if (direct.ok) return direct;
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
        // Fall through to same-origin Rust proxy (avoids R2 CORS blocks on desktop).
      }
      const proxyUrl = `/api/buckets/${encodeURIComponent(bucket)}/object/content?key=${encodeURIComponent(file!.key)}`;
      const proxy = await fetch(proxyUrl, {
        credentials: "include",
        headers: connectionId ? { "x-r2-connection": connectionId } : undefined,
        signal: controller.signal,
      });
      if (!proxy.ok) {
        throw new Error(t("读取失败（HTTP {status}）", { status: proxy.status }));
      }
      return proxy;
    }

    const urlPromise = cachedUrl
      ? Promise.resolve({ url: cachedUrl })
      : api.presignDownload(bucket, file.key, false).then((res) => {
          setCachedPreviewUrl(itemCacheKey, res.url);
          return res;
        });

    urlPromise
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
          const response = await fetchObjectResponse(signedUrl);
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
          const response = await fetchObjectResponse(signedUrl);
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
  }, [file, bucket, connectionId, localSpaceId, isLocal, attempt]);

  const kind = displayFile ? fileKind(displayFile.name) : "other";
  const isTextKind = ["markdown", "csv", "json", "code", "text", "html"].includes(
    kind,
  );
  const supportsRich = ["markdown", "csv", "json", "code"].includes(kind);
  const canEdit = !isLocal && isTextKind && !loading && !error && !notice && text !== null;
  const editMode = mode === "edit" && canEdit;
  const sourceMode = mode === "source" && isTextKind && text !== null;
  const isDirty = canEdit && draft !== text;

  const draftStats = useMemo(() => {
    if (!editMode) return { lines: 0, bytes: 0 };
    const lines = draft.length === 0 ? 1 : draft.split("\n").length;
    const bytes = new TextEncoder().encode(draft).length;
    return { lines, bytes };
  }, [editMode, draft]);

  const currentIndex = findFileIndex(files, file);
  const hasGallery = files.length > 1 && Boolean(onNavigate) && currentIndex >= 0;

  useEffect(() => {
    if (!file || loading || error || files.length <= 1) return;
    const idx = findFileIndex(files, file);
    const neighbors = adjacentFiles(files, idx);
    if (neighbors.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      for (const next of neighbors) {
        if (cancelled) return;
        const urlKey = previewCacheKey(connectionId, bucket, next);
        const existingUrl = getCachedPreviewUrl(urlKey);
        const nextKind = fileKind(next.name);
        const warmNeighbor = (signedUrl: string) => {
          if (cancelled) return;
          if (nextKind === "image") {
            const img = new Image();
            img.src = signedUrl;
            return;
          }
          const isSmallText =
            ["markdown", "csv", "json", "code", "text", "html"].includes(nextKind) &&
            next.size > 0 &&
            next.size <= 256 * 1024;
          if (isSmallText && getCachedPreview(urlKey) === null) {
            fetch(signedUrl)
              .then((res) => (res.ok ? res.text() : null))
              .then((body) => {
                if (!cancelled && body !== null) setCachedPreview(urlKey, body);
              })
              .catch(() => {});
          }
        };

        if (isLocal && localSpaceId) {
          warmNeighbor(api.localFileUrl(localSpaceId, next.key));
        } else if (existingUrl) {
          warmNeighbor(existingUrl);
        } else {
          api
            .presignDownload(bucket, next.key, false)
            .then(({ url: signedUrl }) => {
              if (cancelled) return;
              setCachedPreviewUrl(urlKey, signedUrl);
              warmNeighbor(signedUrl);
            })
            .catch(() => {});
        }
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [file, files, bucket, connectionId, localSpaceId, isLocal, loading, error]);

  function requestClose() {
    if (saving) return;
    if (isDirty) {
      pendingNextFileRef.current = null;
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  function stepGallery(delta: -1 | 1) {
    if (!hasGallery || saving) return;
    const nextIdx = stepGalleryIndex(files.length, currentIndex, delta);
    const nextFile = nextIdx >= 0 ? files[nextIdx] : undefined;
    if (!nextFile) return;
    if (isDirty) {
      pendingNextFileRef.current = nextFile;
      setConfirmDiscard(true);
      return;
    }
    onNavigate?.(nextFile);
  }

  function discardAndClose() {
    setConfirmDiscard(false);
    if (text !== null) setDraft(text);
    if (pendingNextFileRef.current) {
      const next = pendingNextFileRef.current;
      pendingNextFileRef.current = null;
      onNavigate?.(next);
      return;
    }
    onClose();
  }

  useEffect(() => {
    if (!file || editMode || confirmDiscard) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;

      if (event.key === "ArrowLeft" && hasGallery) {
        event.preventDefault();
        stepGallery(-1);
        return;
      }
      if (event.key === "ArrowRight" && hasGallery) {
        event.preventDefault();
        stepGallery(1);
        return;
      }
      if (event.key === " ") {
        if (target?.closest("button, a, video, audio, [role='button']")) return;
        event.preventDefault();
        requestClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [file, editMode, confirmDiscard, hasGallery, currentIndex, files, saving, isDirty]);

  function formatJsonDraft() {
    setSaveError(null);
    try {
      const parsed = JSON.parse(draft);
      setDraft(`${JSON.stringify(parsed, null, 2)}\n`);
    } catch (cause) {
      setSaveError(t("JSON 语法错误：{error}", { error: messageOf(cause) }));
    }
  }

  async function saveDraft() {
    if (!displayFile || !canEdit || saving || !isDirty) return;
    setSaving(true);
    setSaveError(null);
    setConfirmDiscard(false);
    try {
      const contentType = contentTypeForFilename(displayFile.name);
      const blob = new Blob([draft], { type: contentType });
      const { url: uploadUrl } = await api.presignUpload(
        bucket,
        displayFile.key,
        contentType,
        blob.size,
        connectionId || undefined,
      );
      try {
        await putFile(uploadUrl, blob, contentType, () => {});
      } catch (cause) {
        await api
          .releaseSingleUpload(bucket, displayFile.key, connectionId || undefined)
          .catch(() => {});
        throw cause;
      }
      await api
        .completeSingleUpload(bucket, displayFile.key, connectionId || undefined)
        .catch(() => {});
      const lastModified = new Date().toISOString();
      const updatedFile: FileEntry = {
        ...displayFile,
        size: blob.size,
        lastModified,
        etag: undefined,
      };
      setText(draft);
      setCachedPreview(previewCacheKey(connectionId, bucket, updatedFile), draft);
      if (connectionId) {
        logActivity({
          type: "upload",
          connectionId,
          bucket,
          key: displayFile.key,
          size: blob.size,
        });
      }
      onSaved?.(displayFile, { size: blob.size, lastModified });
      notify(t("已保存更改"), "success");
    } catch (cause) {
      const message = messageOf(cause);
      setSaveError(message);
      notify(message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function copyText(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(message, "success");
    } catch {
      notify(t("复制内容失败"), "error");
    }
  }

  function copyContent() {
    if (text === null) return;
    void copyText(editMode ? draft : text, t("已复制内容"));
  }

  function copyPublicUrl() {
    if (!displayFile || !publicBaseUrl) return;
    void copyText(buildPublicUrl(publicBaseUrl, displayFile.key), t("已复制公开链接"));
  }

  function renderRich() {
    if (!displayFile) return null;
    if (editMode) {
      return (
        <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-background animate-in fade-in-0 duration-150">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-3 tabular-nums">
              <span>{t("{count} 行", { count: draftStats.lines })}</span>
              <span>{formatBytes(draftStats.bytes)}</span>
              {isDirty ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  {t("未保存")}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {kind === "json" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 gap-1 px-2 text-[11px]"
                  onClick={formatJsonDraft}
                >
                  <Braces className="size-3" />
                  {t("格式化 JSON")}
                </Button>
              ) : null}
              <span className="hidden text-[10px] sm:inline">⌘S / Ctrl+S</span>
            </div>
          </div>
          <CodeEditor
            value={draft}
            language={extensionOf(displayFile.name)}
            ariaLabel={t("编辑文件内容")}
            onChange={(next) => {
              setDraft(next);
              if (saveError) setSaveError(null);
              if (confirmDiscard) setConfirmDiscard(false);
            }}
            onSave={() => void saveDraft()}
          />
        </div>
      );
    }
    if (sourceMode) {
      return (
        <ScrollArea
          axis="both"
          className="h-full rounded-lg border border-border bg-background"
          viewportClassName="p-4 pr-6"
        >
          <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed">
            {text}
          </pre>
        </ScrollArea>
      );
    }
    if (kind === "image") {
      return <ImagePreview src={url ?? undefined} alt={displayFile.name} />;
    }
    if (kind === "video") {
      return (
        <div className="flex h-[65vh] w-full items-center justify-center rounded-lg bg-black">
          <video
            className="h-full w-full rounded-lg object-contain"
            src={url ?? undefined}
            controls
            playsInline
            preload="metadata"
          />
        </div>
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
          sandbox="allow-same-origin"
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
        <ScrollArea
          axis="both"
          className="h-full rounded-lg border border-border bg-background"
          viewportClassName="p-4 pr-6"
        >
          <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed">
            {text}
          </pre>
        </ScrollArea>
      );
    }
    if (kind === "html" && text !== null) {
      return (
        <ScrollArea
          axis="both"
          className="h-full rounded-lg border border-border bg-background"
          viewportClassName="p-4 pr-6"
        >
          <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed">
            {text}
          </pre>
        </ScrollArea>
      );
    }
    if (kind === "xlsx" && buffer) return <XlsxPreview buffer={buffer} />;
    if (kind === "docx" && buffer) return <DocxPreview buffer={buffer} />;
    if (kind === "zip" && buffer) return <ZipPreview buffer={buffer} />;
    return (
      <div className="flex min-h-72 flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-sm text-muted-foreground">{t("不支持预览这个类型。")}</p>
      </div>
    );
  }

  function renderLoadingSkeleton() {
    if (kind === "markdown" || kind === "docx") {
      return (
        <div className="mx-auto max-w-2xl space-y-4 p-6" aria-hidden="true">
          <div className="h-6 w-2/5 animate-pulse rounded bg-muted-foreground/18" />
          <div className="space-y-2">
            <div className="h-3.5 w-full animate-pulse rounded bg-muted-foreground/12" />
            <div className="h-3.5 w-11/12 animate-pulse rounded bg-muted-foreground/12" />
            <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted-foreground/12" />
          </div>
          <div className="h-4 w-1/4 animate-pulse rounded bg-muted-foreground/16 pt-2" />
          <div className="space-y-2 pl-2">
            {["78%", "64%", "84%"].map((w, i) => (
              <div key={i} className="flex items-center gap-2.5">
                <div className="size-1.5 shrink-0 animate-pulse rounded-full bg-muted-foreground/20" />
                <div className="h-3.5 animate-pulse rounded bg-muted-foreground/12" style={{ width: w }} />
              </div>
            ))}
          </div>
        </div>
      );
    }
    if (kind === "csv" || kind === "xlsx") {
      return (
        <div className="p-4" aria-hidden="true">
          <div className="overflow-hidden rounded-md border border-border/60">
            <div className="grid grid-cols-4 gap-3 border-b border-border/60 bg-muted/40 px-3 py-2.5">
              {[0, 1, 2, 3].map((col) => (
                <div key={col} className="h-3.5 w-2/3 animate-pulse rounded bg-muted-foreground/20" />
              ))}
            </div>
            {[0, 1, 2, 3, 4, 5, 6].map((row) => (
              <div
                key={row}
                className="grid grid-cols-4 gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
              >
                {[0, 1, 2, 3].map((col) => (
                  <div
                    key={col}
                    className="h-3 animate-pulse rounded bg-muted-foreground/12"
                    style={{ width: `${55 + ((row * 13 + col * 19) % 35)}%` }}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      );
    }
    if (kind === "zip") {
      return (
        <div className="space-y-1 p-4" aria-hidden="true">
          {["58%", "42%", "70%", "48%", "64%", "36%"].map((w, i) => (
            <div key={i} className="flex items-center justify-between gap-3 rounded px-2 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <div className="size-4 shrink-0 animate-pulse rounded bg-muted-foreground/18" />
                <div className="h-3.5 animate-pulse rounded bg-muted-foreground/14" style={{ width: w }} />
              </div>
              <div className="h-3 w-12 shrink-0 animate-pulse rounded bg-muted-foreground/12" />
            </div>
          ))}
        </div>
      );
    }
    if (kind === "audio") {
      return (
        <div className="flex h-full items-center justify-center p-6" aria-hidden="true">
          <div className="flex w-4/5 max-w-md items-center gap-3 rounded-full border border-border/60 bg-background/70 px-4 py-3">
            <div className="size-7 shrink-0 animate-pulse rounded-full bg-muted-foreground/20" />
            <div className="h-2 flex-1 animate-pulse rounded-full bg-muted-foreground/15" />
            <div className="h-3 w-10 shrink-0 animate-pulse rounded bg-muted-foreground/15" />
          </div>
        </div>
      );
    }
    if (kind === "pdf") {
      return (
        <div className="flex h-full items-center justify-center p-6" aria-hidden="true">
          <div className="flex h-full max-h-96 aspect-[3/4] flex-col gap-3 rounded-md border border-border/60 bg-background/80 p-5 shadow-xs">
            <div className="h-4 w-3/5 animate-pulse rounded bg-muted-foreground/18" />
            <div className="space-y-2 pt-2">
              {[90, 100, 85, 95, 70, 88, 92, 60].map((w, i) => (
                <div
                  key={i}
                  className="h-2.5 animate-pulse rounded bg-muted-foreground/12"
                  style={{ width: `${w}%` }}
                />
              ))}
            </div>
          </div>
        </div>
      );
    }
    if (kind === "image" || kind === "video") {
      return (
        <div className="flex h-full items-center justify-center p-6" aria-hidden="true">
          <div className="relative flex aspect-[16/10] w-full max-w-lg flex-col justify-end overflow-hidden rounded-lg border border-border/50 bg-muted-foreground/10 animate-pulse">
            {kind === "video" ? (
              <div className="flex items-center gap-3 bg-background/40 px-4 py-2.5">
                <div className="size-4 rounded-full bg-muted-foreground/25" />
                <div className="h-1.5 flex-1 rounded-full bg-muted-foreground/25" />
                <div className="h-2.5 w-10 rounded bg-muted-foreground/20" />
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    return <CodeSkeleton />;
  }

  return (
    <Dialog
      open={file !== null}
      title={displayFile?.name ?? t("预览")}
      onClose={requestClose}
      initialFocus={false}
      className="sm:max-w-5xl"
      footer={
        displayFile ? (
          <div className="flex w-full flex-wrap items-center gap-2.5">
            {isLocal && localActions?.dimensionsLabel ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {localActions.dimensionsLabel}
              </span>
            ) : null}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatBytes(editMode ? draftStats.bytes : displayFile.size)}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground">
              {displayFile.key}
            </span>
            {onOpenInspector ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  onOpenInspector();
                  requestClose();
                }}
              >
                <Info className="size-3.5" />
                {t("详情")}
              </Button>
            ) : null}
            {isLocal && localActions ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={() => localActions.onReveal(displayFile.key)}
                >
                  <FolderOpen className="size-3.5" />
                  Finder
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={() => localActions.onPromote(displayFile.key)}
                >
                  <CloudUpload className="size-3.5" />
                  丢到桶…
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="gap-1.5 text-xs"
                  onClick={() => localActions.onCopyCloudLink(displayFile.key)}
                >
                  <LinkIcon className="size-3.5" />
                  {localActions.hasUploads ? "复制云端链接" : "获取云端链接…"}
                </Button>
              </>
            ) : (
              <>
                {editMode ? (
                  <AsyncButton
                    type="button"
                    size="sm"
                    icon={<Save className="size-3.5" />}
                    busy={saving}
                    disabled={!isDirty}
                    onClick={() => void saveDraft()}
                  >
                    {t("保存")}
                  </AsyncButton>
                ) : null}
                {onDownload ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={editMode ? "outline" : "default"}
                    onClick={() => onDownload(displayFile)}
                  >
                    <Download className="size-3.5" />
                    {t("下载")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : null
      }
    >
      {displayFile ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {isTextKind ? (
              <div className="flex rounded-md border border-border/70 bg-muted/30 p-0.5">
                {supportsRich ? (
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
                ) : null}
                <button
                  type="button"
                  aria-pressed={mode === "source" || (!supportsRich && mode === "rich")}
                  className={
                    "rounded px-2.5 py-1 text-xs transition-colors " +
                    (mode === "source" || (!supportsRich && mode === "rich")
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground")
                  }
                  onClick={() => setMode("source")}
                >
                  {supportsRich ? t("原格式") : t("预览")}
                </button>
                {!isLocal ? (
                  <button
                    type="button"
                    aria-pressed={mode === "edit"}
                    disabled={!canEdit}
                    className={
                      "rounded px-2.5 py-1 text-xs transition-colors disabled:opacity-40 " +
                      (mode === "edit"
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground")
                    }
                    onClick={() => setMode("edit")}
                  >
                    {t("编辑")}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="ml-auto flex shrink-0 items-center gap-1">
              {publicBaseUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={copyPublicUrl}
                >
                  <Globe className="size-3.5" />
                  {t("复制公开链接")}
                </Button>
              ) : null}

              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("复制内容")}
                
                disabled={!isTextKind || text === null}
                aria-hidden={!isTextKind}
                tabIndex={isTextKind ? undefined : -1}
                className={!isTextKind ? "pointer-events-none invisible" : undefined}
                onClick={copyContent}
              >
                <Clipboard />
              </Button>

              {hasGallery ? (
                <div className="ml-1 flex items-center rounded-md border border-border/70 bg-muted/30 p-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    className="size-6 focus-visible:ring-0 focus-visible:outline-none"
                    aria-label={t("上一个文件")}
                    
                    onClick={() => stepGallery(-1)}
                  >
                    <ChevronLeft className="size-3.5" />
                  </Button>
                  <span className="min-w-[6ch] px-1.5 text-center text-[11px] font-medium tabular-nums text-muted-foreground">
                    {currentIndex + 1} / {files.length}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    className="size-6 focus-visible:ring-0 focus-visible:outline-none"
                    aria-label={t("下一个文件")}
                    
                    onClick={() => stepGallery(1)}
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={
              "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none " +
              (confirmDiscard ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")
            }
          >
            <div className="overflow-hidden">
              {confirmDiscard ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
                  <span>{t("有未保存的修改，确定放弃吗？")}</span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setConfirmDiscard(false)}
                    >
                      {t("继续编辑")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive"
                      onClick={discardAndClose}
                    >
                      {t("放弃修改")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div
            className={
              "grid transition-[grid-template-rows,opacity] duration-[var(--duration-sm)] ease-[var(--ease-out-strong)] motion-reduce:transition-none " +
              (saveError ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")
            }
          >
            <div className="overflow-hidden">
              {saveError ? <InlineError>{saveError}</InlineError> : null}
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="group/stage relative h-[65vh] min-w-0 flex-1 overflow-hidden rounded-lg bg-muted/40">
              {hasGallery && !editMode ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-sm"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    aria-label={t("上一个文件")}
                    onClick={() => stepGallery(-1)}
                    className="absolute top-1/2 left-2.5 z-10 -translate-y-1/2 rounded-full bg-background/80 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/stage:opacity-100 focus-visible:ring-0 focus-visible:outline-none"
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-sm"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    aria-label={t("下一个文件")}
                    onClick={() => stepGallery(1)}
                    className="absolute top-1/2 right-5 z-10 -translate-y-1/2 rounded-full bg-background/80 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/stage:opacity-100 focus-visible:ring-0 focus-visible:outline-none"
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </>
              ) : null}
              {loading ? renderLoadingSkeleton() : null}

              {!loading && error ? (
                <ErrorState
                  compact
                  title={t("无法预览该文件")}
                  detail={error}
                  className="h-full"
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setAttempt((value) => value + 1)}
                    >
                      {t("重试")}
                    </Button>
                  }
                />
              ) : null}

              {!loading && !error && notice ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                  <p className="text-sm text-muted-foreground">{notice}</p>
                </div>
              ) : null}

              {!loading && !error && !notice && (url !== null || text !== null || buffer !== null) ? (
                <div className="h-full w-full animate-in fade-in-0 duration-200">{renderRich()}</div>
              ) : null}
            </div>

          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
