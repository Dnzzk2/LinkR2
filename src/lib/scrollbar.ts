import { useSyncExternalStore } from "react";

export type SystemScrollbarMode = "always" | "when-scrolling";
export type ScrollAxis = "y" | "x";

export const THUMB_MIN_PX = 32;
export const THUMB_MAX_RATIO = 0.4;
export const THUMB_LENGTH_EASE_RATE = 14;
export const AUTO_HIDE_DELAY_MS = 800;
export const TRACK_PAGE_RATIO = 0.9;
export const TRACK_PAGE_DURATION_MS = 260;
export const LANDMARK_SCROLL_DURATION_MS = 360;
export const LANDMARK_SCROLL_OFFSET_PX = 24;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function isCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Pure math for thumb length: proportional to visible share, capped at 40% of
 * the track and floored at 32px (clamped to trackLen on very tiny containers).
 */
export function computeThumbTargetLength(
  clientSize: number,
  scrollSize: number,
  trackLen: number,
): number {
  if (trackLen <= 0 || scrollSize <= 0 || clientSize <= 0) return 0;
  const maxLen = trackLen * THUMB_MAX_RATIO;
  const proportional = (clientSize / scrollSize) * trackLen;
  const floor = Math.min(THUMB_MIN_PX, trackLen);
  const cap = Math.max(floor, maxLen);
  return Math.max(floor, Math.min(cap, proportional));
}

export function easeThumbLength(current: number, target: number, dtSeconds: number): number {
  if (dtSeconds <= 0 || Math.abs(target - current) < 0.15) return target;
  const alpha = 1 - Math.exp(-THUMB_LENGTH_EASE_RATE * Math.min(dtSeconds, 0.1));
  return current + (target - current) * alpha;
}

/* -------------------------------------------------------------------------- */
/* System scrollbar setting probe ("always" vs "when-scrolling")               */
/* -------------------------------------------------------------------------- */

let cachedSystemMode: SystemScrollbarMode | null = null;
const modeListeners = new Set<() => void>();
let probeListenersAttached = false;

function measureSystemScrollbarMode(): SystemScrollbarMode {
  if (typeof document === "undefined" || !document.body) {
    return "when-scrolling";
  }
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = [
    "position:fixed",
    "top:-9999px",
    "left:-9999px",
    "width:100px",
    "height:100px",
    "overflow:scroll",
    "visibility:hidden",
    "pointer-events:none",
    "box-sizing:content-box",
    "border:0",
    "padding:0",
    "scrollbar-width:auto",
  ].join(";");
  document.body.appendChild(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width > 0 ? "always" : "when-scrolling";
}

function refreshSystemScrollbarMode() {
  const next = measureSystemScrollbarMode();
  if (next !== cachedSystemMode) {
    cachedSystemMode = next;
    for (const listener of modeListeners) {
      listener();
    }
  }
}

function attachProbeListeners() {
  if (probeListenersAttached || typeof window === "undefined") return;
  probeListenersAttached = true;

  let resizeTimer: number | null = null;
  const onResize = () => {
    if (resizeTimer !== null) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = null;
      refreshSystemScrollbarMode();
    }, 120);
  };
  const onFocus = () => {
    refreshSystemScrollbarMode();
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      refreshSystemScrollbarMode();
    }
  };

  window.addEventListener("resize", onResize, { passive: true });
  window.addEventListener("focus", onFocus, { passive: true });
  document.addEventListener("visibilitychange", onVisibility, { passive: true });
}

export function getSystemScrollbarMode(): SystemScrollbarMode {
  if (typeof document === "undefined") return "when-scrolling";
  attachProbeListeners();
  if (cachedSystemMode === null) {
    cachedSystemMode = measureSystemScrollbarMode();
  }
  return cachedSystemMode;
}

export function subscribeSystemScrollbarMode(listener: () => void): () => void {
  attachProbeListeners();
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function useSystemScrollbarMode(): SystemScrollbarMode {
  return useSyncExternalStore(
    subscribeSystemScrollbarMode,
    getSystemScrollbarMode,
    () => "when-scrolling" as const,
  );
}

/* -------------------------------------------------------------------------- */
/* Coarse pointer subscription                                                 */
/* -------------------------------------------------------------------------- */

const pointerListeners = new Set<() => void>();
let pointerMediaAttached = false;
let cachedCoarsePointer = false;

function attachPointerMedia() {
  if (pointerMediaAttached || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  pointerMediaAttached = true;
  const mql = window.matchMedia("(pointer: coarse)");
  cachedCoarsePointer = mql.matches;
  const onChange = (event: MediaQueryListEvent) => {
    cachedCoarsePointer = event.matches;
    for (const listener of pointerListeners) listener();
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
  }
}

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (listener) => {
      attachPointerMedia();
      pointerListeners.add(listener);
      return () => {
        pointerListeners.delete(listener);
      };
    },
    () => {
      attachPointerMedia();
      return cachedCoarsePointer;
    },
    () => false,
  );
}

/* -------------------------------------------------------------------------- */
/* Single shared requestAnimationFrame loop (batched read -> write)            */
/* -------------------------------------------------------------------------- */

export interface ScrollFrameDriver {
  /** Read DOM layout & scroll metrics (no DOM writes). */
  measure(): void;
  /** Write transforms / sizes; return true if another frame is needed. */
  render(now: number, dtSeconds: number): boolean;
}

