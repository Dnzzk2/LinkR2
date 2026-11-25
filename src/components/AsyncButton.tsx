import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDelayedFlag } from "@/lib/useDelayedFlag";
import { Spinner } from "./Spinner";

type AsyncButtonProps = ComponentProps<typeof Button> & {
  busy?: boolean;
  icon?: ReactNode;
  spinnerDelay?: number;
};

export function AsyncButton({
  busy = false,
  icon,
  spinnerDelay = 1000,
  disabled,
  children,
  className,
  onClick,
  ...props
}: AsyncButtonProps) {
  const showSpinner = useDelayedFlag(busy, spinnerDelay, 500);
  const hasIcon = Boolean(icon);

  return (
    <Button
      {...props}
      disabled={disabled}
      aria-disabled={busy || showSpinner || disabled || undefined}
      aria-busy={busy || showSpinner || undefined}
      className={cn("relative", className)}
      onClick={(event) => {
        if (busy || showSpinner) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      {hasIcon ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          {showSpinner ? <Spinner /> : icon}
        </span>
      ) : null}
      <span
        className={cn(
          "transition-opacity duration-[var(--duration-xs)]",
          !hasIcon && showSpinner && "opacity-0",
        )}
      >
        {children}
      </span>
      {!hasIcon && showSpinner ? (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner />
        </span>
      ) : null}
    </Button>
  );
}
