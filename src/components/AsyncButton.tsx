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
  spinnerDelay = 200,
  disabled,
  children,
  className,
  onClick,
  ...props
}: AsyncButtonProps) {
  // Some call sites used `spinnerDelay={0}` to "show it straight away", which
  // flashes the spinner on fast saves. A floor keeps quick operations silent:
  // the label only moves once the work actually takes a moment.
  const showSpinner = useDelayedFlag(busy, Math.max(spinnerDelay, 150), 500);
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
      {/*
        The label stays in the layout while loading (invisible + nudged up), so
        the button keeps its exact width and the surrounding toolbar never
        shifts. The spinner is centred absolutely on top of it.
      */}
      <span
        className={cn(
          "transition-[opacity,translate] duration-[var(--duration-sm)] ease-[var(--ease-out)] motion-reduce:transition-none",
          !hasIcon && showSpinner && "-translate-y-1 opacity-0",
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
