import { useCallback, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "@/lib/motion";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Track one auto-sized border box for the lifetime of its DOM node. */
export function observeAnimatedHeight(el: HTMLElement) {
  let previous: number | null = null;
  let running: Animation | null = null;
  const overflow = el.style.overflow;

  // Translated descendants can extend scrollHeight during their entrance.
  // offsetHeight is the layout border box, unaffected by that visual overflow.
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    if (!running) previous = el.offsetHeight;
  });
  observer?.observe(el, { box: "border-box" });

  function stop() {
    if (!running) return;
    running.cancel();
    running = null;
    el.style.overflow = overflow;
  }

  function update(duration: number) {
    // For an interrupted transition, read the visible frame first, then release
    // the animated height so auto layout can shrink as well as grow.
    const from = running ? el.offsetHeight : previous;
    stop();
    const to = el.offsetHeight;
    previous = to;
    if (from === null || from === to || prefersReducedMotion()) return;

    el.style.overflow = "hidden";
    const animation = el.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration, easing: EASE },
    );
    running = animation;
    animation.finished.then(() => {
      if (running !== animation) return;
      running = null;
      el.style.overflow = overflow;
      previous = el.offsetHeight;
    }, () => {
      // Replaced by another update or detached.
    });
  }

  return {
    update,
    disconnect() {
      observer?.disconnect();
      stop();
    },
  };
}

/** A callback ref also attaches when a skeleton or dialog mounts its content later. */
export function useAnimatedHeight<T extends HTMLElement>(duration = 280) {
  const tracker = useRef<ReturnType<typeof observeAnimatedHeight> | null>(null);
  const attach = useCallback((el: T | null) => {
    tracker.current?.disconnect();
    tracker.current = el ? observeAnimatedHeight(el) : null;
  }, []);

  useLayoutEffect(() => {
    tracker.current?.update(duration);
  });

  return attach;
}
