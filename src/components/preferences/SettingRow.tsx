import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type SettingRowProps = {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  tone?: "default" | "danger";
  className?: string;
};

/**
 * Unified Linear-style preference row inside a `.overview-card` settings block:
 * consistent padding, left-aligned title/description, right-aligned control.
 */
export function SettingRow({
  title,
  description,
  control,
  children,
  tone = "default",
  className,
}: SettingRowProps) {
  return (
    <div className={cn("px-5 py-4", className)}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              "text-[13.5px] font-medium leading-5",
              tone === "danger" ? "text-destructive" : "text-foreground",
            )}
          >
            {title}
          </p>
          {description ? (
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {control ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{control}</div>
        ) : null}
      </div>
      {children}
    </div>
  );
}
