import { useEffect, useState } from "react";
import { Copy, Download, FolderInput, Link2, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useLastValue } from "@/hooks/useLastValue";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

export function SelectionBar({
  count,
  hasFooter = false,
  onDownload,
  onShare,
  onMove,
  onCopy,
  onDelete,
  onClear,
}: {
  count: number;
  hasFooter?: boolean;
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
  const displayCount = useLastValue(count > 0 ? count : null) ?? 0;

  useEffect(() => {
    if (count > 0) {
      setMounted(true);
      const frame = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(frame);
    }

    setShown(false);
    const timer = setTimeout(() => setMounted(false), 220);
    return () => clearTimeout(timer);
  }, [count]);

  if (!mounted) return null;

  return (
    <div
      data-selection-bar="true"
      aria-hidden={!shown}
      inert={!shown || count === 0}
      className={cn(
        "pointer-events-none absolute inset-x-3 z-40 flex justify-center @container",
        hasFooter ? "bottom-16" : "bottom-6",
      )}
    >
      <div
        role="status"
        className={cn(
          "glass-pill pointer-events-auto flex max-w-full translate-y-0 select-none items-center gap-0.5 overflow-x-auto rounded-full p-1.5 pl-4 text-foreground shadow-[0_10px_32px_rgba(15,23,42,0.14),inset_0_1px_1px_var(--glass-rim)] transition-[opacity,translate] duration-200 ease-[var(--ease-out)] [scrollbar-width:none] motion-reduce:transition-none dark:shadow-[0_12px_36px_rgba(0,0,0,0.48),inset_0_1px_0_var(--glass-rim)] [&::-webkit-scrollbar]:hidden",
          shown ? "opacity-100" : "pointer-events-none translate-y-3 opacity-0",
        )}
      >
        <span
          data-optical-align="text-center"
          className="min-w-[8ch] shrink-0 whitespace-nowrap pr-2 text-center text-sm font-medium tabular-nums"
        >
          {t("已选 {count}", { count: count || displayCount })}
        </span>
        <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("下载")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 hover:text-foreground/70"
          onClick={onDownload}
        >
          <Download /> <span className="hidden @[580px]:inline">{t("下载")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("分享")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 hover:text-foreground/70"
          onClick={onShare}
        >
          <Link2 /> <span className="hidden @[580px]:inline">{t("分享")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("移动")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 hover:text-foreground/70"
          onClick={onMove}
        >
          <FolderInput /> <span className="hidden @[580px]:inline">{t("移动")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("复制")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 hover:text-foreground/70"
          onClick={onCopy}
        >
          <Copy /> <span className="hidden @[580px]:inline">{t("复制")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("删除")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 text-destructive hover:text-destructive/70"
          onClick={onDelete}
        >
          <Trash2 /> <span className="hidden @[580px]:inline">{t("删除")}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("取消")}
          
          className="selection-action shrink-0 px-2 @[580px]:px-2.5 text-muted-foreground hover:text-foreground"
          onClick={onClear}
        >
          <X /> <span className="hidden @[580px]:inline">{t("取消")}</span>
        </Button>
      </div>
    </div>
  );
}
