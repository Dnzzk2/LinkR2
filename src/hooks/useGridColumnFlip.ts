import { cancelGridMove, gridTranslation, playGridMoves, skipGridMotion } from "@/lib/motion";
import { useLayoutEffect, type RefObject } from "react";

const MAX_FLIP_ITEMS = 80;

function countGridColumns(gridEl: HTMLElement): number {
  const raw = window.getComputedStyle(gridEl).gridTemplateColumns.trim();
  if (!raw || raw === "none") return 0;
  return raw.split(/\s+/).length;
}

/** Measure one change of column count per drawer toggle. The grid may be
 * absent until the directory finishes loading, so rebind on reset as well. */
export function useGridColumnFlip(
  gridRef: RefObject<HTMLDivElement | null>,
  itemRefs: RefObject<ReadonlyMap<string, HTMLElement>>,
  enabled: boolean,
  resetKey: string,
) {
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!enabled || !grid || typeof ResizeObserver === "undefined") return;
    let columns = 0;
    let previous = new Map<string, { left: number; top: number }>();

    const measure = () => {
      const nextColumns = countGridColumns(grid);
      const items = itemRefs.current;
      if (items.size > MAX_FLIP_ITEMS || !nextColumns) {
        columns = 0;
        previous.clear();
        return;
      }
      const animate = columns > 0 && nextColumns !== columns && !skipGridMotion();
      const next = new Map<string, { left: number; top: number }>();
      const moves = [];
      for (const [key, el] of items) {
        const left = el.offsetLeft;
        const top = el.offsetTop;
        next.set(key, { left, top });

        const old = previous.get(key);
        if (!animate || !old || typeof el.animate !== "function") continue;
        const offset = gridTranslation(el);
        const dx = old.left - left + offset.x;
        const dy = old.top - top + offset.y;
        if (Math.hypot(dx, dy) >= 1.5) moves.push({ el, dx, dy });
      }
      if (nextColumns !== columns && columns > 0) {
        for (const el of items.values()) cancelGridMove(el);
        playGridMoves(moves);
      }
      previous = next;
      columns = nextColumns;
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [enabled, gridRef, itemRefs, resetKey]);
}
