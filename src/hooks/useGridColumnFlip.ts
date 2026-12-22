import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const MAX_FLIP_ITEMS = 90;

function countGridColumns(gridEl: HTMLElement): number {
  if (typeof window === "undefined") return 0;
  const raw = window.getComputedStyle(gridEl).gridTemplateColumns.trim();
  if (!raw || raw === "none") return 0;
  return raw.split(/\s+/).filter(Boolean).length;
}

/**
 * Smoothly FLIP-animates grid tiles whenever the CSS Grid column count changes
 * (e.g. toggling the right inspector drawer, collapsing the left sidebar, or
 * resizing the window), keeping non-wrapping tiles pixel-locked while wrapping
 * tiles glide into their new row/column instead of teleporting.
 */
export function useGridColumnFlip(
  gridRef: RefObject<HTMLDivElement | null>,
  itemRefs: RefObject<Map<string, HTMLDivElement>>,
  enabled: boolean,
  resetKey: string,
) {
  const prevPosRef = useRef<Map<string, { left: number; top: number }>>(new Map());
  const lastColsRef = useRef(0);

  useLayoutEffect(() => {
    const gridEl = gridRef.current;
    if (!enabled || !gridEl) {
      prevPosRef.current.clear();
      lastColsRef.current = 0;
      return;
    }
    const cols = countGridColumns(gridEl);
    lastColsRef.current = cols;
    const snapshot = new Map<string, { left: number; top: number }>();
    if (itemRefs.current.size <= MAX_FLIP_ITEMS) {
      for (const [key, el] of itemRefs.current.entries()) {
        snapshot.set(key, { left: el.offsetLeft, top: el.offsetTop });
      }
    }
    prevPosRef.current = snapshot;
  }, [enabled, resetKey, gridRef, itemRefs]);

  useEffect(() => {
    const gridEl = gridRef.current;
    if (!enabled || !gridEl || typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(() => {
      const cols = countGridColumns(gridEl);
      if (cols === 0) return;

      const items = itemRefs.current;
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

      // First measurement after mount: record baseline without animating.
      if (lastColsRef.current === 0) {
        lastColsRef.current = cols;
        const initial = new Map<string, { left: number; top: number }>();
        if (items.size <= MAX_FLIP_ITEMS) {
          for (const [key, el] of items.entries()) {
            initial.set(key, { left: el.offsetLeft, top: el.offsetTop });
          }
        }
        prevPosRef.current = initial;
        return;
      }

      if (cols === lastColsRef.current) return;

      const prev = prevPosRef.current;
      const next = new Map<string, { left: number; top: number }>();
      const shouldAnimate = !reduced && items.size <= MAX_FLIP_ITEMS;

      if (items.size <= MAX_FLIP_ITEMS) {
        for (const [key, el] of items.entries()) {
          const left = el.offsetLeft;
          const top = el.offsetTop;
          next.set(key, { left, top });

          if (!shouldAnimate || typeof el.animate !== "function") continue;
          const old = prev.get(key);
          if (!old) continue;
          const dx = old.left - left;
          const dy = old.top - top;
          if (Math.hypot(dx, dy) < 1.5) continue;
          el.animate(
            [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
            {
              duration: 240,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            },
          );
        }
      }

      prevPosRef.current = next;
      lastColsRef.current = cols;
    });

    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [enabled, gridRef, itemRefs]);
}
