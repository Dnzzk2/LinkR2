import { useEffect, useState } from "react";
import { Copy, Download, FolderInput, Link2, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

export function SelectionBar({
  count,
  onDownload,
  onShare,
  onMove,
  onCopy,
  onDelete,
  onClear,
}: {
  count: number;
  onDownload: () => void;
  onShare: () => void;
  onMove: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  const [lastCount, setLastCount] = useState(0);

  useEffect(() => {
    if (count > 0) {
      setLastCount(count);
      setMounted(true);
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }

    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(timer);
  }, [count]);

  if (!mounted) return null;

  return (
    <div
      role="status"
      data-selection-bar="true"
      aria-hidden={!shown}
      className={cn(
        "fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 translate-y-0 select-none items-center gap-0.5 rounded-full border border-border bg-background/95 p-1 pl-4 text-foreground shadow-lg backdrop-blur-sm transition-[opacity,translate] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none",
        shown ? "opacity-100" : "pointer-events-none translate-y-3 opacity-0",
      )}
    >
      <span className="pr-2 text-sm font-medium tabular-nums">
        {t("已选 {count}", { count: count || lastCount })}
      </span>
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action hover:text-foreground/70"
        onClick={onDownload}
      >
        <Download /> <span className="hidden sm:inline">{t("下载")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action hover:text-foreground/70"
        onClick={onShare}
      >
        <Link2 /> <span className="hidden sm:inline">{t("分享")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action hover:text-foreground/70"
        onClick={onMove}
      >
        <FolderInput /> <span className="hidden sm:inline">{t("移动")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action hover:text-foreground/70"
        onClick={onCopy}
      >
        <Copy /> <span className="hidden sm:inline">{t("复制")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-destructive hover:text-destructive/70"
        onClick={onDelete}
      >
        <Trash2 /> <span className="hidden sm:inline">{t("删除")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-muted-foreground hover:text-foreground"
        onClick={onClear}
      >
        <X /> <span className="hidden sm:inline">{t("取消")}</span>
      </Button>
    </div>
  );
}
