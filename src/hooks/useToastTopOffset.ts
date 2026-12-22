import { useEffect, useState } from "react";

const TOAST_TOOLBAR_GAP = 14;
const FALLBACK_TOP = 72;

/**
 * Anchors the notification lane just below the fixed app header. The header is
 * the persistent top toolbar, so the island stays in the same high position
 * across pages, and follows the shell's breakpoint padding on resize.
 */
export function useToastTopOffset(enabled: boolean): number {
  const [top, setTop] = useState(FALLBACK_TOP);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    let frame = 0;
    let resizeObserver: ResizeObserver | null = null;
    const header = document.querySelector<HTMLElement>(
      '.app-main header[data-app-header="true"]',
    );

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = document.querySelector<HTMLElement>(
          '.app-main header[data-app-header="true"]',
        );
        if (!current) return;
        setTop(
          Math.ceil(
            current.getBoundingClientRect().bottom + TOAST_TOOLBAR_GAP,
          ),
        );
      });
    };

    update();
    window.addEventListener("resize", update);
    if (header && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(header);
    }

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [enabled]);

  return top;
}
