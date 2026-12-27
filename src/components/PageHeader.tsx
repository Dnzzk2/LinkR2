import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function PageMeta({
  icon,
  className,
  children,
}: {
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-page-meta="true"
      className={cn(
        "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-lg border border-black/[0.06] bg-white/55 px-2.5 text-xs font-normal text-muted-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] tabular-nums dark:border-white/[0.07] dark:bg-white/[0.035] dark:shadow-none",
        className,
      )}
    >
      {icon ? (
        <span data-optical-align="icon" className="flex shrink-0 items-center text-muted-foreground/75">
          {icon}
        </span>
      ) : null}
      {children}
    </div>
  );
}

/**
 * Compact single-row page toolbar: quiet height-matched (h-8 / rounded-lg) status chip
 * on the left, sculpted (h-8 / rounded-lg) controls on the right so both sides
 * share one optical baseline and never wrap awkwardly when side panels toggle.
 */
export function PageHeader({
  left,
  meta,
  metaIcon,
  compactMeta = false,
  children,
}: {
  /** Primary leading slot (e.g. persistent filter search input) that always stays visible and flexes smoothly. */
  left?: ReactNode;
  meta?: ReactNode;
  metaIcon?: ReactNode;
  /** When true (e.g. search pill expanded), gracefully yield the count chip on narrow widths so buttons stay on one row. */
  compactMeta?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      data-page-header="true"
      className="flex h-8 min-w-0 flex-nowrap items-center justify-between gap-2 select-none @container/toolbar"
    >
      {left ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">{left}</div>
      ) : (
        <div
          className={cn(
            "min-w-0 shrink items-center",
            compactMeta
              ? "hidden @[540px]/toolbar:flex"
              : "hidden @[430px]/toolbar:flex",
          )}
        >
          {meta ? (
            <PageMeta icon={metaIcon} className="h-8 shrink-0 whitespace-nowrap">
              <span className="truncate whitespace-nowrap">{meta}</span>
            </PageMeta>
          ) : null}
        </div>
      )}
      {children ? (
        <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-1.5">{children}</div>
      ) : null}
    </div>
  );
}