const activeDrivers = new Set<ScrollFrameDriver>();
let rafId: number | null = null;
let lastFrameTime = 0;

function runScrollFrame(now: number) {
  rafId = null;
  if (activeDrivers.size === 0) {
    lastFrameTime = 0;
    return;
  }

  const dtSeconds = lastFrameTime > 0 ? Math.min(0.1, (now - lastFrameTime) / 1000) : 1 / 60;
  lastFrameTime = now;

  // Snapshot to allow drivers to unregister or enqueue safely during tick.
  const batch = Array.from(activeDrivers);
  activeDrivers.clear();

  // Phase 1: Read all DOM scroll positions & geometry together.
  for (let i = 0; i < batch.length; i += 1) {
    batch[i].measure();
  }

  // Phase 2: Write transforms & eased lengths together.
  for (let i = 0; i < batch.length; i += 1) {
    const driver = batch[i];
    if (driver.render(now, dtSeconds)) {
      activeDrivers.add(driver);
    }
  }

  if (activeDrivers.size > 0) {
    rafId = window.requestAnimationFrame(runScrollFrame);
  } else {
    lastFrameTime = 0;
  }
}

export function scheduleScrollDriver(driver: ScrollFrameDriver): void {
  if (typeof window === "undefined") return;
  activeDrivers.add(driver);
  if (rafId === null) {
    rafId = window.requestAnimationFrame(runScrollFrame);
  }
}

export function unscheduleScrollDriver(driver: ScrollFrameDriver): void {
  activeDrivers.delete(driver);
  if (activeDrivers.size === 0 && rafId !== null && typeof window !== "undefined") {
    window.cancelAnimationFrame(rafId);
    rafId = null;
    lastFrameTime = 0;
  }
}

/* -------------------------------------------------------------------------- */
/* Programmatic smooth scrolling (driven by the same single rAF loop)          */
/* -------------------------------------------------------------------------- */

interface ActiveScrollAnim {
  el: HTMLElement;
  axis: ScrollAxis;
  start: number;
  target: number;
  startTime: number;
  duration: number;
  driver: ScrollFrameDriver;
  cleanup: () => void;
}

const activeAnims = new WeakMap<HTMLElement, Partial<Record<ScrollAxis, ActiveScrollAnim>>>();

export function cancelSmoothScroll(el: HTMLElement, axis?: ScrollAxis): void {
  const map = activeAnims.get(el);
  if (!map) return;
  const axes: ScrollAxis[] = axis ? [axis] : ["x", "y"];
  for (const ax of axes) {
    const anim = map[ax];
    if (!anim) continue;
    unscheduleScrollDriver(anim.driver);
    anim.cleanup();
    delete map[ax];
  }
}

export function animateScrollTo(
  el: HTMLElement,
  axis: ScrollAxis,
  rawTarget: number,
  durationMs: number,
): void {
  cancelSmoothScroll(el, axis);

  const maxScroll =
    axis === "y"
      ? Math.max(0, el.scrollHeight - el.clientHeight)
      : Math.max(0, el.scrollWidth - el.clientWidth);
  const target = Math.max(0, Math.min(maxScroll, rawTarget));
  const start = axis === "y" ? el.scrollTop : el.scrollLeft;

  if (Math.abs(target - start) < 0.5 || durationMs <= 0 || prefersReducedMotion()) {
    if (axis === "y") el.scrollTop = target;
    else el.scrollLeft = target;
    return;
  }

  let latestTarget = target;
  const cancelOnUserInput = () => {
    cancelSmoothScroll(el, axis);
  };

  el.addEventListener("wheel", cancelOnUserInput, { passive: true });
  el.addEventListener("touchstart", cancelOnUserInput, { passive: true });
  el.addEventListener("pointerdown", cancelOnUserInput, { passive: true });

  const cleanup = () => {
    el.removeEventListener("wheel", cancelOnUserInput);
    el.removeEventListener("touchstart", cancelOnUserInput);
    el.removeEventListener("pointerdown", cancelOnUserInput);
  };

  const anim: ActiveScrollAnim = {
    el,
    axis,
    start,
    target: latestTarget,
    startTime: performance.now(),
    duration: durationMs,
    cleanup,
    driver: {
      measure() {
        const freshMax =
          axis === "y"
            ? Math.max(0, el.scrollHeight - el.clientHeight)
            : Math.max(0, el.scrollWidth - el.clientWidth);
        latestTarget = Math.max(0, Math.min(freshMax, rawTarget));
      },
      render(now) {
        const t = Math.min(1, (now - anim.startTime) / anim.duration);
        // Cubic ease-out: responsive start, calm settle.
        const eased = 1 - Math.pow(1 - t, 3);
        const value = anim.start + (latestTarget - anim.start) * eased;
        if (axis === "y") el.scrollTop = value;
        else el.scrollLeft = value;

        if (t >= 1) {
          cleanup();
          const map = activeAnims.get(el);
          if (map && map[axis] === anim) {
            delete map[axis];
          }
          return false;
        }
        return true;
      },
    },
  };

  const map = activeAnims.get(el) ?? {};
  map[axis] = anim;
  activeAnims.set(el, map);
  scheduleScrollDriver(anim.driver);
}
