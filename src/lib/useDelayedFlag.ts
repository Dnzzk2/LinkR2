import { useEffect, useRef, useState } from "react";

/**
 * Keep fast operations quiet, then hold the indicator long enough to read.
 */
export function useDelayedFlag(
  active: boolean,
  delay = 300,
  minVisible = 500,
): boolean {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef(0);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }

    if (active) {
      if (visible) return;
      timer.current = window.setTimeout(() => {
        shownAt.current = performance.now();
        setVisible(true);
      }, delay);
    } else if (visible) {
      const remaining = Math.max(
        0,
        minVisible - (performance.now() - shownAt.current),
      );
      timer.current = window.setTimeout(() => setVisible(false), remaining);
    }

    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [active, delay, minVisible, visible]);

  return visible;
}
