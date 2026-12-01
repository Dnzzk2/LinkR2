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
 * Unified Linear-style preference row:
 * consistent vertical rhythm, left-aligned title/description, right-aligned control.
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
    <div className={cn("py-3.5 first:pt-0 last:pb-0", className)}>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <p
            className={cn(
              "text-sm font-medium leading-5",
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
