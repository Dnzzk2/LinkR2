import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Download,
  FolderOpen,
  Globe,
  Info,
  Link as LinkIcon,
} from "lucide-react";
import { notify } from "@/lib/notify";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { useLastValue } from "@/hooks/useLastValue";
import { logActivity } from "@/lib/activity";
import { api, putFile } from "@/lib/api";
import { findFileIndex, stepGalleryIndex } from "@/lib/gallery";
import { cachedMediaUrl, mediaUrl, previewBytes, PreviewTooLarge } from "@/lib/media";
import { useI18n } from "@/lib/i18n";
import { buildPublicUrl, contentTypeForFilename } from "@/lib/paths";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Dialog } from "./Dialog";
import { extensionOf, fileKind, formatBytes, messageOf } from "@/lib/format";
import {
  getCachedPreview,
  previewCacheKey,
  setCachedPreview,
} from "@/lib/previewCache";
import type { FileEntry } from "@/types";
import { CodeBlock, CodeSkeleton } from "./preview/CodeBlock";
import { CodeEditor } from "./preview/CodeEditor";
import { CsvPreview } from "./preview/CsvPreview";
import { DocxPreview } from "./preview/DocxPreview";
import { ImageViewer } from "./preview/ImageViewer";
import { JsonPreview } from "./preview/JsonPreview";
import { TextViewer, type TextMode } from "./preview/TextViewer";
import { RichEditor, canEditRich, HtmlPreview } from "./preview/RichEditor";
import { MarkdownPreview } from "./preview/MarkdownPreview";
import type { LocalPreviewActions } from "./preview/types";
import { XlsxPreview } from "./preview/XlsxPreview";
import { ZipPreview } from "./preview/ZipPreview";

const TEXT_LIMIT = 2 * 1024 * 1024;
const BINARY_LIMIT = 25 * 1024 * 1024;

