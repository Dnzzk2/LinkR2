import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDelayedFlag } from "@/lib/useDelayedFlag";
import { Spinner } from "./Spinner";

/** Below this the work feels instant; showing anything reads as a glitch. */
const MIN_DELAY = 400;
/** Once shown, hold long enough for one full turn (see SPIN). */
const MIN_VISIBLE = 700;
/** Match the spin to the hold, so a shown spinner always completes a turn. */
const SPIN = "[&_svg]:[animation-duration:700ms]";

type AsyncButtonProps = ComponentProps<typeof Button> & {
  busy?: boolean;
  icon?: ReactNode;
  spinnerDelay?: number;
};

export function AsyncButton({
  busy = false,
  icon,
  spinnerDelay = MIN_DELAY,
  disabled,
  children,
  className,
  onClick,
  ...props
}: AsyncButtonProps) {
  // Two guards: wait long enough that quick work stays silent, then hold the
  // indicator so it does not blink out mid-rotation. Hiding it the instant the
  // request returns would also make it unreadable.
  const showSpinner = useDelayedFlag(
    busy,
    Math.max(spinnerDelay, MIN_DELAY),
    MIN_VISIBLE,
  );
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
          {showSpinner ? <Spinner className={SPIN} /> : icon}
        </span>
      ) : null}
      {/*
        The label stays in the layout while loading (invisible + nudged up), so
        the button keeps its exact width and the surrounding toolbar never
        shifts. The spinner is centred absolutely on top of it.
      */}
      <span
        className={cn(
          "inline-flex items-center gap-1.5 transition-[opacity,translate] duration-[var(--duration-sm)] ease-[var(--ease-out)] motion-reduce:transition-none",
          !hasIcon && showSpinner && "-translate-y-1 opacity-0",
        )}
      >
        {children}
      </span>
      {!hasIcon && showSpinner ? (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Spinner className={SPIN} />
        </span>
      ) : null}
    </Button>
  );
}
