import { cn } from "@/lib/utils";

/** Keep the caller's decimal or binary storage formatting and precision. */
export function KpiValue({ value, compact = false, className }: {
  value: string;
  compact?: boolean;
  className?: string;
}) {
  const parts = /^([+−-]?[\d,.]+)( [KMGT]?B|\/s)$/.exec(value);
  return (
    <span
      className={cn(
        "font-heading block min-w-0 max-w-full truncate font-semibold text-foreground tabular-nums",
        compact ? "text-base leading-5 tracking-[-0.01em]" : "text-[26px] leading-[1.1] tracking-[-0.015em]",
        className,
      )}
    >
      {parts ? (
        <>
          {parts[1]}
          <span className={cn("font-medium tracking-normal text-muted-foreground", compact ? "text-xs" : "text-[14px]")}>
            {parts[2]}
          </span>
        </>
      ) : value}
    </span>
  );
}
