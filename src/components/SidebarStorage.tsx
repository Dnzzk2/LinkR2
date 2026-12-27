import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { formatGBMonths, formatStorage, type summarizeStorage } from "@/lib/usage";
import { cn } from "@/lib/utils";

export function SidebarStorage({ summary, warningPercent, onOpen }: {
  summary: ReturnType<typeof summarizeStorage>;
  warningPercent: number;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const { hasUsage, usedBytes, quotaGB, pct, estimate, periodUnconfirmed, partial } = summary;
  const detail = periodUnconfirmed
    ? t("账期待确认")
    : estimate != null
      ? t("累计约 {amount}", { amount: formatGBMonths(estimate) })
      : null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          className="mb-2 w-full shrink-0 rounded-[10px] px-2.5 py-2 text-left text-xs font-normal text-muted-foreground transition-colors duration-150 hover:bg-black/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 dark:hover:bg-white/[0.05]"
        >
          <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <span>{t("存储")}</span>
            {hasUsage ? (
              <span className="ml-auto whitespace-nowrap tabular-nums">
                <span className="font-medium text-foreground">{formatStorage(usedBytes)}</span>
                {` / ${quotaGB} GB`}
              </span>
            ) : <span>{t("暂无用量数据")}</span>}
          </span>
          {hasUsage ? (
            <span aria-hidden className="mt-2 block h-[3px] overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]">
              <span
                className={cn(
                  "block h-full origin-left rounded-full transition-transform duration-200 motion-reduce:transition-none",
                  pct >= warningPercent ? "bg-amber-500" : "bg-[var(--accent-storage)]",
                )}
                style={{ transform: `scaleX(${pct / 100})` }}
              />
            </span>
          ) : null}
          <span className="sr-only">{t("R2 用量")}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t("R2 用量")}
        {hasUsage && partial && !periodUnconfirmed ? ` · ${t("部分数据")}` : null}
        {detail ? <span className="block">{detail}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}
