import { cn } from "@/lib/utils";

type SwitchProps = {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
};

/**
 * Tactile macOS/Linear-style binary toggle switch (zero external dependency).
 */
export function Switch({
  id,
  checked,
  onCheckedChange,
  disabled = false,
  "aria-label": ariaLabel,
  className,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent p-0.5 transition-[background-color,box-shadow] duration-200 ease-[var(--ease-out-strong)] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-45",
        checked
          ? "bg-foreground dark:bg-foreground"
          : "bg-black/[0.14] hover:bg-black/[0.19] dark:bg-white/[0.14] dark:hover:bg-white/[0.2]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-background shadow-[0_1px_2px_rgba(15,23,42,0.22)] transition-transform duration-200 ease-[var(--ease-out-strong)] motion-reduce:transition-none dark:shadow-[0_1px_2px_rgba(0,0,0,0.45)]",
          checked ? "translate-x-4" : "translate-x-0",
        )}
      />
    </button>
  );
}
