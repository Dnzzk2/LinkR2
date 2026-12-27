import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import { prefersReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDelayedFlag } from "@/lib/useDelayedFlag";
import { Spinner } from "./Spinner";

/** Below this the work feels instant; showing anything reads as a glitch. */
const MIN_DELAY = 400;
/** Once shown, hold long enough for one full turn (see SPIN). */
const MIN_VISIBLE = 700;
/** Match the spin to the hold, so a shown spinner always completes a turn. */
const SPIN = "[&_svg]:[animation-duration:700ms]";
const WIDTH_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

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
  style,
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
  const activeBusy = busy || showSpinner;
  const hasIcon = Boolean(icon);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const lockedWidthRef = useRef<number | null>(null);
  const prevWidthRef = useRef<number | null>(null);
  const widthAnimRef = useRef<Animation | null>(null);

  // Hold the button's exact pressed width while busy (even if a caller alters
  // children mid-flight), and ease smoothly to any settled label of another
  // length so neighbouring controls glide instead of jumping.
  useLayoutEffect(() => {
    const el = buttonRef.current;
    if (!el) return;

    if (activeBusy) {
      if (lockedWidthRef.current === null) {
        const measured = prevWidthRef.current ?? el.getBoundingClientRect().width;
        if (measured > 0) {
          lockedWidthRef.current = measured;
          el.style.width = `${measured}px`;
        }
      }
      return;
    }

    const from =
      widthAnimRef.current
        ? el.getBoundingClientRect().width
        : (lockedWidthRef.current ?? prevWidthRef.current);
    lockedWidthRef.current = null;
    widthAnimRef.current?.cancel();
    widthAnimRef.current = null;
    el.style.width = "";

    const natural = el.getBoundingClientRect().width;
    prevWidthRef.current = natural;

    if (
      from === null ||
      Math.abs(from - natural) < 1 ||
      prefersReducedMotion()
    ) {
      return;
    }

    const anim = el.animate(
      [{ width: `${from}px` }, { width: `${natural}px` }],
      { duration: 240, easing: WIDTH_EASE },
    );
    widthAnimRef.current = anim;
    anim.finished
      .then(() => {
        if (widthAnimRef.current === anim) widthAnimRef.current = null;
      })
      .catch(() => {});
  });

  return (
    <Button
      ref={buttonRef}
      {...props}
      disabled={disabled}
      aria-disabled={activeBusy || disabled || undefined}
      aria-busy={activeBusy || undefined}
      style={style}
      className={cn("relative overflow-hidden", className)}
      onClick={(event) => {
        if (activeBusy) {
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
