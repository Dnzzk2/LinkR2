import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

import {
  AUTO_HIDE_DELAY_MS,
  LANDMARK_SCROLL_DURATION_MS,
  LANDMARK_SCROLL_OFFSET_PX,
  TRACK_PAGE_DURATION_MS,
  TRACK_PAGE_RATIO,
  animateScrollTo,
  cancelSmoothScroll,
  computeThumbTargetLength,
  easeThumbLength,
  prefersReducedMotion,
  scheduleScrollDriver,
  unscheduleScrollDriver,
  useCoarsePointer,
  useSystemScrollbarMode,
  type ScrollAxis,
  type ScrollFrameDriver,
} from "@/lib/scrollbar";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/* Types & Context for main viewport extras (Landmarks / Drag Group Bubble)    */
/* -------------------------------------------------------------------------- */

export interface ScrollLandmark {
  id: string;
  getElement: () => HTMLElement | null;
  title: string;
  preview?: string;
  tag?: string;
}

export type DragGroupResolver = (
  viewportY: number,
  viewport: HTMLElement,
) => string | null;

export interface ScrollExtras {
  landmarks?: ScrollLandmark[];
  resolveDragGroup?: DragGroupResolver;
}

interface MainScrollContextValue {
  setExtras: (extras: ScrollExtras | null) => void;
}

const MainScrollContext = createContext<MainScrollContextValue | null>(null);

export function useRegisterScrollExtras(extras: ScrollExtras | null) {
  const ctx = useContext(MainScrollContext);
  useEffect(() => {
    if (!ctx) return;
    ctx.setExtras(extras);
    return () => {
      ctx.setExtras(null);
    };
  }, [ctx, extras]);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as { current: T | null }).current = value;
  }
}

function getElementOffsetTopWithin(el: HTMLElement, container: HTMLElement): number {
  const elRect = el.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  return elRect.top - containerRect.top + container.scrollTop;
}

