import { useEffect, useLayoutEffect, useRef } from "react";

/** Snappy spring with a small settle: ζ ≈ 0.75, ~270ms to rest. */
const STIFFNESS = 400;
const DAMPING = 30;

type ActivePillProps = {
  /** Vertical offset of the active item inside the navigation group. */
  y: number;
  height: number;
};

/**
 * The active-page background that slides between navigation items.
 *
 * A colour transition cannot express "settle into place", so the pill is one
 * element whose Y offset is driven by spring physics (semi-implicit Euler,
 * substepped for stability) rather than an easing curve. It writes `transform`
 * straight to the node, so the animation never re-renders React.
 */
export function ActivePill({ y, height }: ActivePillProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const state = useRef({ x: y, v: 0 });
  const target = useRef(y);
  const frame = useRef<number | null>(null);

  const place = (x: number) => {
    if (ref.current) ref.current.style.transform = `translate3d(0, ${x}px, 0)`;
  };

  // First paint: sit at the active item without animating.
  useLayoutEffect(() => {
    place(y);
    // Only on mount; later moves are handled by the spring below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    target.current = y;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      state.current = { x: y, v: 0 };
      place(y);
      return;
    }

    // A running loop already reads `target.current`, so it picks this up.
    if (frame.current !== null) return;

    const tick = () => {
      const s = state.current;
      const step = 1 / 60 / 4;
      for (let i = 0; i < 4; i++) {
        const accel = -STIFFNESS * (s.x - target.current) - DAMPING * s.v;
        s.v += accel * step;
        s.x += s.v * step;
      }
      place(s.x);

      if (Math.abs(s.x - target.current) > 0.1 || Math.abs(s.v) > 0.1) {
        frame.current = requestAnimationFrame(tick);
      } else {
        s.x = target.current;
        s.v = 0;
        place(s.x);
        frame.current = null;
      }
    };

    frame.current = requestAnimationFrame(tick);
  }, [y]);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return (
    <span
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 rounded-md bg-[var(--brand-soft)]"
      style={{ height }}
    />
  );
}
