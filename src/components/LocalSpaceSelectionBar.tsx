import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CloudUpload, FolderInput, Link as LinkIcon, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useLastValue } from "@/hooks/useLastValue";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type LocalSpaceSelectionBarProps = {
  portalHost: HTMLElement | null;
  selectedCount: number;
  allSelectedUploaded: boolean;
  busy: boolean;
  onMove: () => void;
  onCopyLink: () => void;
  onUpload: () => void;
  onDelete: () => void;
  onClear: () => void;
};

export function LocalSpaceSelectionBar({
  portalHost,
  selectedCount,
  allSelectedUploaded,
  busy,
  onMove,
  onCopyLink,
  onUpload,
  onDelete,
  onClear,
}: LocalSpaceSelectionBarProps) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  const displayCount = useLastValue(selectedCount > 0 ? selectedCount : null) ?? 0;

  useEffect(() => {
    if (selectedCount > 0 && portalHost) {
      setMounted(true);
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }

    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(timer);
  }, [selectedCount, portalHost]);

  if (!mounted || !portalHost) return null;

  return createPortal(
    <div
      data-selection-bar="true"
      aria-hidden={!shown}
      inert={!shown || selectedCount === 0}
      className="pointer-events-none absolute inset-x-3 bottom-5 z-40 flex justify-center"
    >
      <div
        role="status"
        className={cn(
          "glass-pill pointer-events-auto flex max-w-full translate-y-0 select-none items-center gap-0.5 overflow-x-auto rounded-full p-1.5 pl-4 text-foreground shadow-[0_10px_32px_rgba(15,23,42,0.14),inset_0_1px_1px_var(--glass-rim)] transition-[opacity,translate] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none dark:shadow-[0_12px_36px_rgba(0,0,0,0.48),inset_0_1px_0_var(--glass-rim)]",
          shown ? "opacity-100" : "pointer-events-none translate-y-3 opacity-0",
        )}
      >
        <span
          data-optical-align="text-center"
          className="shrink-0 whitespace-nowrap pr-2 text-xs font-medium tabular-nums text-foreground"
        >
          {t("已选 {count} 项", { count: selectedCount || displayCount })}
        </span>
        <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
          disabled={busy}
          onClick={onMove}
        >
          <FolderInput className="size-3.5 shrink-0" />
          {t("移动")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
          disabled={busy}
          onClick={onCopyLink}
        >
          <LinkIcon className="size-3.5 shrink-0" />
          {t(allSelectedUploaded ? "复制链接" : "获取链接")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs"
          disabled={busy}
          onClick={onUpload}
        >
          <CloudUpload className="size-3.5 shrink-0" />
          {t("上传到桶")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 gap-1.5 whitespace-nowrap text-xs text-destructive hover:text-destructive"
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 className="size-3.5 shrink-0" />
          {t("移到废纸篓")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-7 text-muted-foreground"
          onClick={onClear}
          aria-label={t("取消选择")}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>,
    portalHost,
  );
}
