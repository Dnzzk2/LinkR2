import type { ReactNode } from "react";

/**
 * One header treatment for every top-level page: serif display title,
 * muted description, actions aligned to the right edge of the same row.
 */
export function PageHeader({
  title,
  description,
  titleAddon,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  titleAddon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h1 className="font-display text-3xl leading-none tracking-tight">{title}</h1>
          {titleAddon}
        </div>
        {description ? (
          <p className="mt-2 text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children ? (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      ) : null}
    </div>
  );
}
