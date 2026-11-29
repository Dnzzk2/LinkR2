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
      aria-hidden={!shown}
      className={cn(
        "fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-0.5 rounded-full bg-foreground p-1.5 pl-4 text-background shadow-xl ring-1 ring-black/10 transition-[opacity,transform] duration-250 ease-[var(--ease-out-strong)] motion-reduce:transition-none dark:bg-card/95 dark:text-foreground dark:ring-border/90 dark:backdrop-blur-md",
        shown
          ? "translate-y-0 scale-100 opacity-100"
          : "pointer-events-none translate-y-3 scale-[0.96] opacity-0",
      )}
    >
      <span className="pr-2 text-xs font-medium tabular-nums">
        {t("已选 {count}", { count: count || lastCount })}
      </span>
      <span className="mx-1 h-4 w-px bg-current opacity-15" aria-hidden="true" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-current hover:opacity-75"
        onClick={onDownload}
      >
        <Download /> <span className="hidden sm:inline">{t("下载")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-current hover:opacity-75"
        onClick={onShare}
      >
        <Link2 /> <span className="hidden sm:inline">{t("分享")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-current hover:opacity-75"
        onClick={onMove}
      >
        <FolderInput /> <span className="hidden sm:inline">{t("移动")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-current hover:opacity-75"
        onClick={onCopy}
      >
        <Copy /> <span className="hidden sm:inline">{t("复制")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action text-red-400 hover:text-red-300 dark:text-destructive dark:hover:text-destructive/80"
        onClick={onDelete}
      >
        <Trash2 /> <span className="hidden sm:inline">{t("删除")}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="selection-action opacity-70 hover:opacity-100"
        onClick={onClear}
      >
        <X /> <span className="hidden sm:inline">{t("取消")}</span>
      </Button>
    </div>
  );
}
