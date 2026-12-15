import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type SettingsSectionProps = {
  title: ReactNode;
  description?: ReactNode;
  tone?: "default" | "danger";
  children: ReactNode;
  className?: string;
  cardClassName?: string;
};

/**
 * Vertical stack of `SettingsSection` blocks separated by restrained 1px
 * structural hairlines (Linear / Vercel architectural rhythm).
 */
export function SettingsSectionList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "divide-y divide-border/55 dark:divide-white/[0.07]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Editorial 2-column settings block (Linear / Vercel / Stripe style):
 * left column carries the section title & context; right column houses the
 * grouped `.overview-card` surface aligned cleanly to the full stage width.
 */
export function SettingsSection({
  title,
  description,
  tone = "default",
  children,
  className,
  cardClassName,
}: SettingsSectionProps) {
  return (
    <section
      className={cn(
        "grid grid-cols-1 items-start gap-x-8 gap-y-3 py-7 first:pt-0 last:pb-0 lg:grid-cols-[232px_minmax(0,1fr)]",
        className,
      )}
    >
      <div className="min-w-0 pt-1">
        <h2
          className={cn(
            "text-sm font-semibold tracking-[-0.01em]",
            tone === "danger" ? "text-destructive" : "text-foreground",
          )}
        >
          {title}
        </h2>
        {description ? (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>

      <div
        className={cn(
          "overview-card min-w-0 overflow-hidden",
          tone === "danger" && "border-destructive/20 dark:border-destructive/25",
          cardClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

export function SettingsCardFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-border/65 bg-muted/35 px-5 py-3 dark:border-white/[0.07] dark:bg-black/25",
        className,
      )}
    >
      {children}
    </div>
  );
}
