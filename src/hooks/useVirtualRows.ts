import { useEffect, useRef, useState } from "react";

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
}: {
  count: number;
  rowHeight: number;
  overscan?: number;
}) {
  const ref = useRef<T | null>(null);
  const [range, setRange] = useState<Range>({ start: 0, end: Math.min(count, 30) });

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
      const viewTop = scroller.scrollTop - listTop;
      const viewBottom = viewTop + scroller.clientHeight;
      const start = Math.max(0, Math.floor(viewTop / rowHeight) - overscan);
      const end = Math.min(count, Math.ceil(viewBottom / rowHeight) + overscan);
      setRange((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    const schedule = () => {
      if (frame === 0) frame = window.requestAnimationFrame(measure);
    };

    measure();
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
  }, [count, rowHeight, overscan]);

  const start = Math.min(range.start, Math.max(0, count - 1));
  const end = Math.min(count, Math.max(range.end, start));

  return {
    ref,
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: Math.max(0, (count - end) * rowHeight),
  };
}
