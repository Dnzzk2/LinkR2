import type { ReactNode } from "react";

/**
 * Compact page toolbar row: quiet height-matched (h-8 / rounded-lg) status chip
 * on the left, sculpted (h-8 / rounded-lg) controls on the right so both sides
 * share one optical baseline and visual weight. Page titles themselves live in
 * the top bar (`AppHeader`).
 */
export function PageHeader({
  meta,
  metaIcon,
  children,
}: {
  meta?: ReactNode;
  metaIcon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      data-page-header="true"
      className="flex min-h-8 flex-wrap items-center justify-between gap-3 select-none md:flex-nowrap"
    >
      <div className="flex min-w-0 items-center">
        {meta ? (
          <div className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg border border-black/[0.06] bg-white/55 px-3 text-xs font-medium text-muted-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] tabular-nums dark:border-white/[0.07] dark:bg-white/[0.035] dark:shadow-none">
            {metaIcon ? (
              <span className="flex shrink-0 items-center text-muted-foreground/75">
                {metaIcon}
              </span>
            ) : null}
            <span className="truncate">{meta}</span>
          </div>
        ) : null}
      </div>
      {children ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
      ) : null}
    </div>
  );
}
