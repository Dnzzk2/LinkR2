import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Braces, ChevronLeft, ChevronRight, Clipboard, CloudUpload, Download,
  FolderOpen, Globe, Info, Link, Save, X,
} from "lucide-react";

import { AsyncButton } from "@/components/AsyncButton";
import { Dialog } from "@/components/Dialog";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { useStagePreview } from "@/components/StagePreviewContext";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/error-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { extensionOf, fileKind, formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { FileEntry } from "@/types";
import type { LocalPreviewActions } from "./types";

export type TextMode = "rich" | "source" | "edit" | "raw";

type Props = {
  file: FileEntry;
  currentIndex: number;
  total: number;
  mode: TextMode;
  onMode: (mode: TextMode) => void;
  local?: LocalPreviewActions;
  readOnly: boolean;
  ready: boolean;
  richEdit: boolean;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  confirmDiscard: boolean;
  bytes: number;
  lines: number;
  onClose: () => void;
  onContinue: () => void;
  onDiscard: () => void;
  onSave: () => void;
  onFormat: () => void;
  onCopy: () => void;
  onCopyUrl?: () => void;
  onInspect?: () => void;
  onDownload?: () => void;
  onStep: (delta: -1 | 1) => void;
  children: ReactNode;
};

export function ViewerTool({ label, children, onClick, disabled, pressed, compact }: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  compact?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onMouseDown={compact ? event => event.preventDefault() : undefined}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5",
            compact ? "size-7 rounded-md hover:bg-muted" : "glass-pill size-8 rounded-lg",
            pressed && "bg-[var(--brand-soft)] text-[var(--brand)]",
          )}
          onClick={onClick}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function TextViewer(props: Props) {
  const { t } = useI18n();
  const { stageHostEl, setImageViewerActive } = useStagePreview();
  const root = useRef<HTMLDivElement>(null);
  const { file, mode, readOnly, local, dirty, saving, ready, richEdit } = props;
  const kind = fileKind(file.name);
  const editing = mode === "edit" || mode === "raw";
  const modes: [TextMode, string][] = [["rich", t("预览")]];
  if (kind !== "text") modes.push(["source", t("原格式")]);
  if (!readOnly) modes.push(["edit", t("编辑")]);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    setImageViewerActive(true);
    root.current?.focus({ preventScroll: true });
    return () => {
      setImageViewerActive(false);
      requestAnimationFrame(() => {
        if (previous instanceof HTMLElement && document.activeElement === document.body) {
          previous.focus({ preventScroll: true });
        }
      });
    };
  }, [setImageViewerActive]);

  // Safari may leave focus on the document after a toolbar click.
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || props.confirmDiscard ||
        document.querySelector('[data-slot="dialog-content"], [role="menu"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      props.onSave();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      data-stage-preview="true"
      tabIndex={-1}
      className={cn(
        "text-viewer isolate z-50 flex min-h-0 flex-col overflow-hidden text-foreground outline-none md:rounded-2xl",
        stageHostEl ? "absolute inset-0" : "glass-stage fixed inset-0 md:inset-2.5",
      )}
    >
      <div aria-hidden="true" className="image-viewer-sheet image-viewer-sheet-in absolute inset-0 -z-10" />
      <header data-window-drag className="image-viewer-chrome-in h-12 shrink-0 border-b border-border/60 bg-transparent select-none">
        <div className="image-viewer-topbar flex h-full items-center gap-2 px-3 sm:px-5 md:px-7">
          <div className="glass-pill inline-flex h-8 min-w-0 items-center gap-2 rounded-lg px-2.5">
            <FileTypeIcon name={file.name} size={14} />
            <MiddleTruncate text={file.name} className="text-xs font-medium" />
            {props.total > 1 && (
              <span className="hidden shrink-0 border-l border-border pl-2 font-mono text-[11px] text-muted-foreground sm:inline">
                {props.currentIndex + 1} / {props.total}
              </span>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {dirty && <span className="mr-1 hidden text-xs text-muted-foreground sm:inline">{t("未保存")}</span>}
            {props.onCopyUrl && <ViewerTool label={t("复制公开链接")} onClick={props.onCopyUrl}><Globe /></ViewerTool>}
            <ViewerTool label={t("复制内容")} disabled={!ready} onClick={props.onCopy}><Clipboard /></ViewerTool>
            {props.onDownload && <ViewerTool label={t("下载")} onClick={props.onDownload}><Download /></ViewerTool>}
            {props.onInspect && <ViewerTool label={t("详情")} disabled={saving} onClick={props.onInspect}><Info /></ViewerTool>}
            {!readOnly && (editing || dirty) && (
              <AsyncButton className="h-8 rounded-lg px-2.5 text-xs" icon={<Save className="size-3.5" />}
                busy={saving} disabled={!dirty} onClick={props.onSave}>{t("保存")}</AsyncButton>
            )}
            <ViewerTool label={t("关闭")} disabled={saving} onClick={props.onClose}><X /></ViewerTool>
          </div>
        </div>
      </header>

      {props.saveError && <InlineError className="mx-5 mt-3 break-words">{props.saveError}</InlineError>}
      <div key={file.key} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-card/65 dark:bg-black/10">
        {props.children}
      </div>

      <footer className="image-viewer-chrome-in flex h-12 shrink-0 items-center justify-between gap-1 border-t border-border/60 bg-transparent px-2 select-none sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-3 sm:px-5 md:px-7">
        <div className="hidden min-w-0 items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums sm:flex">
          <span className="truncate">{extensionOf(file.name).toUpperCase()}</span>
          <span className="shrink-0">{formatBytes(ready ? props.bytes : file.size)}</span>
          {ready && <span className="hidden truncate md:inline">{t("{count} 行", { count: props.lines })}</span>}
        </div>
        <div className="glass-pill inline-flex h-8 items-center rounded-lg p-0.5">
          {modes.map(([id, label]) => (
            <button
              key={id} type="button" disabled={saving || (id === "edit" && !ready)}
              aria-pressed={id === mode || (id === "edit" && mode === "raw")}
              className="h-7 cursor-pointer rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-40 aria-pressed:bg-black/[0.055] aria-pressed:text-[var(--brand)] sm:px-3 dark:aria-pressed:bg-white/10"
              onClick={() => { if (id !== mode && !(editing && id === "edit")) props.onMode(id); }}
            >{label}</button>
          ))}
        </div>
        <div className="flex min-w-0 items-center justify-end gap-1">
          {editing && richEdit && (
            <button type="button" className="glass-pill h-8 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
              disabled={saving} onClick={() => props.onMode(mode === "edit" ? "raw" : "edit")}>
              {mode === "edit" ? t("编辑源码") : t("富文本")}
            </button>
          )}
          {editing && kind === "json" && (
            <ViewerTool label={t("格式化 JSON")} disabled={saving} onClick={props.onFormat}><Braces /></ViewerTool>
          )}
          {local && (
            <>
              <ViewerTool label="Finder" onClick={() => local.onReveal(file.key)}><FolderOpen /></ViewerTool>
              <ViewerTool label={t("丢到桶…")} onClick={() => local.onPromote(file.key)}><CloudUpload /></ViewerTool>
              <ViewerTool label={t(local.hasUploads ? "复制云端链接" : "上传并获取云端链接…")} onClick={() => local.onCopyCloudLink(file.key)}><Link /></ViewerTool>
            </>
          )}
          {props.total > 1 && (
            <div className={cn("glass-pill h-8 items-center rounded-lg p-0.5", local || editing ? "hidden sm:flex" : "flex")}>
              <ViewerTool compact label={t("上一个文件")} disabled={saving} onClick={() => props.onStep(-1)}><ChevronLeft /></ViewerTool>
              <ViewerTool compact label={t("下一个文件")} disabled={saving} onClick={() => props.onStep(1)}><ChevronRight /></ViewerTool>
            </div>
          )}
        </div>
      </footer>
      <Dialog open={props.confirmDiscard} title={t("有未保存的修改，确定放弃吗？")} onClose={props.onContinue}
        footer={<>
          <Button size="sm" variant="outline" onClick={props.onContinue}>{t("继续编辑")}</Button>
          <Button size="sm" variant="destructive" onClick={props.onDiscard}>{t("放弃修改")}</Button>
        </>}>
        <p className="truncate text-sm text-muted-foreground">{file.name}</p>
      </Dialog>
    </div>,
    stageHostEl ?? document.body,
  );
}
