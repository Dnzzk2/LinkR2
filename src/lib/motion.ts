/**
 * View transitions are used for listing swaps and the lock/unlock screens when
 * the browser supports them and the user has not asked for reduced motion.
 */
export const supportsViewTransition =
  typeof document !== "undefined" && "startViewTransition" in document;

export const prefersReducedMotion =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
