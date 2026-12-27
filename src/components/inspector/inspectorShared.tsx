import { MiddleTruncate } from "@/components/MiddleTruncate";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";

export const GLASS_INSET =
  "rounded-[10px] border border-black/[0.06] bg-white/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:border-white/[0.07] dark:bg-white/[0.03] dark:shadow-none";
export const PRIMARY_ACTION_BTN =
  "btn-toolbar-primary inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
export const DOCK_BAR_CLASS =
  "grid grid-cols-4 divide-x divide-black/[0.055] overflow-hidden rounded-[10px] border border-black/[0.06] bg-white/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:divide-white/[0.06] dark:border-white/[0.07] dark:bg-white/[0.035] dark:shadow-none";
export const DOCK_ITEM_CLASS =
  "flex cursor-pointer flex-col items-center justify-center gap-1 py-2 text-[11px] leading-4 font-medium [&:lang(zh)]:text-xs text-foreground/85 transition-colors hover:bg-white/75 hover:text-foreground disabled:pointer-events-none disabled:opacity-45 dark:hover:bg-white/[0.06]";
export const SECONDARY_FULL_BTN =
  "btn-toolbar-secondary inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-foreground/90 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50";

export function InfoRow({
  label,
  value,
  mono = false,
  truncateMiddle = false,
  copyLabel,
}: {
  label: string;
  value: string;
  mono?: boolean;
  truncateMiddle?: boolean;
  copyLabel?: string;
}) {
  const { t } = useI18n();
  const display = value || "—";
  const content = truncateMiddle && value ? (
    <MiddleTruncate
      text={value}
      className={cn(
        "justify-end align-middle text-foreground tabular-nums",
        mono && "font-mono text-xs slashed-zero",
      )}
    />
  ) : (
    <span
      className={cn(
        "min-w-0 break-all text-right text-foreground tabular-nums",
        mono && "font-mono text-xs slashed-zero",
      )}
    >
      {display}
    </span>
  );

  const copyHint = copyLabel ? t("点击复制 {label}", { label: copyLabel }) : "";

  return (
    <div className="flex items-center justify-between gap-3 py-2 text-xs">
      <span className="max-w-[48%] shrink-0 [overflow-wrap:anywhere] text-muted-foreground">{label}</span>
      {copyLabel && value ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={copyHint}
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(value)
                  .then(() => notify(t("已复制 {label}", { label: copyLabel }), "success"))
              }
              className="min-w-0 max-w-[66%] cursor-pointer text-right transition-opacity hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {content}
            </button>
          </TooltipTrigger>
          <TooltipContent>{copyHint}</TooltipContent>
        </Tooltip>
      ) : (
        <div className={cn("min-w-0", truncateMiddle ? "max-w-[66%]" : "flex-1 text-right")}>
          {content}
        </div>
      )}
    </div>
  );
}