function findVerticalScrollAncestor(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* ScrollOverlay: attaches thin custom bars to any scrollable HTMLElement      */
/* -------------------------------------------------------------------------- */

export interface ScrollOverlayProps {
  viewportRef: RefObject<HTMLElement | null>;
  axis?: "y" | "x" | "both";
  variant?: "default" | "menu";
  landmarks?: ScrollLandmark[];
  resolveDragGroup?: DragGroupResolver;
  onOverflowChange?: (overflow: { x: boolean; y: boolean }) => void;
}

interface AxisState {
  overflow: boolean;
  clientSize: number;
  scrollSize: number;
  scrollPos: number;
  trackLen: number;
  targetLen: number;
  currentLen: number;
  offset: number;
  initialized: boolean;
  hovered: boolean;
  dragging: boolean;
  visible: boolean;
  hideTimer: number | null;
}

function createAxisState(): AxisState {
  return {
    overflow: false,
    clientSize: 0,
    scrollSize: 0,
    scrollPos: 0,
    trackLen: 0,
    targetLen: 0,
    currentLen: 0,
    offset: 0,
    initialized: false,
    hovered: false,
    dragging: false,
    visible: false,
    hideTimer: null,
  };
}

interface LandmarkLayout {
  landmark: ScrollLandmark;
  y: number;
  elTop: number;
}

export function ScrollOverlay({
  viewportRef,
  axis = "y",
  variant = "default",
  landmarks,
  resolveDragGroup,
  onOverflowChange,
}: ScrollOverlayProps) {
  const systemMode = useSystemScrollbarMode();
  const isTouch = useCoarsePointer();
  const autoHide = systemMode === "when-scrolling" || isTouch;

  const railYRef = useRef<HTMLDivElement | null>(null);
  const trackYRef = useRef<HTMLDivElement | null>(null);
  const thumbYRef = useRef<HTMLDivElement | null>(null);
  const railXRef = useRef<HTMLDivElement | null>(null);
  const trackXRef = useRef<HTMLDivElement | null>(null);
  const thumbXRef = useRef<HTMLDivElement | null>(null);
  const landmarksLaneRef = useRef<HTMLDivElement | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);

  const stateYRef = useRef<AxisState>(createAxisState());
  const stateXRef = useRef<AxisState>(createAxisState());
  const autoHideRef = useRef(autoHide);
  autoHideRef.current = autoHide;
  const onOverflowChangeRef = useRef(onOverflowChange);
  onOverflowChangeRef.current = onOverflowChange;
  const resolveDragGroupRef = useRef(resolveDragGroup);
  resolveDragGroupRef.current = resolveDragGroup;
  const landmarksRef = useRef(landmarks);
  landmarksRef.current = landmarks;

  const [overflowYState, setOverflowYState] = useState(false);
  const [landmarksVisible, setLandmarksVisible] = useState(false);
  const [landmarkLayouts, setLandmarkLayouts] = useState<LandmarkLayout[]>([]);
  const [activeLandmarkId, setActiveLandmarkId] = useState<string | null>(null);
  const [hoveredLandmarkId, setHoveredLandmarkId] = useState<string | null>(null);
  const [pointerLaneY, setPointerLaneY] = useState<number | null>(null);
  const [bubble, setBubble] = useState<{ label: string; y: number; visible: boolean }>({
    label: "",
    y: 0,
    visible: false,
  });

  const landmarksHoverRef = useRef(false);
  const landmarksCloseTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback((state: AxisState) => {
    if (state.hideTimer !== null) {
      window.clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
  }, []);

  const syncRailAttributes = useCallback(
    (ax: ScrollAxis) => {
      const state = ax === "y" ? stateYRef.current : stateXRef.current;
      const rail = ax === "y" ? railYRef.current : railXRef.current;
      if (!rail) return;

      const visible = state.overflow && (!autoHideRef.current || state.visible || state.hovered || state.dragging);
      rail.dataset.overflow = state.overflow ? "true" : "false";
      rail.dataset.visible = visible ? "true" : "false";
      rail.dataset.hovered = state.hovered ? "true" : "false";
      rail.dataset.dragging = state.dragging ? "true" : "false";
      rail.dataset.mode = autoHideRef.current ? "when-scrolling" : "always";

      const bothOverflow = stateYRef.current.overflow && stateXRef.current.overflow;
      rail.dataset.corner = bothOverflow ? "true" : "false";
    },
    [],
  );

  const kickVisibility = useCallback(
    (ax: ScrollAxis) => {
      const state = ax === "y" ? stateYRef.current : stateXRef.current;
      clearHideTimer(state);
      state.visible = true;
      syncRailAttributes(ax);

      if (autoHideRef.current && !state.hovered && !state.dragging) {
        state.hideTimer = window.setTimeout(() => {
          state.hideTimer = null;
          state.visible = false;
          syncRailAttributes(ax);
        }, AUTO_HIDE_DELAY_MS);
      }
    },
    [clearHideTimer, syncRailAttributes],
  );

  const computeLandmarks = useCallback(() => {
    const items = landmarksRef.current;
    const viewport = viewportRef.current;
    const track = trackYRef.current;
    if (!items || items.length === 0 || !viewport || !track) {
      setLandmarkLayouts((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const scrollHeight = viewport.scrollHeight;
    const clientHeight = viewport.clientHeight;
    const trackLen = track.clientHeight;
    if (scrollHeight <= clientHeight + 1 || trackLen <= 0) {
      setLandmarkLayouts((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const next: LandmarkLayout[] = [];
    for (const item of items) {
      const el = item.getElement();
      if (!el) continue;
      const elTop = Math.max(0, getElementOffsetTopWithin(el, viewport));
      const ratio = elTop / Math.max(1, scrollHeight);
      const y = Math.max(4, Math.min(trackLen - 4, ratio * trackLen));
      next.push({ landmark: item, y, elTop });
    }
    setLandmarkLayouts(next);

    const threshold = viewport.scrollTop + clientHeight * 0.3;
    let activeId: string | null = next[0]?.landmark.id ?? null;
    for (const entry of next) {
      if (entry.elTop <= threshold) {
        activeId = entry.landmark.id;
      } else {
        break;
      }
    }
    setActiveLandmarkId(activeId);
  }, [viewportRef]);

  const updateActiveLandmarkFromScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    setLandmarkLayouts((current) => {
      if (current.length === 0) return current;
      const threshold = viewport.scrollTop + viewport.clientHeight * 0.3;
      let activeId: string | null = current[0]?.landmark.id ?? null;
      for (const entry of current) {
        if (entry.elTop <= threshold) {
          activeId = entry.landmark.id;
        } else {
          break;
        }
      }
      setActiveLandmarkId((prev) => (prev === activeId ? prev : activeId));
      return current;
    });
  }, [viewportRef]);

  const updateLandmarksVisibility = useCallback(() => {
    const hasLandmarks = Boolean(landmarksRef.current && landmarksRef.current.length > 0);
    if (!hasLandmarks || isTouch || !stateYRef.current.overflow) {
      setLandmarksVisible(false);
      return;
    }
    const shouldShow =
      stateYRef.current.hovered || stateYRef.current.dragging || landmarksHoverRef.current;

    if (landmarksCloseTimerRef.current !== null) {
      window.clearTimeout(landmarksCloseTimerRef.current);
      landmarksCloseTimerRef.current = null;
    }

    if (shouldShow) {
      computeLandmarks();
      setLandmarksVisible(true);
    } else {
      landmarksCloseTimerRef.current = window.setTimeout(() => {
        landmarksCloseTimerRef.current = null;
        if (!stateYRef.current.hovered && !stateYRef.current.dragging && !landmarksHoverRef.current) {
          setLandmarksVisible(false);
          setHoveredLandmarkId(null);
          setPointerLaneY(null);
        }
      }, 60);
    }
  }, [computeLandmarks, isTouch]);

  // Main measurement + render driver connected to the singleton rAF loop
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const enableY = axis === "y" || axis === "both";
    const enableX = axis === "x" || axis === "both";
    const stateY = stateYRef.current;
    const stateX = stateXRef.current;
    let lastReportedOverflowX = false;
    let lastReportedOverflowY = false;

    const measureAxis = (ax: ScrollAxis) => {
      const st = ax === "y" ? stateY : stateX;
      const track = ax === "y" ? trackYRef.current : trackXRef.current;
      const clientSize = ax === "y" ? viewport.clientHeight : viewport.clientWidth;
      const scrollSize = ax === "y" ? viewport.scrollHeight : viewport.scrollWidth;
      const scrollPos = ax === "y" ? viewport.scrollTop : viewport.scrollLeft;

      st.clientSize = clientSize;
      st.scrollSize = scrollSize;
      st.scrollPos = scrollPos;
      st.overflow = scrollSize > clientSize + 1 && clientSize > 0;
      const trackLen = track
        ? ax === "y"
          ? track.clientHeight
          : track.clientWidth
        : Math.max(0, clientSize - 6);
      st.trackLen = trackLen;
      st.targetLen = st.overflow ? computeThumbTargetLength(clientSize, scrollSize, trackLen) : 0;
    };

    const renderAxis = (ax: ScrollAxis, dtSeconds: number): boolean => {
      const st = ax === "y" ? stateY : stateX;
      const thumb = ax === "y" ? thumbYRef.current : thumbXRef.current;
      syncRailAttributes(ax);

      if (!st.overflow || !thumb) {
        st.initialized = false;
        st.currentLen = 0;
        return false;
      }

      let needsMore = false;
      if (!st.initialized || prefersReducedMotion()) {
        st.currentLen = st.targetLen;
        st.initialized = true;
      } else if (Math.abs(st.targetLen - st.currentLen) >= 0.15) {
        st.currentLen = easeThumbLength(st.currentLen, st.targetLen, dtSeconds);
        if (Math.abs(st.targetLen - st.currentLen) >= 0.15) {
          needsMore = true;
        } else {
          st.currentLen = st.targetLen;
        }
      } else {
        st.currentLen = st.targetLen;
      }

      const maxScroll = Math.max(1, st.scrollSize - st.clientSize);
      const maxOffset = Math.max(0, st.trackLen - st.currentLen);
      const ratio = Math.max(0, Math.min(1, st.scrollPos / maxScroll));
      st.offset = ratio * maxOffset;

      if (ax === "y") {
        thumb.style.height = `${st.currentLen}px`;
        thumb.style.transform = `translate3d(0, ${st.offset}px, 0)`;
      } else {
        thumb.style.width = `${st.currentLen}px`;
        thumb.style.transform = `translate3d(${st.offset}px, 0, 0)`;
      }

      return needsMore;
    };

    const driver: ScrollFrameDriver = {
      measure() {
        if (enableY) measureAxis("y");
        if (enableX) measureAxis("x");
      },
      render(_now, dtSeconds) {
        let more = false;
        if (enableY && renderAxis("y", dtSeconds)) more = true;
        if (enableX && renderAxis("x", dtSeconds)) more = true;

        if (stateX.overflow !== lastReportedOverflowX || stateY.overflow !== lastReportedOverflowY) {
          lastReportedOverflowX = stateX.overflow;
          lastReportedOverflowY = stateY.overflow;
          setOverflowYState(stateY.overflow);
          onOverflowChangeRef.current?.({ x: stateX.overflow, y: stateY.overflow });
          // Re-measure once if corner inset toggled.
          if (enableY && enableX) {
            more = true;
          }
        }
        return more;
      },
    };

    let lastScrollTop = viewport.scrollTop;
    let lastScrollLeft = viewport.scrollLeft;

    const onScroll = () => {
      const nextTop = viewport.scrollTop;
      const nextLeft = viewport.scrollLeft;
      if (enableY && nextTop !== lastScrollTop) {
        lastScrollTop = nextTop;
        kickVisibility("y");
        updateActiveLandmarkFromScroll();
      }
      if (enableX && nextLeft !== lastScrollLeft) {
        lastScrollLeft = nextLeft;
        kickVisibility("x");
      }
      scheduleScrollDriver(driver);
    };

    const onInput = () => {
      scheduleScrollDriver(driver);
    };

    viewport.addEventListener("scroll", onScroll, { passive: true });
    if (viewport.tagName === "TEXTAREA") {
      viewport.addEventListener("input", onInput, { passive: true });
    }

    const resizeObserver = new ResizeObserver(() => {
      scheduleScrollDriver(driver);
      if (landmarksRef.current && landmarksRef.current.length > 0) {
        computeLandmarks();
      }
    });
    resizeObserver.observe(viewport);

    const observedChildren = new Set<Element>();
    const syncObservedChildren = () => {
      for (const el of Array.from(observedChildren)) {
        if (el.parentElement !== viewport) {
          resizeObserver.unobserve(el);
          observedChildren.delete(el);
        }
      }
      for (const child of Array.from(viewport.children)) {
        if (!observedChildren.has(child)) {
          resizeObserver.observe(child);
          observedChildren.add(child);
        }
      }
    };
    syncObservedChildren();

    const mutationObserver = new MutationObserver(() => {
      syncObservedChildren();
      scheduleScrollDriver(driver);
      if (landmarksRef.current && landmarksRef.current.length > 0) {
        computeLandmarks();
      }
    });
    mutationObserver.observe(viewport, { childList: true });

    // Initial layout pass.
    scheduleScrollDriver(driver);

    return () => {
      viewport.removeEventListener("scroll", onScroll);
      viewport.removeEventListener("input", onInput);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      unscheduleScrollDriver(driver);
      clearHideTimer(stateY);
      clearHideTimer(stateX);
      cancelSmoothScroll(viewport);
      if (landmarksCloseTimerRef.current !== null) {
        window.clearTimeout(landmarksCloseTimerRef.current);
        landmarksCloseTimerRef.current = null;
      }
    };
  }, [
    axis,
    clearHideTimer,
    computeLandmarks,
    kickVisibility,
    syncRailAttributes,
    updateActiveLandmarkFromScroll,
    viewportRef,
  ]);

  // Re-sync visibility whenever system scrollbar mode or touch state changes.
  useEffect(() => {
    syncRailAttributes("y");
    syncRailAttributes("x");
  }, [autoHide, syncRailAttributes]);

  // Recompute landmarks when landmark list prop changes.
  useEffect(() => {
    computeLandmarks();
    updateLandmarksVisibility();
  }, [landmarks, overflowYState, computeLandmarks, updateLandmarksVisibility]);

  /* ---------------- Pointer interaction: hover, track page, thumb drag ----- */

  const handleRailPointerEnter = (ax: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const state = ax === "y" ? stateYRef.current : stateXRef.current;
    clearHideTimer(state);
    state.hovered = true;
    state.visible = true;
    syncRailAttributes(ax);
    if (ax === "y") {
      updateLandmarksVisibility();
    }
  };

  const handleRailPointerMove = (ax: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) => {
    if (ax !== "y" || event.pointerType === "touch") return;
    const track = trackYRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    setPointerLaneY(event.clientY - rect.top);
  };

  const handleRailPointerLeave = (ax: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const state = ax === "y" ? stateYRef.current : stateXRef.current;
    state.hovered = false;
    syncRailAttributes(ax);
    if (autoHideRef.current && !state.dragging) {
      clearHideTimer(state);
      state.hideTimer = window.setTimeout(() => {
        state.hideTimer = null;
        if (!state.hovered && !state.dragging) {
          state.visible = false;
          syncRailAttributes(ax);
        }
      }, AUTO_HIDE_DELAY_MS);
    }
    if (ax === "y") {
      updateLandmarksVisibility();
    }
  };

  const handleTrackPointerDown = (ax: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const viewport = viewportRef.current;
    const track = ax === "y" ? trackYRef.current : trackXRef.current;
    const thumb = ax === "y" ? thumbYRef.current : thumbXRef.current;
    if (!viewport || !track || !thumb) return;
    if (event.target === thumb) return;

    event.preventDefault();
    event.stopPropagation();

    const state = ax === "y" ? stateYRef.current : stateXRef.current;
    const trackRect = track.getBoundingClientRect();
    const clickPos =
      ax === "y" ? event.clientY - trackRect.top : event.clientX - trackRect.left;
    const currentPos = ax === "y" ? viewport.scrollTop : viewport.scrollLeft;
    const pageStep = state.clientSize * TRACK_PAGE_RATIO;
    const direction = clickPos < state.offset ? -1 : clickPos > state.offset + state.currentLen ? 1 : 0;
    if (direction === 0) return;

    kickVisibility(ax);
    animateScrollTo(viewport, ax, currentPos + direction * pageStep, TRACK_PAGE_DURATION_MS);
  };

  const updateDragBubble = useCallback(() => {
    const resolver = resolveDragGroupRef.current;
    const viewport = viewportRef.current;
    const st = stateYRef.current;
    if (!resolver || !viewport || !st.dragging) return;
    const centerY = 3 + st.offset + st.currentLen / 2;
    const label = resolver(centerY, viewport);
    if (label) {
      const clampedY = Math.max(22, Math.min(st.clientSize - 22, centerY));
      setBubble({ label, y: clampedY, visible: true });
    } else {
      setBubble((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    }
  }, [viewportRef]);

  const handleThumbPointerDown = (ax: ScrollAxis, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    event.preventDefault();
    event.stopPropagation();

    const state = ax === "y" ? stateYRef.current : stateXRef.current;
    const thumbEl = event.currentTarget;
    cancelSmoothScroll(viewport, ax);
    clearHideTimer(state);

    state.dragging = true;
    state.visible = true;
    syncRailAttributes(ax);
    if (ax === "y") {
      updateLandmarksVisibility();
      updateDragBubble();
    }

    const startPointer = ax === "y" ? event.clientY : event.clientX;
    const startScroll = ax === "y" ? viewport.scrollTop : viewport.scrollLeft;
    const maxScroll = Math.max(0, state.scrollSize - state.clientSize);
    const maxTravel = Math.max(1, state.trackLen - state.currentLen);

    try {
      thumbEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }

    const prevUserSelect = document.documentElement.style.userSelect;
    document.documentElement.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      const currentPointer = ax === "y" ? moveEvent.clientY : moveEvent.clientX;
      const deltaPx = currentPointer - startPointer;
      const nextScroll = Math.max(0, Math.min(maxScroll, startScroll + (deltaPx / maxTravel) * maxScroll));
      if (ax === "y") {
        viewport.scrollTop = nextScroll;
        const freshRatio = maxScroll > 0 ? nextScroll / maxScroll : 0;
        state.offset = freshRatio * maxTravel;
        updateDragBubble();
      } else {
        viewport.scrollLeft = nextScroll;
      }
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      document.documentElement.style.userSelect = prevUserSelect;

      state.dragging = false;
      syncRailAttributes(ax);
      if (ax === "y") {
        setBubble((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        updateLandmarksVisibility();
      }
      if (autoHideRef.current && !state.hovered) {
        clearHideTimer(state);
        state.hideTimer = window.setTimeout(() => {
          state.hideTimer = null;
          if (!state.hovered && !state.dragging) {
            state.visible = false;
            syncRailAttributes(ax);
          }
        }, AUTO_HIDE_DELAY_MS);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onEnd, { passive: true });
    window.addEventListener("pointercancel", onEnd, { passive: true });
  };

  /* ---------------- Hover card clamping for Landmarks (Section 6 & 8) ------ */

  const hoveredEntry = useMemo(
    () => landmarkLayouts.find((entry) => entry.landmark.id === hoveredLandmarkId) ?? null,
    [hoveredLandmarkId, landmarkLayouts],
  );

  const [cardTop, setCardTop] = useState<number>(8);
  useLayoutEffect(() => {
    if (!hoveredEntry || !viewportRef.current) return;
    const vh = viewportRef.current.clientHeight;
    const cardH = hoverCardRef.current?.offsetHeight ?? 96;
    const idealTop = 3 + hoveredEntry.y - cardH / 2;
    const clamped = Math.max(8, Math.min(Math.max(8, vh - cardH - 8), idealTop));
    setCardTop(clamped);
  }, [hoveredEntry, viewportRef]);

  const enableY = axis === "y" || axis === "both";
  const enableX = axis === "x" || axis === "both";

  return (
    <>
      {enableY ? (
        <div
          ref={railYRef}
          aria-hidden="true"
          className="sb-rail"
          data-axis="y"
          data-variant={variant}
          data-touch={isTouch ? "true" : "false"}
          data-overflow="false"
          data-visible="false"
          data-mode={autoHide ? "when-scrolling" : "always"}
          onPointerEnter={(e) => handleRailPointerEnter("y", e)}
          onPointerMove={(e) => handleRailPointerMove("y", e)}
          onPointerLeave={(e) => handleRailPointerLeave("y", e)}
          onPointerDown={(e) => handleTrackPointerDown("y", e)}
        >
          <div ref={trackYRef} className="sb-track">
            <div
              ref={thumbYRef}
              className="sb-thumb"
              onPointerDown={(e) => handleThumbPointerDown("y", e)}
            />
          </div>
        </div>
      ) : null}

      {enableX ? (
        <div
          ref={railXRef}
          aria-hidden="true"
          className="sb-rail"
          data-axis="x"
          data-variant={variant}
          data-touch={isTouch ? "true" : "false"}
          data-overflow="false"
          data-visible="false"
          data-mode={autoHide ? "when-scrolling" : "always"}
          onPointerEnter={(e) => handleRailPointerEnter("x", e)}
          onPointerLeave={(e) => handleRailPointerLeave("x", e)}
          onPointerDown={(e) => handleTrackPointerDown("x", e)}
        >
          <div ref={trackXRef} className="sb-track">
            <div
              ref={thumbXRef}
              className="sb-thumb"
              onPointerDown={(e) => handleThumbPointerDown("x", e)}
            />
          </div>
        </div>
      ) : null}

      {/* Section 6: Landmarks along vertical track */}
      {enableY && !isTouch && landmarkLayouts.length > 0 && overflowYState ? (
        <div
          ref={landmarksLaneRef}
          aria-hidden="true"
          className="sb-landmarks"
          data-visible={landmarksVisible ? "true" : "false"}
          onPointerEnter={() => {
            landmarksHoverRef.current = true;
            updateLandmarksVisibility();
          }}
          onPointerMove={(event) => {
            const lane = landmarksLaneRef.current;
            if (!lane) return;
            const rect = lane.getBoundingClientRect();
            setPointerLaneY(event.clientY - rect.top);
          }}
          onPointerLeave={() => {
            landmarksHoverRef.current = false;
            setHoveredLandmarkId(null);
            setPointerLaneY(null);
            updateLandmarksVisibility();
          }}
        >
          {landmarkLayouts.map((entry, index) => {
            const k =
              pointerLaneY === null
                ? 0
                : Math.max(0, 1 - Math.abs(pointerLaneY - entry.y) / 100);
            const width = pointerLaneY === null ? 8 : 6 + 20 * Math.pow(k, 1.6);
            const isActive = entry.landmark.id === activeLandmarkId;
            const isHovered = entry.landmark.id === hoveredLandmarkId;
            return (
              <div
                key={entry.landmark.id}
                className="sb-landmark-hit"
                data-active={isActive ? "true" : "false"}
                data-hovered={isHovered ? "true" : "false"}
                style={{
                  top: `${entry.y}px`,
                  transitionDelay: landmarksVisible ? `${Math.min(index, 14) * 30}ms` : "0ms",
                }}
                onPointerEnter={() => setHoveredLandmarkId(entry.landmark.id)}
                onPointerLeave={() =>
                  setHoveredLandmarkId((prev) => (prev === entry.landmark.id ? null : prev))
                }
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const viewport = viewportRef.current;
                  const targetEl = entry.landmark.getElement();
                  if (!viewport || !targetEl) return;
                  const freshTop = getElementOffsetTopWithin(targetEl, viewport);
                  animateScrollTo(
                    viewport,
                    "y",
                    Math.max(0, freshTop - LANDMARK_SCROLL_OFFSET_PX),
                    LANDMARK_SCROLL_DURATION_MS,
                  );
                }}
              >
                <span className="sb-landmark-tick" style={{ width: `${width}px` }} />
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Section 6 & 8: Hover card beside the track */}
      {enableY && !isTouch && landmarksVisible && hoveredEntry ? (
        <div
          ref={hoverCardRef}
          aria-hidden="true"
          className="sb-hover-card"
          style={{ top: `${cardTop}px` }}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-[13px] font-semibold leading-snug text-foreground line-clamp-1">
              {hoveredEntry.landmark.title}
            </p>
            {hoveredEntry.landmark.tag ? (
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {hoveredEntry.landmark.tag}
              </span>
            ) : null}
          </div>
          {hoveredEntry.landmark.preview ? (
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground line-clamp-2">
              {hoveredEntry.landmark.preview}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Section 7: Position bubble while dragging a grouped list */}
      {enableY && bubble.label ? (
        <div
          aria-hidden="true"
          className="sb-bubble"
          data-visible={bubble.visible ? "true" : "false"}
          style={{ top: `${bubble.y}px`, transform: "translateY(-50%)" }}
        >
          {bubble.label}
        </div>
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* ScrollArea: shared container component                                      */
/* -------------------------------------------------------------------------- */

export interface ScrollAreaProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children: ReactNode;
  axis?: "y" | "x" | "both";
  variant?: "default" | "menu";
  viewportClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
  viewportProps?: Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">;
  landmarks?: ScrollLandmark[];
  resolveDragGroup?: DragGroupResolver;
  /** When true, exposes MainScrollContext so descendant views can attach landmarks / drag groups. */
  provideMainContext?: boolean;
}

export function ScrollArea({
  children,
  className,
  axis = "y",
  variant = "default",
  viewportClassName,
  viewportRef,
  viewportProps,
  landmarks,
  resolveDragGroup,
  provideMainContext = false,
  ...rest
}: ScrollAreaProps) {
  const internalViewportRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ x: false, y: false });
  const [contextExtras, setContextExtras] = useState<ScrollExtras | null>(null);

  const mergedViewportRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalViewportRef.current = node;
      assignRef(viewportRef, node);
    },
    [viewportRef],
  );

  const overflowClass =
    axis === "both"
      ? "overflow-auto"
      : axis === "x"
        ? "overflow-x-auto overflow-y-hidden"
        : "overflow-x-hidden overflow-y-auto";

  const effectiveLandmarks = landmarks ?? contextExtras?.landmarks;
  const effectiveDragGroup = resolveDragGroup ?? contextExtras?.resolveDragGroup;

  const contextValue = useMemo<MainScrollContextValue>(
    () => ({ setExtras: setContextExtras }),
    [],
  );

  const content = (
    <div
      className={cn("sb-root flex flex-col", className)}
      data-variant={variant}
      data-overflow-y={overflow.y ? "true" : "false"}
      data-overflow-x={overflow.x ? "true" : "false"}
      {...rest}
    >
      <div
        ref={mergedViewportRef}
        {...viewportProps}
        className={cn("sb-viewport min-h-0 flex-1 rounded-[inherit]", overflowClass, viewportClassName)}
      >
        {children}
      </div>
      <ScrollOverlay
        viewportRef={internalViewportRef}
        axis={axis}
        variant={variant}
        landmarks={effectiveLandmarks}
        resolveDragGroup={effectiveDragGroup}
        onOverflowChange={setOverflow}
      />
    </div>
  );

  if (provideMainContext) {
    return <MainScrollContext.Provider value={contextValue}>{content}</MainScrollContext.Provider>;
  }
  return content;
}

/* -------------------------------------------------------------------------- */
/* Section 4: StickyHorizontalScroll for wide tables & blocks                  */
/* -------------------------------------------------------------------------- */

export interface StickyHorizontalScrollProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children: ReactNode;
  viewportClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
}

export function StickyHorizontalScroll({
  children,
  className,
  viewportClassName,
  viewportRef,
  ...rest
}: StickyHorizontalScrollProps) {
  const systemMode = useSystemScrollbarMode();
  const isTouch = useCoarsePointer();
  const autoHide = systemMode === "when-scrolling" || isTouch;

  const blockRef = useRef<HTMLDivElement | null>(null);
  const internalViewportRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef<AxisState & { stuck: boolean }>({
    ...createAxisState(),
    stuck: false,
  });
  const autoHideRef = useRef(autoHide);
  autoHideRef.current = autoHide;

  const mergedViewportRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalViewportRef.current = node;
      assignRef(viewportRef, node);
    },
    [viewportRef],
  );

  const clearHideTimer = useCallback(() => {
    const st = stateRef.current;
    if (st.hideTimer !== null) {
      window.clearTimeout(st.hideTimer);
      st.hideTimer = null;
    }
  }, []);

  const syncRailAttributes = useCallback(() => {
    const st = stateRef.current;
    const rail = railRef.current;
    if (!rail) return;
    const visible = st.overflow && (!autoHideRef.current || st.visible || st.hovered || st.dragging);
    rail.dataset.overflow = st.overflow ? "true" : "false";
    rail.dataset.visible = visible ? "true" : "false";
    rail.dataset.hovered = st.hovered ? "true" : "false";
    rail.dataset.dragging = st.dragging ? "true" : "false";
    rail.dataset.stuck = st.stuck ? "true" : "false";
    rail.dataset.mode = autoHideRef.current ? "when-scrolling" : "always";
  }, []);

  const kickVisibility = useCallback(() => {
    const st = stateRef.current;
    clearHideTimer();
    st.visible = true;
    syncRailAttributes();
    if (autoHideRef.current && !st.hovered && !st.dragging) {
      st.hideTimer = window.setTimeout(() => {
        st.hideTimer = null;
        st.visible = false;
        syncRailAttributes();
      }, AUTO_HIDE_DELAY_MS);
    }
  }, [clearHideTimer, syncRailAttributes]);

  useEffect(() => {
    const viewport = internalViewportRef.current;
    const block = blockRef.current;
    if (!viewport || !block) return;

    const st = stateRef.current;

    const driver: ScrollFrameDriver = {
      measure() {
        const track = trackRef.current;
        const rail = railRef.current;
        st.clientSize = viewport.clientWidth;
        st.scrollSize = viewport.scrollWidth;
        st.scrollPos = viewport.scrollLeft;
        st.overflow = st.scrollSize > st.clientSize + 1 && st.clientSize > 0;
        st.trackLen = track ? track.clientWidth : Math.max(0, st.clientSize - 6);
        st.targetLen = st.overflow
          ? computeThumbTargetLength(st.clientSize, st.scrollSize, st.trackLen)
          : 0;
        if (st.overflow && rail) {
          const blockRect = block.getBoundingClientRect();
          const railRect = rail.getBoundingClientRect();
          st.stuck = blockRect.bottom - railRect.bottom > 4;
        } else {
          st.stuck = false;
        }
      },
      render(_now, dtSeconds) {
        const thumb = thumbRef.current;
        syncRailAttributes();
        if (!st.overflow || !thumb) {
          st.initialized = false;
          st.currentLen = 0;
          return false;
        }

        let needsMore = false;
        if (!st.initialized || prefersReducedMotion()) {
          st.currentLen = st.targetLen;
          st.initialized = true;
        } else if (Math.abs(st.targetLen - st.currentLen) >= 0.15) {
          st.currentLen = easeThumbLength(st.currentLen, st.targetLen, dtSeconds);
          if (Math.abs(st.targetLen - st.currentLen) >= 0.15) {
            needsMore = true;
          } else {
            st.currentLen = st.targetLen;
          }
        } else {
          st.currentLen = st.targetLen;
        }

        const maxScroll = Math.max(1, st.scrollSize - st.clientSize);
        const maxOffset = Math.max(0, st.trackLen - st.currentLen);
        const ratio = Math.max(0, Math.min(1, st.scrollPos / maxScroll));
        st.offset = ratio * maxOffset;
        thumb.style.width = `${st.currentLen}px`;
        thumb.style.transform = `translate3d(${st.offset}px, 0, 0)`;
        return needsMore;
      },
    };

    const onHorizontalScroll = () => {
      kickVisibility();
      scheduleScrollDriver(driver);
    };

    const onVerticalScroll = () => {
      scheduleScrollDriver(driver);
    };

    viewport.addEventListener("scroll", onHorizontalScroll, { passive: true });
    const verticalAncestor = findVerticalScrollAncestor(block);
    const verticalTarget: HTMLElement | Window = verticalAncestor ?? window;
    verticalTarget.addEventListener("scroll", onVerticalScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => {
      scheduleScrollDriver(driver);
    });
    resizeObserver.observe(viewport);
    resizeObserver.observe(block);
    const observedChildren = new Set<Element>();
    const syncChildren = () => {
      for (const el of Array.from(observedChildren)) {
        if (el.parentElement !== viewport) {
          resizeObserver.unobserve(el);
          observedChildren.delete(el);
        }
      }
      for (const child of Array.from(viewport.children)) {
        if (!observedChildren.has(child)) {
          resizeObserver.observe(child);
          observedChildren.add(child);
        }
      }
    };
    syncChildren();

    const mutationObserver = new MutationObserver(() => {
      syncChildren();
      scheduleScrollDriver(driver);
    });
    mutationObserver.observe(viewport, { childList: true });

    scheduleScrollDriver(driver);

    return () => {
      viewport.removeEventListener("scroll", onHorizontalScroll);
      verticalTarget.removeEventListener("scroll", onVerticalScroll);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      unscheduleScrollDriver(driver);
      clearHideTimer();
      cancelSmoothScroll(viewport, "x");
    };
  }, [clearHideTimer, kickVisibility, syncRailAttributes]);

  useEffect(() => {
    syncRailAttributes();
  }, [autoHide, syncRailAttributes]);

  const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    clearHideTimer();
    stateRef.current.hovered = true;
    stateRef.current.visible = true;
    syncRailAttributes();
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const st = stateRef.current;
    st.hovered = false;
    syncRailAttributes();
    if (autoHideRef.current && !st.dragging) {
      clearHideTimer();
      st.hideTimer = window.setTimeout(() => {
        st.hideTimer = null;
        if (!st.hovered && !st.dragging) {
          st.visible = false;
          syncRailAttributes();
        }
      }, AUTO_HIDE_DELAY_MS);
    }
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const viewport = internalViewportRef.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!viewport || !track || !thumb || event.target === thumb) return;

    event.preventDefault();
    event.stopPropagation();

    const st = stateRef.current;
    const clickX = event.clientX - track.getBoundingClientRect().left;
    const step = st.clientSize * TRACK_PAGE_RATIO;
    const dir = clickX < st.offset ? -1 : clickX > st.offset + st.currentLen ? 1 : 0;
    if (dir === 0) return;

    kickVisibility();
    animateScrollTo(viewport, "x", viewport.scrollLeft + dir * step, TRACK_PAGE_DURATION_MS);
  };

  const handleThumbPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const viewport = internalViewportRef.current;
    if (!viewport) return;

    event.preventDefault();
    event.stopPropagation();

    const st = stateRef.current;
    const thumbEl = event.currentTarget;
    cancelSmoothScroll(viewport, "x");
    clearHideTimer();
    st.dragging = true;
    st.visible = true;
    syncRailAttributes();

    const startX = event.clientX;
    const startScroll = viewport.scrollLeft;
    const maxScroll = Math.max(0, st.scrollSize - st.clientSize);
    const maxTravel = Math.max(1, st.trackLen - st.currentLen);

    try {
      thumbEl.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture.
    }

    const prevUserSelect = document.documentElement.style.userSelect;
    document.documentElement.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      const deltaPx = moveEvent.clientX - startX;
      viewport.scrollLeft = Math.max(
        0,
        Math.min(maxScroll, startScroll + (deltaPx / maxTravel) * maxScroll),
      );
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      document.documentElement.style.userSelect = prevUserSelect;

      st.dragging = false;
      syncRailAttributes();
      if (autoHideRef.current && !st.hovered) {
        clearHideTimer();
        st.hideTimer = window.setTimeout(() => {
          st.hideTimer = null;
          if (!st.hovered && !st.dragging) {
            st.visible = false;
            syncRailAttributes();
          }
        }, AUTO_HIDE_DELAY_MS);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onEnd, { passive: true });
    window.addEventListener("pointercancel", onEnd, { passive: true });
  };

  return (
    <div ref={blockRef} className={cn("relative", className)} {...rest}>
      <div
        ref={mergedViewportRef}
        className={cn("sb-viewport overflow-x-auto overflow-y-hidden rounded-[inherit]", viewportClassName)}
      >
        {children}
      </div>
      <div
        ref={railRef}
        aria-hidden="true"
        className="sb-sticky-rail"
        data-touch={isTouch ? "true" : "false"}
        data-overflow="false"
        data-visible="false"
        data-stuck="false"
        data-mode={autoHide ? "when-scrolling" : "always"}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handleTrackPointerDown}
      >
        <div ref={trackRef} className="sb-track">
          <div
            ref={thumbRef}
            className="sb-thumb"
            onPointerDown={handleThumbPointerDown}
          />
        </div>
      </div>
    </div>
  );
}
