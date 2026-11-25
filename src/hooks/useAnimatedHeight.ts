import { useLayoutEffect, useRef } from "react";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Smoothly animates an element's height when its content grows or shrinks
 * (e.g. a list filtered by search, a row added or removed).
 *
 * `interpolate-size: allow-keywords` cannot help here: it interpolates a
 * length to/from `auto`, not `auto` to `auto`, which is exactly what a
 * data-driven list does. So this measures the previous and next natural
 * heights and transitions between the two pixel values.
 *
 * The target element must have no padding or border (border-box must equal
 * content-box), so wrap the visual node in a bare `<div ref={ref}>`.
 */
export function useAnimatedHeight<T extends HTMLElement>(duration = 280) {
  const ref = useRef<T>(null);
  const naturalHeight = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    // Capture the currently rendered height, then measure what the content
    // wants now. Running in useLayoutEffect means this never paints.
    const current = el.getBoundingClientRect().height;
    el.style.transition = "none";
    el.style.height = "auto";
    const next = el.getBoundingClientRect().height;

    const changed = naturalHeight.current !== null && naturalHeight.current !== next;
    naturalHeight.current = next;

    if (!changed || prefersReducedMotion()) {
      el.style.transition = "";
      el.style.height = "";
      return;
    }

    // Snap back to the previous rendered height, then transition to the new one.
    el.style.height = `${current}px`;
    void el.offsetHeight; // force the start value to apply before transitioning
    el.style.transition = `height ${duration}ms ${EASE}`;
    el.style.height = `${next}px`;

    const onEnd = () => {
      el.style.transition = "";
      el.style.height = "";
      el.removeEventListener("transitionend", onEnd);
    };
    el.addEventListener("transitionend", onEnd, { once: true });
  });

  return ref;
}
