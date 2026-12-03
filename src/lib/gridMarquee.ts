import type { RefObject } from "react";
import type { FileEntry } from "@/types";

export type MarqueeBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type MarqueeSelectionSnapshot = {
  selected: Set<string>;
  sortedFiles: FileEntry[];
  onSelectSet: (next: Set<string>) => void;
};

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Attaches drag-to-marquee selection with auto-scrolling to a scroll container
 * and returns a cleanup function that tears down all listeners and animation frames.
 */
export function attachGridMarquee(
  scrollContainer: HTMLElement,
  deps: {
    latestSelectionRef: RefObject<MarqueeSelectionSnapshot>;
    itemRefs: RefObject<Map<string, HTMLDivElement>>;
    anchorFileKey: RefObject<string | null>;
    suppressNextClickRef: RefObject<boolean>;
    cancelPendingClick: () => void;
    scheduleClearSuppressClick: () => void;
    setFocusedKey: (next: string | null) => void;
    setMarqueeBox: (box: MarqueeBox | null) => void;
  },
): () => void {
  let cleanupDrag: (() => void) | null = null;

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const scRect = scrollContainer.getBoundingClientRect();
    if (
      event.clientX >= scRect.left + scrollContainer.clientWidth ||
      event.clientY >= scRect.top + scrollContainer.clientHeight
    ) {
      return;
    }
    if (
      document.querySelector(
        '[data-slot="dialog-content"], [data-slot="context-menu-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="popover-content"]',
      )
    ) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        '[data-grid-item="true"], [data-grid-upload="true"], button, a, input, textarea, select, label, [role="button"], [role="tab"], [role="tablist"], [role="menuitem"], [role="checkbox"], [data-selection-bar="true"]',
      )
    ) {
      return;
    }

    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === "INPUT" ||
        activeEl.tagName === "TEXTAREA" ||
        activeEl.tagName === "SELECT")
    ) {
      activeEl.blur();
    }
    window.getSelection()?.removeAllRanges();
    deps.cancelPendingClick();

    const startX = event.clientX - scRect.left + scrollContainer.scrollLeft;
    const startY = event.clientY - scRect.top + scrollContainer.scrollTop;
    const initialSelected = new Set(deps.latestSelectionRef.current.selected);
    const mode: "toggle" | "add" | "replace" =
      event.metaKey || event.ctrlKey ? "toggle" : event.shiftKey ? "add" : "replace";

    let active = false;
    let lastClientX = event.clientX;
    let lastClientY = event.clientY;
    let lastEmitted = new Set(initialSelected);
    let rafId: number | null = null;

    const updateMarquee = () => {
      const rect = scrollContainer.getBoundingClientRect();
      const rawCurX = lastClientX - rect.left + scrollContainer.scrollLeft;
      const rawCurY = lastClientY - rect.top + scrollContainer.scrollTop;
      if (!active && Math.hypot(rawCurX - startX, rawCurY - startY) < 4) return;

      if (!active) {
        active = true;
        deps.setFocusedKey(null);
        document.documentElement.classList.add("is-marquee-selecting");
        window.getSelection()?.removeAllRanges();
      }

      const maxX = Math.max(0, scrollContainer.clientWidth - 1);
      const maxY = Math.max(0, scrollContainer.scrollHeight - 1);
      const curX = Math.max(0, Math.min(maxX, rawCurX));
      const curY = Math.max(0, Math.min(maxY, rawCurY));
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const right = Math.max(startX, curX);
      const bottom = Math.max(startY, curY);
      deps.setMarqueeBox({
        left,
        top,
        width: right - left,
        height: bottom - top,
      });

      const viewLeft = rect.left + left - scrollContainer.scrollLeft;
      const viewTop = rect.top + top - scrollContainer.scrollTop;
      const viewRight = rect.left + right - scrollContainer.scrollLeft;
      const viewBottom = rect.top + bottom - scrollContainer.scrollTop;

      const { sortedFiles: liveFiles, onSelectSet: emitSelection } =
        deps.latestSelectionRef.current;
      const hits: string[] = [];
      for (const file of liveFiles) {
        const el = deps.itemRefs.current.get(`file:${file.key}`);
        if (!el) continue;
        const tile = el.getBoundingClientRect();
        if (
          tile.right >= viewLeft &&
          tile.left <= viewRight &&
          tile.bottom >= viewTop &&
          tile.top <= viewBottom
        ) {
          hits.push(file.key);
        }
      }

      let nextSelected: Set<string>;
      if (mode === "replace") {
        nextSelected = new Set(hits);
      } else if (mode === "add") {
        nextSelected = new Set(initialSelected);
        for (const key of hits) nextSelected.add(key);
      } else {
        nextSelected = new Set(initialSelected);
        for (const key of hits) {
          if (initialSelected.has(key)) nextSelected.delete(key);
          else nextSelected.add(key);
        }
      }

      if (!sameSet(lastEmitted, nextSelected)) {
        lastEmitted = nextSelected;
        emitSelection(nextSelected);
      }
      deps.anchorFileKey.current = hits.length > 0 ? hits[hits.length - 1] : null;
    };

    const tickScroll = () => {
      if (active) {
        const rect = scrollContainer.getBoundingClientRect();
        const edge = 48;
        let delta = 0;
        if (lastClientY < rect.top + edge) {
          delta = -Math.ceil(((rect.top + edge - lastClientY) / edge) * 14);
        } else if (lastClientY > rect.bottom - edge) {
          delta = Math.ceil(((lastClientY - (rect.bottom - edge)) / edge) * 14);
        }
        if (delta !== 0) {
          const prevTop = scrollContainer.scrollTop;
          scrollContainer.scrollTop += delta;
          if (scrollContainer.scrollTop !== prevTop) {
            updateMarquee();
          }
        }
      }
      rafId = window.requestAnimationFrame(tickScroll);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      lastClientX = moveEvent.clientX;
      lastClientY = moveEvent.clientY;
      updateMarquee();
      if (active && rafId === null) {
        rafId = window.requestAnimationFrame(tickScroll);
      }
    };

    const cleanup = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("keydown", onEscapeCancel);
      scrollContainer.removeEventListener("scroll", updateMarquee);
      document.documentElement.classList.remove("is-marquee-selecting");
      deps.setMarqueeBox(null);
      if (cleanupDrag === cleanup) cleanupDrag = null;
    };

    const onPointerEnd = () => {
      if (active) {
        deps.suppressNextClickRef.current = true;
        deps.scheduleClearSuppressClick();
      } else if (mode === "replace") {
        deps.setFocusedKey(null);
        deps.anchorFileKey.current = null;
        if (deps.latestSelectionRef.current.selected.size > 0) {
          deps.latestSelectionRef.current.onSelectSet(new Set());
        }
      }
      cleanup();
    };

    const onEscapeCancel = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || !active) return;
      keyEvent.preventDefault();
      deps.latestSelectionRef.current.onSelectSet(initialSelected);
      deps.suppressNextClickRef.current = true;
      deps.scheduleClearSuppressClick();
      cleanup();
    };

    cleanupDrag = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    window.addEventListener("keydown", onEscapeCancel);
    scrollContainer.addEventListener("scroll", updateMarquee, { passive: true });
  };

  scrollContainer.addEventListener("pointerdown", handlePointerDown);
  return () => {
    scrollContainer.removeEventListener("pointerdown", handlePointerDown);
    cleanupDrag?.();
  };
}