export type { LocalPreviewActions } from "./preview/types";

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
  const [fetchedUrl, setFetchedUrl] = useState<{ key: string; url: string } | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const pendingAction = useRef<(() => void) | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<TextMode>("rich");
  const displayFile = useLastValue(file);
  const fileKey = file?.key ?? null;
  const [prevFileKey, setPrevFileKey] = useState<string | null>(fileKey);
  if (fileKey !== prevFileKey) {
    setPrevFileKey(fileKey);
    setMode("rich");
    setDraft("");
    setText(null);
    setError(null);
    setNotice(null);
    setSaveError(null);
    setConfirmDiscard(false);
  }

  const activeItemCacheKey = file
    ? isLocal
      ? `local::${localSpaceId}::${file.key}::${file.lastModified}::${file.size}`
      : previewCacheKey(connectionId, bucket, file)
    : null;
  const resource = file
    ? localSpaceId
      ? api.localFileUrl(localSpaceId, file.key)
      : `/preview-media/buckets/${encodeURIComponent(bucket)}/object/content?${new URLSearchParams({
          key: file.key,
          connection: connectionId,
        })}`
    : null;
  const url = resource
    ? cachedMediaUrl(resource) ??
      (fetchedUrl?.key === activeItemCacheKey ? fetchedUrl.url : null)
    : null;

  useEffect(() => {
    if (!file || !resource || !activeItemCacheKey) return;
    const controller = new AbortController();
    const kind = fileKind(file.name);
    const needsText = ["markdown", "csv", "json", "code", "text", "html"].includes(kind);
    const needsBuffer = ["xlsx", "docx", "zip"].includes(kind);
    const limit = needsText ? TEXT_LIMIT : BINARY_LIMIT;
    setText(null);
    setBuffer(null);
    setError(null);
    setNotice(null);
    setLoading(false);

    if (needsText || needsBuffer) {
      if (file.size > limit) {
        setNotice(t("文件超过 {size}，暂不解析内容。", { size: formatBytes(limit) }));
        return;
      }
      if (file.size === 0) {
        if (needsText) { setText(""); setDraft(""); }
        else setBuffer(new ArrayBuffer(0));
        return;
      }
      const cached = needsText ? getCachedPreview(activeItemCacheKey) : null;
      if (cached !== null) {
        setText(cached);
        setDraft(cached);
        return;
      }
    }

    setLoading(true);
    const { signal } = controller;
    void mediaUrl(resource)
      .then(async (signedUrl) => {
        if (signal.aborted) return;
        setFetchedUrl({ key: activeItemCacheKey, url: signedUrl });
        if (!needsText && !needsBuffer) return;
        const bytes = await previewBytes(signedUrl, limit, signal);
        if (signal.aborted) return;
        if (needsText) {
          const value = new TextDecoder().decode(bytes);
          setText(value);
          setDraft(value);
          setCachedPreview(activeItemCacheKey, value);
        } else {
          setBuffer(bytes);
        }
      })
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        if (cause instanceof PreviewTooLarge) {
          setNotice(t("文件超过 {size}，暂不解析内容。", { size: formatBytes(limit) }));
        } else {
          setError(messageOf(cause));
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [resource, activeItemCacheKey, attempt]);

  const kind = displayFile ? fileKind(displayFile.name) : "other";
  const isTextKind = ["markdown", "csv", "json", "code", "text", "html"].includes(
    kind,
  );
  // Source edits can introduce non-visual syntax. Recheck before returning to the visual editor.
  const richCandidate = useDeferredValue(mode === "raw" ? draft : null);
  const canReturnToRich = useMemo(() => canEditRich(kind, richCandidate), [kind, richCandidate]);
  const richEdit = mode === "edit" || (richCandidate === draft && canReturnToRich);
  const canEdit = !isLocal && isTextKind && !loading && !error && !notice && text !== null;
  const editMode = (mode === "edit" || mode === "raw") && canEdit;
  const sourceMode = mode === "source" && isTextKind && text !== null;
  const isDirty = canEdit && draft !== text;

  const draftStats = useMemo(() => {
    if (!isTextKind) return { lines: 0, bytes: 0 };
    const lines = draft.length === 0 ? 1 : draft.split("\n").length;
    const bytes = new TextEncoder().encode(draft).length;
    return { lines, bytes };
  }, [isTextKind, draft]);

  const currentIndex = findFileIndex(files, file);
  const hasGallery = files.length > 1 && Boolean(onNavigate) && currentIndex >= 0;

  // Original files are no-store. Do not download adjacent originals that may
  // never be viewed, especially on metered connections.

  function requestLeave(action: () => void) {
    if (saving) return;
    if (isDirty) {
      pendingAction.current = action;
      setConfirmDiscard(true);
    } else {
      action();
    }
  }

  function requestClose() {
    requestLeave(onClose);
  }

  function stepGallery(delta: -1 | 1) {
    if (!hasGallery || saving) return;
    const next = files[stepGalleryIndex(files.length, currentIndex, delta)];
    if (next) requestLeave(() => onNavigate?.(next));
  }

  function discardAndClose() {
    setConfirmDiscard(false);
    const action = pendingAction.current;
    pendingAction.current = null;
    action?.();
  }

  const isImageKind = kind === "image";

  useEffect(() => {
    if (!file || isImageKind || editMode || confirmDiscard) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTextKind && document.querySelector('[data-slot="dialog-content"], [role="menu"]')) return;
      const target = event.target instanceof Element ? event.target : null;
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
        if (target?.closest("button, a, summary, video, audio, [role='button']")) return;
        event.preventDefault();
        requestClose();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [file, isImageKind, editMode, confirmDiscard, hasGallery, currentIndex, files, saving, isDirty]);

  // ImageViewer handles Escape and Space itself so reverse Hero FLIP + B2 run before unmount.
  useEffect(() => {
    if (!file || !isImageKind || editMode || confirmDiscard) return;
    function onKeyDown(event: KeyboardEvent) {
      if (document.querySelector('[data-slot="dialog-content"], [data-slot="context-menu-content"]')) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;

      if (event.key === "ArrowLeft" && hasGallery) {
        event.preventDefault();
        stepGallery(-1);
        return;
      }
      if (event.key === "ArrowRight" && hasGallery) {
        event.preventDefault();
        stepGallery(1);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [file, isImageKind, editMode, confirmDiscard, hasGallery, currentIndex, files, saving, isDirty]);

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
    void copyText(draft, t("已复制内容"));
  }

  function copyPublicUrl() {
    if (!displayFile || !publicBaseUrl) return;
    void copyText(buildPublicUrl(publicBaseUrl, displayFile.key), t("已复制公开链接"));
  }

  function renderRich() {
    if (!displayFile) return null;
    if (editMode) {
      const onChange = (next: string) => {
        setDraft(next);
        setSaveError(null);
      };
      if (mode === "edit" && (kind === "markdown" || kind === "html")) {
        return <RichEditor kind={kind} value={draft} onChange={onChange} disabled={saving} />;
      }
      return (
        <CodeEditor
          value={draft}
          language={extensionOf(displayFile.name)}
          ariaLabel={t("编辑文件内容")}
          onChange={onChange}
          disabled={saving}
          onSave={() => void saveDraft()}
        />
      );
    }
    if (sourceMode || kind === "text") {
      return (
        <ScrollArea className="h-full" viewportClassName="px-5 py-6 md:px-8">
          <pre className="m-0 font-mono text-[13px] leading-[1.75] whitespace-pre-wrap [overflow-wrap:anywhere]">{draft}</pre>
        </ScrollArea>
      );
    }
    if (kind === "video") {
      return (
        <div className="flex h-[65vh] w-full items-center justify-center rounded-lg bg-muted">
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
          className="h-[65vh] w-full rounded-lg border-0 bg-card"
          src={url ?? undefined}
          aria-label={displayFile.name}
          sandbox="allow-same-origin"
        />
      );
    }
    if (kind === "markdown") return <MarkdownPreview text={draft} />;
    if (kind === "html") return <HtmlPreview text={draft} />;
    if (kind === "csv") {
      return <CsvPreview text={draft} delimiter={extensionOf(displayFile.name) === "tsv" ? "\t" : ","} />;
    }
    if (kind === "json") return <JsonPreview text={draft} />;
    if (kind === "code") return <CodeBlock code={draft} language={extensionOf(displayFile.name)} />;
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

  if (displayFile && kind === "image") {
    if (!file) return null;
    return (
      <ImageViewer
        file={displayFile}
        src={url ?? undefined}
        error={error}
        onRetry={() => setAttempt((value) => value + 1)}
        isLocal={isLocal}
        localActions={localActions}
        publicBaseUrl={publicBaseUrl}
        hasGallery={hasGallery}
        currentIndex={currentIndex}
        total={files.length}
        onPrevious={() => stepGallery(-1)}
        onNext={() => stepGallery(1)}
        onClose={requestClose}
        onDownload={onDownload ? () => onDownload(displayFile) : undefined}
        onOpenInspector={
          onOpenInspector
            ? () => {
                onOpenInspector();
                requestClose();
              }
            : undefined
        }
        onCopyPublicUrl={publicBaseUrl ? copyPublicUrl : undefined}
      />
    );
  }

  function renderContent() {
    if (loading) return renderLoadingSkeleton();
    if (error) {
      return (
        <ErrorState compact title={t("无法预览该文件")} detail={error} className="h-full"
          actions={<Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t("重试")}</Button>}
        />
      );
    }
    if (notice) {
      return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">{notice}</div>;
    }
    if (isTextKind ? text === null : url === null && buffer === null) return null;
    return renderRich();
  }

  if (isTextKind && displayFile) {
    if (!file) return null;
    return (
      <TextViewer
        file={displayFile} currentIndex={currentIndex} total={hasGallery ? files.length : 1}
        mode={mode} local={localActions} readOnly={isLocal}
        onMode={next => {
          setMode(next === "edit" && !canEditRich(kind, draft) ? "raw" : next);
        }}
        ready={text !== null} richEdit={richEdit} dirty={isDirty} saving={saving}
        saveError={saveError} confirmDiscard={confirmDiscard} {...draftStats}
        onClose={requestClose} onContinue={() => { pendingAction.current = null; setConfirmDiscard(false); }}
        onDiscard={discardAndClose} onSave={saveDraft} onFormat={formatJsonDraft}
        onCopy={copyContent} onCopyUrl={publicBaseUrl ? copyPublicUrl : undefined}
        onInspect={onOpenInspector ? () => requestLeave(onOpenInspector) : undefined}
        onDownload={onDownload ? () => onDownload(displayFile) : undefined}
        onStep={stepGallery}
      >
        {renderContent()}
      </TextViewer>
    );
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
              {formatBytes(displayFile.size)}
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
                {onDownload ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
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

              {hasGallery ? (
                <div className="ml-1 flex items-center rounded-md border border-border/70 bg-muted/30 p-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onMouseDown={(event) => event.preventDefault()}
                    className="size-6 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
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
                    onMouseDown={(event) => event.preventDefault()}
                    className="size-6 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={t("下一个文件")}
                    
                    onClick={() => stepGallery(1)}
                  >
                    <ChevronRight className="size-3.5" />
                  </Button>
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="group/stage relative h-[65vh] min-w-0 flex-1 overflow-hidden rounded-lg bg-muted/40">
              {hasGallery ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-sm"
                    onMouseDown={(event) => event.preventDefault()}
                    aria-label={t("上一个文件")}
                    onClick={() => stepGallery(-1)}
                    className="absolute top-1/2 left-2.5 z-10 -translate-y-1/2 rounded-full bg-background/80 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/stage:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-sm"
                    onMouseDown={(event) => event.preventDefault()}
                    aria-label={t("下一个文件")}
                    onClick={() => stepGallery(1)}
                    className="absolute top-1/2 right-5 z-10 -translate-y-1/2 rounded-full bg-background/80 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/stage:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </>
              ) : null}
              <div className="h-full w-full animate-in fade-in-0 duration-200">{renderContent()}</div>
            </div>

          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
