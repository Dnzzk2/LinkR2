import { useEffect, useRef, useState } from "react";

import { clampVirtualRange, computeVirtualWindow } from "@/lib/virtualRows";

type Range = { start: number; end: number };

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return current;
    current = current.parentElement;
  }
  return null;
}

/**
 * Renders only the rows that intersect the scroll viewport (plus an overscan
 * margin) for a list of fixed-height rows. Returns spacers that preserve the
 * real scroll height so the scrollbar and keyboard paging still behave.
 */
export function useVirtualRows<T extends HTMLElement>({
  count,
  rowHeight,
  overscan = 10,
  initialCount = 30,
  deferInitialMeasure = false,
}: {
  count: number;
  rowHeight: number;
  overscan?: number;
  /** First-frame estimate before the real scroll container is measured. */
  initialCount?: number;
  /** Let an overlay (for example Radix Popover) finish its first layout. */
  deferInitialMeasure?: boolean;
}) {
  const ref = useRef<T | null>(null);
  const [range, setRange] = useState<Range>(() => ({
    start: 0,
    end: Math.min(count, initialCount),
  }));

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const scroller = findScrollParent(node);
    if (!scroller) {
      // No scroll container to measure against: render everything rather than
      // silently truncating the list to the initial estimate.
      setRange({ start: 0, end: count });
      return;
    }

    let frame = 0;
    const measure = () => {
      frame = 0;
      const nodeRect = node.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      // Offset of the list's first row inside the scroller's scroll space.
      const listTop = nodeRect.top - scrollerRect.top + scroller.scrollTop;
      const measured = computeVirtualWindow({
        count,
        rowHeight,
        overscan,
        scrollTop: scroller.scrollTop,
        viewportHeight: scroller.clientHeight,
        listTop,
      });
      const start = measured.start;
      const end = measured.end;
      setRange((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    const schedule = () => {
      if (frame === 0) frame = window.requestAnimationFrame(measure);
    };

    if (deferInitialMeasure) schedule();
    else measure();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [count, deferInitialMeasure, rowHeight, overscan]);

  const { start, end } = clampVirtualRange(range, count);

  return {
    ref,
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: Math.max(0, (count - end) * rowHeight),
  };
}
