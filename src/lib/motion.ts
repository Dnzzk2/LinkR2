/** Read the current media preference at the time an action starts. */
export const supportsViewTransition =
  typeof document !== "undefined" && "startViewTransition" in document;

function motionQuery() {
  return typeof window !== "undefined"
    ? window.matchMedia?.("(prefers-reduced-motion: reduce)")
    : undefined;
}

export function prefersReducedMotion() {
  return motionQuery()?.matches ?? false;
}

export function subscribeMotion(listener: () => void) {
  const media = motionQuery();
  media?.addEventListener?.("change", listener);
  return () => media?.removeEventListener?.("change", listener);
}

export function skipGridMotion() {
  return prefersReducedMotion() || typeof document === "undefined" ||
    document.documentElement.hasAttribute("data-resizing") ||
    document.documentElement.hasAttribute("data-sidebar-transition");
}

const activeMoves = new WeakMap<HTMLElement, Animation>();

export function cancelGridMove(el: HTMLElement) {
  activeMoves.get(el)?.cancel();
  activeMoves.delete(el);
}

/** A second toggle can arrive before the first glide finishes. Read the
 * remaining offset so the reverse starts at the painted position. */
export function gridTranslation(el: HTMLElement) {
  if (!activeMoves.has(el)) return { x: 0, y: 0 };
  const [x, y] = getComputedStyle(el).translate.split(/\s+/).map(Number.parseFloat);
  return { x: x || 0, y: y || 0 };
}

/** Measure first, then start all animations together to avoid layout thrash. */
export function playGridMoves(moves: { el: HTMLElement; dx: number; dy: number; scale?: number }[]) {
  if (!moves.length || skipGridMotion()) return;
  const animations = moves.map(({ el, dx, dy, scale }) => {
    cancelGridMove(el);
    const animation = el.animate(
      [
        { translate: `${dx}px ${dy}px`, ...(scale !== undefined && { scale: String(scale) }) },
        { translate: "0px 0px", ...(scale !== undefined && { scale: "1" }) },
      ],
      { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    activeMoves.set(el, animation);
    return animation;
  });
  const unsubscribe = subscribeMotion(() => {
    if (prefersReducedMotion()) animations.forEach(animation => animation.cancel());
  });
  void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    moves.forEach(({ el }, i) => {
      if (activeMoves.get(el) === animations[i]) activeMoves.delete(el);
    });
    unsubscribe();
  });
}
