import { useEffect, useRef, useState } from "react";
import {
  CloudUpload,
  CopyPlus,
  Download,
  FolderInput,
  FolderOpen,
  Info,
  Link as LinkIcon,
  Share2,
  Trash2,
  X,
} from "lucide-react";

import { LocalStatusBadge } from "@/components/LocalStatusBadge";
import { HEADER_BAR, HEADER_ICON_PILL, HEADER_TITLE_PILL } from "@/components/ui/header";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { LOCAL_MATERIAL_STATUSES, localMaterialStatus, type LocalMaterialStatus } from "@/lib/localStatus";
import { COMMAND_KEYS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { CloudSingleInspector } from "./inspector/CloudSingleInspector";
import {
  InfoRow,
  PRIMARY_ACTION_BTN,
  SECONDARY_FULL_BTN,
} from "./inspector/inspectorShared";
import type { InspectorTarget } from "./inspector/inspectorTypes";
import { LocalSingleInspector } from "./inspector/LocalSingleInspector";

const INSPECTOR_OPEN_KEY = "linkr2:inspector-open";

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

export type {
  CloudInspectorTarget,
  InspectorTarget,
  LocalInspectorTarget,
} from "./inspector/inspectorTypes";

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
  const { t } = useI18n();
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
  const selectedLocalStatusCounts =
    activeTarget.kind === "local"
      ? activeTarget.files.reduce<Record<LocalMaterialStatus, number>>(
          (counts, file) => {
            const status =
              activeTarget.statusByPath.get(file.relativePath) ?? localMaterialStatus(file);
            counts[status] += 1;
            return counts;
          },
          {
            local_only: 0,
            uploaded: 0,
            locally_modified: 0,
            cloud_changed: 0,
            unverified: 0,
            cloud_missing: 0,
            association_error: 0,
          },
        )
      : null;

  return (
    <aside
      aria-label={t("文件详情检查器")}
      aria-hidden={!shown}
      inert={!shown || !isActive}
      className={cn(
        "inspector-drawer h-full shrink-0 overflow-hidden transition-[width] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        shown ? "w-[var(--inspector-width)]" : "pointer-events-none w-0",
      )}
    >
      <div
        className={cn(
          "flex h-full w-[var(--inspector-width)] flex-col border-l border-border/60 bg-transparent transition-[transform,opacity] duration-[210ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          shown ? "translate-x-0 opacity-100" : "translate-x-3 opacity-0",
        )}
      >
      <header
        data-window-drag
        className={cn(HEADER_BAR, "flex items-center justify-between gap-2 px-4")}
      >
        <h2 className={HEADER_TITLE_PILL}>
          <Info className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{count > 1 ? t("已选 {count} 项", { count }) : t("详情")}</span>
        </h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("收起详情栏")}
              className={HEADER_ICON_PILL}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="z-[60]">
            {t("收起详情栏")}{" "}
            <kbd className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">
              {COMMAND_KEYS[0] === "⌘" ? "⌘I" : "Ctrl+I"}
            </kbd>
          </TooltipContent>
        </Tooltip>
      </header>

      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {count === 0 ? (
            <div className="space-y-4">
              <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                <span className="flex size-9 items-center justify-center rounded-xl border border-black/[0.06] bg-white/55 text-muted-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:border-white/[0.07] dark:bg-white/[0.04] dark:shadow-none">
                  <Info className="size-4" />
                </span>
                <p className="text-xs font-medium text-foreground">{t("未选中文件")}</p>
                <p className="max-w-[200px] text-xs leading-relaxed text-muted-foreground">
                  {t("选择文件查看详情，双击或按空格键预览。")}
                </p>
              </div>
            </div>
          ) : count > 1 ? (
            <div className="space-y-4">
              <div className="border-b border-border/60 pb-3">
                <InfoRow label={t("总大小")} mono value={formatBytes(totalBytes)} />
                {selectedLocalStatusCounts ? (
                  <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                    {LOCAL_MATERIAL_STATUSES
                      .filter((status) => selectedLocalStatusCounts[status] > 0)
                      .map((status) => (
                        <span key={status} className="inline-flex items-center gap-1 text-xs">
                          <LocalStatusBadge status={status} />
                          <span className="font-medium tabular-nums">
                            {selectedLocalStatusCounts[status]}
                          </span>
                        </span>
                      ))}
                  </div>
                ) : null}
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
                      {t(activeTarget.files.every((f) => f.uploads.length > 0)
                        ? "批量复制链接"
                        : "上传并批量复制链接")}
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
                    <span>{t("上传到桶")}</span>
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
                    <span>{t("移动")}</span>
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
                      <span>{t("下载到文件夹…")}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => activeTarget.onShare(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <Share2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{t("批量分享")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => activeTarget.onMove(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <FolderInput className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{t("移动")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => activeTarget.onCopy(activeTarget.files)}
                    className={SECONDARY_FULL_BTN}
                  >
                    <CopyPlus className="size-3.5 shrink-0 text-muted-foreground" />
                    <span>{t("复制")}</span>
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
        <div className="flex h-12 shrink-0 items-center justify-center border-t border-border/60 bg-transparent px-4 select-none">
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
              <span>{t(activeTarget.kind === "local" ? "移到废纸篓" : "删除云端对象")}</span>
            </button>
          ) : activeTarget.kind === "local" && activeTarget.onRevealFolder ? (
            <button
              type="button"
              onClick={activeTarget.onRevealFolder}
              className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] text-xs text-muted-foreground transition-colors hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]"
            >
              <FolderOpen className="size-3.5 shrink-0" />
              <span>{t("在 Finder 中打开当前文件夹")}</span>
            </button>
          ) : (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <kbd className="rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10">⌘I</kbd>
              {t("切换详情栏")}
            </span>
          )}
        </div>
      ) : null}
      </div>
    </aside>
  );
}
