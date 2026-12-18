import { useLayoutEffect, useRef } from "react";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Animates an element's height when its content grows or shrinks (a filtered
 * list, a row added or removed).
 *
 * CSS `interpolate-size` cannot do this: it interpolates a length to/from
 * `auto`, not `auto` to `auto`, which is exactly what a data-driven list does.
 * This measures the natural height on every render and plays a WAAPI animation
 * between the rendered and the natural height; WAAPI also handles interruption
 * (a second keystroke mid-animation) without stacking animations.
 *
 * Point the ref at an element with no vertical padding or border (e.g.
 * `CardContent`) so `scrollHeight` is the content height and `overflow: hidden`
 * clips rows cleanly. The card's own auto height follows the animation.
 */
export function useAnimatedHeight<T extends HTMLElement>(duration = 280) {
  const ref = useRef<T>(null);
  const previousHeight = useRef<number | null>(null);
  const running = useRef<Animation | null>(null);

  // A child may animate its own height without causing this component to
  // re-render (for example an expanding activity row). Keep `previousHeight`
  // in sync with that rendered height. Otherwise the next click starts from a
  // stale height and briefly animates in the wrong direction, making the list
  // jump before it settles.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (running.current === null) {
        previousHeight.current = el.getBoundingClientRect().height;
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    // Natural content height, unaffected by any height animation in flight.
    const natural = el.scrollHeight;
    // Where the element currently sits (mid-animation aware).
    const current = el.getBoundingClientRect().height;
    const wasRunning = running.current !== null;
    const previous = previousHeight.current;
    previousHeight.current = natural;

    running.current?.cancel();
    running.current = null;

    // By the time a layout effect runs the DOM already has the new rows, so
    // `current` is the *new* height and animating from it would do nothing.
    // Start from the last measured height instead — unless an animation is in
    // flight, in which case its current frame is the right starting point.
    const from = wasRunning ? current : previous;

    if (
      from === null ||
      Math.abs(from - natural) < 1 ||
      prefersReducedMotion()
    ) {
      el.style.overflow = "";
      return;
    }

    // Clip the rows while the box resizes, so extra rows are revealed or hidden
    // inside the card instead of spilling past its border.
    el.style.overflow = "hidden";
    const animation = el.animate(
      [{ height: `${from}px` }, { height: `${natural}px` }],
      { duration, easing: EASE },
    );
    running.current = animation;

    animation.finished
      .then(() => {
        el.style.overflow = "";
        if (running.current === animation) running.current = null;
      })
      .catch(() => {
        // Cancelled by a newer render; that animation owns the cleanup.
      });
  });

  return ref;
}
