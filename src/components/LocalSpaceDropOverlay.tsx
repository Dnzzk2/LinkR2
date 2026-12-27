import { createPortal } from "react-dom";
import { Upload } from "lucide-react";
import { useI18n } from "@/lib/i18n";

type LocalSpaceDropOverlayProps = {
  active: boolean;
  portalHost?: HTMLElement;
  folderName: string;
};

export function LocalSpaceDropOverlay({
  active,
  portalHost,
  folderName,
}: LocalSpaceDropOverlayProps) {
  const { t } = useI18n();
  if (!active || !portalHost) return null;

  return createPortal(
    <div
      data-drag-overlay="true"
      aria-live="polite"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/72 p-6 backdrop-blur-md animate-in fade-in-0 duration-150 motion-reduce:animate-none"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[var(--brand)]/60 bg-card/95 px-10 py-8 text-center shadow-xl animate-in zoom-in-[0.97] duration-200 ease-[var(--ease-out-strong)] motion-reduce:animate-none">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand)]">
          <Upload className="size-5" />
        </span>
        <div>
          <p className="break-all text-sm font-medium text-foreground">
            {t("松手即可保存到「{name}」", { name: folderName })}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("文件只保存在本地，上传由你决定。")}
          </p>
        </div>
      </div>
    </div>,
    portalHost,
  );
}
