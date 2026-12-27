import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Snappy spring with a small settle: ζ ≈ 0.75, ~300ms to rest. */
const STIFFNESS = 400;
const DAMPING = 30;

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  iconOnly?: boolean;
};

type SegmentedControlProps<T extends string> = {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
};

/**
 * Segmented control whose selection background is a single pill that springs
 * between options (position *and* width), instead of each option painting its
 * own `bg-background`.
 *
 * The spring runs on `requestAnimationFrame` and writes straight to the node,
 * so a switch never re-renders React per frame. Reduced motion jumps.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const spring = useRef({ x: 0, vx: 0, w: 0, vw: 0 });
  const target = useRef({ x: 0, w: 0 });
  const frame = useRef<number | null>(null);
  const placed = useRef(false);

  const paint = () => {
    const pill = pillRef.current;
    if (!pill) return;
    pill.style.transform = `translate3d(${spring.current.x}px, 0, 0)`;
    pill.style.width = `${spring.current.w}px`;
  };

  const jumpTo = (next: { x: number; w: number }) => {
    spring.current = { x: next.x, vx: 0, w: next.w, vw: 0 };
    target.current = next;
    paint();
  };

  const measure = (animate: boolean) => {
    const group = groupRef.current;
    if (!group) return;
    const active = group.querySelector<HTMLElement>('[data-active="true"]');
    if (!active) return;
    const next = { x: active.offsetLeft, w: active.offsetWidth };

    if (!placed.current || !animate) {
      placed.current = true;
      jumpTo(next);
      return;
    }

    target.current = next;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      jumpTo(next);
      return;
    }
    if (frame.current === null) frame.current = requestAnimationFrame(tick);
  };

  const tick = () => {
    const s = spring.current;
    const t = target.current;
    const step = 1 / 60 / 4;
    for (let i = 0; i < 4; i++) {
      s.vx += (-STIFFNESS * (s.x - t.x) - DAMPING * s.vx) * step;
      s.x += s.vx * step;
      s.vw += (-STIFFNESS * (s.w - t.w) - DAMPING * s.vw) * step;
      s.w += s.vw * step;
    }
    paint();

    const settled =
      Math.abs(s.x - t.x) < 0.1 &&
      Math.abs(s.w - t.w) < 0.1 &&
      Math.abs(s.vx) < 0.1 &&
      Math.abs(s.vw) < 0.1;

    if (settled) {
      s.x = t.x;
      s.w = t.w;
      s.vx = 0;
      s.vw = 0;
      paint();
      frame.current = null;
    } else {
      frame.current = requestAnimationFrame(tick);
    }
  };

  // Re-measure when the selection changes (springs), and whenever the control
  // itself resizes — a locale switch or a window resize changes label widths.
  useLayoutEffect(() => {
    measure(placed.current);
  }, [value, options]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(group);
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex h-8 w-fit items-center rounded-lg border border-black/[0.05] bg-black/[0.04] p-0.5 dark:border-white/[0.06] dark:bg-white/[0.045]",
        className,
      )}
    >
      <span
        ref={pillRef}
        aria-hidden
        className="pointer-events-none absolute top-0.5 left-0 h-[26px] rounded-md bg-card shadow-[0_1px_3px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.95)] dark:bg-[#1e2027] dark:ring-1 dark:ring-white/[0.08] dark:shadow-[0_1px_4px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.1)]"
      />
      {options.map((option) => {
        const active = option.value === value;
        const button = (
          <button
            key={option.value}
            type="button"
            data-active={active}
            data-segmented-option={option.iconOnly ? "icon" : "true"}
            aria-pressed={active}
            aria-label={option.iconOnly ? option.label : undefined}
            className={cn(
              "relative inline-flex h-[26px] cursor-pointer items-center justify-center rounded-md text-xs font-medium whitespace-nowrap transition-colors",
              option.iconOnly ? "w-7 px-0" : "gap-1.5 px-3",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
            {option.iconOnly ? null : <span>{option.label}</span>}
          </button>
        );
        return option.iconOnly ? (
          <Tooltip key={option.value}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent className="z-[60]">{option.label}</TooltipContent>
          </Tooltip>
        ) : (
          button
        );
      })}
    </div>
  );
}
