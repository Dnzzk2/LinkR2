import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clipboard,
  CloudUpload,
  Download,
  FolderOpen,
  Globe,
  Info,
  Link as LinkIcon,
  PanelRight,
  Scan,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { FileTypeIcon } from "@/components/FileTypeIcon";
import { MiddleTruncate } from "@/components/MiddleTruncate";
import { useStagePreview } from "@/components/StagePreviewContext";
import {
  DOCK_BAR_CLASS,
  DOCK_ITEM_CLASS,
  GLASS_INSET,
  InfoRow,
  PRIMARY_ACTION_BTN,
} from "@/components/inspector/inspectorShared";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { extensionOf, formatBytes, formatDate } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import {
  IMAGE_VIEWER_PADDING,
  IMAGE_VIEWER_ZOOM_STEP,
  actualImageSizeZoom,
  fitImageView,
  imageViewMetrics,
  imageViewForViewport,
  panImageView,
  secondaryImageZoom,
  zoomImageViewAt,
  type ImageViewSize,
  type ImageViewState,
  type PreparedImage,
} from "@/lib/imageViewer";
import { prefersReducedMotion } from "@/lib/motion";
import { buildPublicUrl, parentOf } from "@/lib/paths";
import {
  computeHeroFlightKeyframes,
  computeViewerTargetRect,
  findPreviewAnchor,
  type HeroFlightKeyframes,
  type PreviewAnchor,
  type PreviewRect,
} from "@/lib/previewTransition";
import { cn } from "@/lib/utils";
import type { FileEntry } from "@/types";
import type { LocalPreviewActions } from "./types";

type ImageViewerProps = {
  file: FileEntry;
  src?: string;
  error: string | null;
  onRetry: () => void;
  isLocal: boolean;
  localActions?: LocalPreviewActions;
  publicBaseUrl?: string;
  hasGallery: boolean;
  currentIndex: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
  onDownload?: () => void;
  onOpenInspector?: () => void;
  onCopyPublicUrl?: () => void;
};

type ViewerPhase = "opening" | "open" | "closing";

type HeroFlightState = {
  mode: "opening" | "closing";
  rect: PreviewRect;
  right: number;
  top: number;
  keyframes: HeroFlightKeyframes;
  anchor: HTMLImageElement;
};

const ALPHA_IMAGE_EXTENSIONS = new Set([
  "PNG",
  "WEBP",
  "SVG",
  "GIF",
  "AVIF",
  "ICO",
  "BMP",
]);

const OPEN_FLIGHT_MS = 240;
const CLOSE_FLIGHT_MS = 280;
const FALLBACK_CLOSE_MS = 180;
const FLIGHT_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

const FOCUS_VISIBLE =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

const HEADER_PILL_BASE =
  "glass-pill inline-flex h-8 min-w-0 max-w-full items-center rounded-lg text-xs font-medium text-foreground";

const HEADER_ICON_PILL = cn(
  "glass-pill inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-[color,background-color,transform] duration-150 hover:text-foreground active:scale-[0.97]",
  "disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none motion-reduce:active:scale-100",
  FOCUS_VISIBLE,
);

const HEADER_ACTION_PILL = cn(
  "glass-pill inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-[color,background-color,transform] duration-150 hover:text-foreground active:scale-[0.97]",
  "disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none motion-reduce:active:scale-100",
  FOCUS_VISIBLE,
);

const ZOOM_PILL_BUTTON = cn(
  "inline-flex h-7 cursor-pointer items-center justify-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-muted-foreground",
  "transition-[background-color,color,box-shadow,transform] duration-150 hover:text-foreground active:scale-[0.97]",
  "disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none motion-reduce:active:scale-100",
  FOCUS_VISIBLE,
);

const ZOOM_PILL_ACTIVE =
  "bg-black/[0.07] text-foreground dark:bg-white/[0.12] dark:text-white";

const NAV_BUTTON = cn(
  "glass-pill absolute top-1/2 z-20 inline-flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-muted-foreground",
  "opacity-70 transition-[background-color,color,opacity,transform] duration-150 hover:text-foreground hover:opacity-100 active:scale-95",
  "motion-reduce:transition-none motion-reduce:active:scale-100",
  FOCUS_VISIBLE,
);

const KBD_CLASS =
  "rounded-[5px] bg-black/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground dark:bg-white/10";

function isViewerControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(
      target.closest(
        "button, a, input, textarea, select, [contenteditable='true'], [data-viewer-control]",
      ),
    )
  );
}

function anchorInStage(
  element: HTMLElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  return {
    x: (Number.isFinite(clientX) ? clientX : centerX) - centerX,
    y: (Number.isFinite(clientY) ? clientY : centerY) - centerY,
  };
}

function detectNavDirection(
  prev: number,
  next: number,
  count: number,
): -1 | 0 | 1 {
  if (prev === next || prev < 0 || next < 0) return 0;
  if (count > 2 && prev === count - 1 && next === 0) return 1;
  if (count > 2 && prev === 0 && next === count - 1) return -1;
  return next > prev ? 1 : -1;
}

type PreviewFrame = {
  props: ImageViewerProps;
  image: HTMLImageElement | null;
  natural: ImageViewSize | null;
  attempt: number;
};

/** Decode offscreen. Keep the list (or the last complete frame and its
 * actions) intact until the new image and its metadata can appear together. */
export function ImageViewer(props: ImageViewerProps) {
  const { src, file, error, localActions, onClose } = props;
  const warmup = localActions?.imageWarmup;
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const closingRef = useRef(false);
  const pendingRef = useRef<PreparedImage | null>(null);
  const current =
    frame?.props.file.key === file.key &&
    frame.props.src === src &&
    frame.props.error === error &&
    frame.attempt === attempt;

  const present = useEffectEvent((image: HTMLImageElement | null) => {
    if (closingRef.current) return;
    pendingRef.current = null;
    setFrame({
      props,
      attempt,
      image,
      natural: image ? { width: image.naturalWidth, height: image.naturalHeight } : null,
    });
  });

  useLayoutEffect(() => {
    if (closingRef.current) return;
    if (current || !src) pendingRef.current = null;
    if (current) return;
    if (error) return present(null);
    if (!src) return;

    // Reuse both the original and its decode promise, including when a
    // double-click lands while the first click is still preparing the file.
    if (pendingRef.current?.src !== src) {
      const prepared: PreparedImage = warmup?.take(src) ?? { src, image: new Image() };
      prepared.image.fetchPriority = "high";
      if (!prepared.image.hasAttribute("src")) prepared.image.src = src;
      if (extensionOf(file.name).toUpperCase() !== "SVG") {
        prepared.decoded ??= prepared.image.decode?.();
      } else {
        prepared.decoded = undefined;
      }
      pendingRef.current = prepared;
    }
    const { image, decoded: ready } = pendingRef.current;
    let cancelled = false;
    const failed = () => {
      if (!cancelled) present(null);
    };
    const decoded = () => {
      if (!cancelled) present(image.naturalWidth && image.naturalHeight ? image : null);
    };
    if (ready) {
      void ready.then(decoded, failed);
    } else if (image.complete) {
      decoded();
    } else {
      image.addEventListener("load", decoded);
      image.addEventListener("error", failed);
    }
    return () => {
      cancelled = true;
      image.removeEventListener("load", decoded);
      image.removeEventListener("error", failed);
    };
  }, [current, src, file.key, file.name, error, attempt, warmup]);

  // Before the first frame the workspace stays interactive. A new click or
  // Escape cancels the pending open instead of letting it appear later.
  useLayoutEffect(() => {
    if (frame) return;
    const cancel = () => {
      closingRef.current = true;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== " ") return;
      event.preventDefault();
      cancel();
    };
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [frame, onClose]);

  if (!frame) return null;
  return (
    <ImagePreviewStage
      {...(current ? props : frame.props)}
      image={frame.image}
      natural={frame.natural}
      closingRef={closingRef}
      onNext={props.onNext}
      onPrevious={props.onPrevious}
      onClose={onClose}
      onRetry={() => {
        if (!current) return;
        setAttempt((value) => value + 1);
        props.onRetry();
      }}
    />
  );
}

function ImagePreviewStage({
  image,
  natural,
  closingRef,
  file,
  error,
  onRetry,
  isLocal,
  localActions,
  publicBaseUrl,
  hasGallery,
  currentIndex,
  total,
  onPrevious,
  onNext,
  onClose,
  onDownload,
  onOpenInspector,
  onCopyPublicUrl,
}: ImageViewerProps & {
  image: HTMLImageElement | null;
  natural: ImageViewSize | null;
  closingRef: React.RefObject<boolean>;
}) {
  const { t } = useI18n();
  const { stageHostEl, setImageViewerActive } = useStagePreview();

  const viewerRootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const infoRef = useRef<HTMLElement>(null);
  const imageFrameRef = useRef<HTMLDivElement>(null);
  const imageSlotRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const hiddenAnchorElRef = useRef<HTMLImageElement | null>(null);
  const activeAnimRef = useRef<Animation | null>(null);
  const flightTimerRef = useRef<number | null>(null);
  const smoothZoomTimerRef = useRef<number | null>(null);
  const stageActiveRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const inspectAfterCloseRef = useRef<(() => void) | null>(null);
  const viewRef = useRef<ImageViewState>(fitImageView());

  onCloseRef.current = onClose;
  const [openingAnchor] = useState(() => findPreviewAnchor(file.key));
  const [phase, setPhase] = useState<ViewerPhase>("opening");
  const [heroFlight, setHeroFlight] = useState<HeroFlightState | null>(null);
  const [stage, setStage] = useState<ImageViewSize | null>(null);
  const [requestedView, setRequestedView] = useState<{
    view: ImageViewState;
    sourceFit: number | null;
  }>(() => ({ view: fitImageView(), sourceFit: null }));
  const metrics = useMemo(
    () => !heroFlight ? imageViewMetrics(natural, stage) : null,
    [natural, stage, heroFlight],
  );
  const view = metrics
    ? imageViewForViewport(requestedView.view, requestedView.sourceFit, metrics)
    : requestedView.view;
  const setView = useCallback((action: React.SetStateAction<ImageViewState>, mode?: "actual") => {
    if (!metrics) return;
    setRequestedView((previous) => {
      const current = imageViewForViewport(previous.view, previous.sourceFit, metrics);
      const next = typeof action === "function" ? action(current) : action;
      if (next === current) return previous;
      return { view: next, sourceFit: mode === "actual" || next.zoom > 1 ? metrics.fitScale : null };
    });
  }, [metrics]);
  const [infoRequested, setInfoRequested] = useState(true);
  // An early I keypress must not move the target while the hero is flying.
  const showInfo = heroFlight?.mode === "opening" || infoRequested;
  const [closingInfoWidth, setClosingInfoWidth] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const [smoothZoom, setSmoothZoom] = useState(false);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(
    null,
  );

  viewRef.current = view;

  const revealHiddenAnchor = useCallback(() => {
    const el = hiddenAnchorElRef.current;
    if (!el) return;
    hiddenAnchorElRef.current = null;
    // Restore opacity instantaneously without triggering the thumbnail's
    // mount fade-in transition (`transition-[opacity,transform] duration-300`),
    // which otherwise leaves a blank hole right after the hero lands on close.
    const prevTransition = el.style.transition;
    el.style.transition = "none";
    delete el.dataset.previewHidden;
    void el.offsetWidth;
    el.style.transition = prevTransition;
  }, []);

  const clearFlightTimers = useCallback((cancelAnimation = true) => {
    if (cancelAnimation && activeAnimRef.current) {
      try {
        activeAnimRef.current.cancel();
      } catch {
        // Ignore already-canceled animations.
      }
      activeAnimRef.current = null;
    }
    if (flightTimerRef.current !== null) {
      window.clearTimeout(flightTimerRef.current);
      flightTimerRef.current = null;
    }
  }, []);

  const restoreFocus = useCallback(() => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        // Focus target may no longer accept focus.
      }
    }
  }, []);

  const finishClose = useCallback(() => {
    const inspect = inspectAfterCloseRef.current;
    inspectAfterCloseRef.current = null;
    restoreFocus();
    (inspect ?? onCloseRef.current)();
  }, [restoreFocus]);

  const clearSmoothZoom = useCallback(() => {
    if (smoothZoomTimerRef.current !== null) {
      window.clearTimeout(smoothZoomTimerRef.current);
      smoothZoomTimerRef.current = null;
    }
    setSmoothZoom(false);
  }, []);

  const triggerSmoothZoom = useCallback(() => {
    if (smoothZoomTimerRef.current !== null) {
      window.clearTimeout(smoothZoomTimerRef.current);
    }
    setSmoothZoom(true);
    smoothZoomTimerRef.current = window.setTimeout(() => {
      smoothZoomTimerRef.current = null;
      setSmoothZoom(false);
    }, 240);
  }, []);

  const [lastImage, setLastImage] = useState(image);
  const [lastFileKey, setLastFileKey] = useState(file.key);
  const [lastIndex, setLastIndex] = useState(currentIndex);
  const [navDirection, setNavDirection] = useState<-1 | 0 | 1>(0);

  if (image !== lastImage || file.key !== lastFileKey) {
    const switchedFile = file.key !== lastFileKey;
    if (switchedFile) {
      setNavDirection(detectNavDirection(lastIndex, currentIndex, total));
    }
    setLastIndex(currentIndex);
    setLastFileKey(file.key);
    setLastImage(image);
    setRequestedView({ view: fitImageView(), sourceFit: null });
    if (phase === "opening" && (switchedFile || heroFlight)) {
      setHeroFlight(null);
      setPhase("open");
    }
    setDragging(false);
    setSmoothZoom(false);
  } else if (currentIndex !== lastIndex) {
    setLastIndex(currentIndex);
  }

  useEffect(() => {
    if (smoothZoomTimerRef.current !== null) {
      window.clearTimeout(smoothZoomTimerRef.current);
      smoothZoomTimerRef.current = null;
    }
  }, [image]);

  useLayoutEffect(() => {
    closingRef.current = false;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    setImageViewerActive(true);
    stageActiveRef.current = true;
    viewerRootRef.current?.focus({ preventScroll: true });

    return () => {
      clearFlightTimers(true);
      revealHiddenAnchor();
      if (smoothZoomTimerRef.current !== null) {
        window.clearTimeout(smoothZoomTimerRef.current);
        smoothZoomTimerRef.current = null;
      }
      if (stageActiveRef.current) {
        stageActiveRef.current = false;
        setImageViewerActive(false);
      }
      restoreFocus();
    };
  }, [
    setImageViewerActive,
    clearFlightTimers,
    revealHiddenAnchor,
    restoreFocus,
  ]);

  // The right edge stays fixed while the sidebar recedes. Position the
  // original relative to it so the stage resize cannot stretch the flight.
  const startFlight = useCallback((
    mode: HeroFlightState["mode"],
    rect: PreviewRect,
    anchor: PreviewAnchor,
  ) => {
    const bounds = stageRef.current!.getBoundingClientRect();
    setHeroFlight({
      anchor: anchor.element,
      mode,
      rect,
      right: bounds.right - rect.left - rect.width,
      top: rect.top - bounds.top,
      keyframes: computeHeroFlightKeyframes(
        rect, anchor.rect, anchor.borderRadius, anchor.objectFit, anchor.objectPositionTop,
      ),
    });
  }, []);

  useLayoutEffect(() => {
    if (phase !== "opening" || heroFlight || closingRef.current) return;
    if (!natural || !stageRef.current) return;
    if (openingAnchor && openingAnchor.key === file.key && !prefersReducedMotion()
      && typeof Element.prototype.animate === "function") {
      const margin = stageHostEl ? Number.parseFloat(getComputedStyle(stageHostEl).marginLeft) : 0;
      const rect = computeViewerTargetRect(
        stageRef.current.getBoundingClientRect(), natural, margin || 0,
      );
      if (rect) {
        startFlight("opening", rect, openingAnchor);
        return;
      }
    }
    setPhase("open");
  }, [phase, heroFlight, natural, openingAnchor, file.key, stageHostEl, startFlight]);

  useLayoutEffect(() => {
    if (!heroFlight) return;
    const node = imageFrameRef.current;
    heroFlight.anchor.dataset.previewHidden = "true";
    hiddenAnchorElRef.current = heroFlight.anchor;
    const isOpening = heroFlight.mode === "opening";
    const duration = isOpening ? OPEN_FLIGHT_MS : CLOSE_FLIGHT_MS;
    let finished = false;

    const from = isOpening
      ? {
          transform: heroFlight.keyframes.cardTransform,
          clipPath: heroFlight.keyframes.cardClipPath,
        }
      : {
          transform: heroFlight.keyframes.fullTransform,
          clipPath: heroFlight.keyframes.fullClipPath,
        };
    const to = isOpening
      ? {
          transform: heroFlight.keyframes.fullTransform,
          clipPath: heroFlight.keyframes.fullClipPath,
        }
      : {
          transform: heroFlight.keyframes.cardTransform,
          clipPath: heroFlight.keyframes.cardClipPath,
        };

    const complete = () => {
      if (finished) return;
      finished = true;
      clearFlightTimers(false);
      activeAnimRef.current = null;
      revealHiddenAnchor();
      if (isOpening) {
        setHeroFlight(null);
        setPhase("open");
      } else {
        finishClose();
      }
    };

    if (!node || typeof node.animate !== "function") {
      complete();
      return;
    }

    const anim = node.animate([from, to], {
      duration,
      easing: FLIGHT_EASING,
      fill: "both",
    });
    activeAnimRef.current = anim;
    anim.onfinish = complete;
    flightTimerRef.current = window.setTimeout(complete, duration + 80);

    return () => {
      // Release fill:both before this same element becomes interactive.
      finished = true;
      anim.onfinish = null;
      anim.cancel();
      clearFlightTimers(false);
      revealHiddenAnchor();
    };
  }, [heroFlight, clearFlightTimers, revealHiddenAnchor, finishClose]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const rect = imageFrameRef.current?.getBoundingClientRect();
    // A mid-toggle close must keep the flight's right-hand origin fixed.
    setClosingInfoWidth(infoRef.current?.getBoundingClientRect().width);
    const anchor = findPreviewAnchor(file.key);
    clearFlightTimers();
    clearSmoothZoom();

    // Start B2 reverse expansion immediately so sidebar glides back in sync.
    if (stageActiveRef.current) {
      stageActiveRef.current = false;
      setImageViewerActive(false);
    }
    setPhase("closing");

    if (natural && anchor && rect && rect.width > 1 && rect.height > 1 &&
        !prefersReducedMotion() && typeof Element.prototype.animate === "function") {
      startFlight("closing", rect, anchor);
      return;
    }

    revealHiddenAnchor();
    setHeroFlight(null);
    const delay = prefersReducedMotion() ? 0 : FALLBACK_CLOSE_MS;
    flightTimerRef.current = window.setTimeout(() => {
      flightTimerRef.current = null;
      finishClose();
    }, delay);
  }, [file.key, natural, startFlight, clearFlightTimers, clearSmoothZoom,
    revealHiddenAnchor, finishClose, setImageViewerActive]);

  function inspectImage() {
    if (closingRef.current || !onOpenInspector) return;
    // Keep the landing thumbnail still until the reverse flight has completed.
    inspectAfterCloseRef.current = onOpenInspector;
    requestClose();
  }

  const publicUrl = publicBaseUrl
    ? buildPublicUrl(publicBaseUrl, file.key)
    : null;
  const viewerError =
    error ?? (!image ? t("图片加载失败，可能文件已损坏或格式不受支持。") : null);
  const controlsReady = phase === "open" && Boolean(metrics) && !viewerError;
  const canPan = controlsReady && view.zoom > 1.001;
  const atFit = view.zoom <= 1.001;
  const atMax = !metrics || view.zoom >= metrics.maxZoom - 1e-4;
  const fitEqualsActual = Boolean(metrics && metrics.fitScale >= 0.999);
  const isFitSelected = Boolean(controlsReady && atFit && view.x === 0 && view.y === 0);
  const isActualSelected = Boolean(
    controlsReady &&
      metrics &&
      !fitEqualsActual &&
      Math.abs(view.zoom - actualImageSizeZoom(metrics)) < 0.015,
  );

  useLayoutEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    let { width, height } = element.getBoundingClientRect();
    setStage({ width, height });
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect;
      if (next.width === width && next.height === height) return;
      width = next.width;
      height = next.height;
      clearSmoothZoom();
      setStage({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [clearSmoothZoom]);

  // Wheel/trackpad: Ctrl/Cmd zooms around the pointer; otherwise panning never
  // chains into the page behind the viewer.
  useEffect(() => {
    const element = stageRef.current;
    if (!element || !metrics) return;

    function onWheel(event: WheelEvent) {
      event.preventDefault();
      if (!metrics || viewerError) return;
      const stageEl = stageRef.current;
      if (!stageEl) return;
      clearSmoothZoom();
      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? metrics.viewportHeight : 1;
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * unit * 0.002);
        const anchor = anchorInStage(stageEl, event.clientX, event.clientY);
        setView((current) =>
          zoomImageViewAt(current, current.zoom * factor, anchor, metrics),
        );
        return;
      }
      const dx = -event.deltaX * unit;
      const dy = -event.deltaY * unit;
      setView((current) =>
        current.zoom <= 1.001 ? current : panImageView(current, dx, dy, metrics),
      );
    }

    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [metrics, viewerError, clearSmoothZoom, setView]);

  // Safari/WKWebView reports trackpad pinch through non-standard gesture
  // events (Chrome reports Ctrl+wheel, handled above).
  useEffect(() => {
    const element = stageRef.current;
    const currentMetrics = metrics;
    if (!element || !currentMetrics || viewerError) return;
    let startView: ImageViewState | null = null;

    function onGestureStart(event: Event) {
      event.preventDefault();
      clearSmoothZoom();
      startView = viewRef.current;
    }
    function onGestureChange(event: Event) {
      event.preventDefault();
      if (!startView) return;
      const stageElement = stageRef.current;
      if (!stageElement || !currentMetrics) return;
      const gesture = event as Event & {
        scale?: number;
        clientX?: number;
        clientY?: number;
      };
      if (!gesture.scale || !Number.isFinite(gesture.scale)) return;
      const anchor = anchorInStage(
        stageElement,
        gesture.clientX ?? 0,
        gesture.clientY ?? 0,
      );
      setView(
        zoomImageViewAt(
          startView,
          startView.zoom * gesture.scale,
          anchor,
          currentMetrics,
        ),
      );
    }
    function onGestureEnd(event: Event) {
      event.preventDefault();
      startView = null;
    }

    element.addEventListener("gesturestart", onGestureStart);
    element.addEventListener("gesturechange", onGestureChange);
    element.addEventListener("gestureend", onGestureEnd);
    return () => {
      element.removeEventListener("gesturestart", onGestureStart);
      element.removeEventListener("gesturechange", onGestureChange);
      element.removeEventListener("gestureend", onGestureEnd);
    };
  }, [metrics, viewerError, clearSmoothZoom, setView]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (closingRef.current || event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        document.querySelector(
          '[data-slot="dialog-content"], [data-slot="context-menu-content"]',
        )
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;

      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key === " ") {
        if (target?.closest("button, a, video, audio, [role='button']")) return;
        event.preventDefault();
        requestClose();
        return;
      }

      if (event.key === "i" || event.key === "I") {
        event.preventDefault();
        setInfoRequested((value) => !value);
        return;
      }
      if (!metrics || viewerError) return;

      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        triggerSmoothZoom();
        setView((current) =>
          zoomImageViewAt(
            current,
            current.zoom * IMAGE_VIEWER_ZOOM_STEP,
            { x: 0, y: 0 },
            metrics,
          ),
        );
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        triggerSmoothZoom();
        setView((current) =>
          zoomImageViewAt(
            current,
            current.zoom / IMAGE_VIEWER_ZOOM_STEP,
            { x: 0, y: 0 },
            metrics,
          ),
        );
      } else if (event.key === "0") {
        event.preventDefault();
        triggerSmoothZoom();
        setView(fitImageView());
      } else if (event.key === "1") {
        event.preventDefault();
        triggerSmoothZoom();
        setView(
          (current) => zoomImageViewAt(current, actualImageSizeZoom(metrics), { x: 0, y: 0 }, metrics),
          "actual",
        );
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closingRef, metrics, viewerError, triggerSmoothZoom, requestClose, setView]);

  function zoomBy(factor: number) {
    if (!metrics || viewerError) return;
    triggerSmoothZoom();
    setView((current) =>
      zoomImageViewAt(current, current.zoom * factor, { x: 0, y: 0 }, metrics),
    );
  }

  function showActualSize() {
    if (!metrics || viewerError) return;
    triggerSmoothZoom();
    setView(
      (current) => zoomImageViewAt(current, actualImageSizeZoom(metrics), { x: 0, y: 0 }, metrics),
      "actual",
    );
  }

  function resetToFit() {
    if (!metrics || viewerError) return;
    triggerSmoothZoom();
    setView(fitImageView());
  }

  function toggleFitOrActual() {
    if (!metrics || viewerError) return;
    if (!atFit || view.x !== 0 || view.y !== 0) {
      resetToFit();
      return;
    }
    if (!fitEqualsActual) {
      showActualSize();
    }
  }

  function handleDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (isViewerControl(event.target) || !metrics || viewerError) return;
    const anchor = anchorInStage(
      event.currentTarget,
      event.clientX,
      event.clientY,
    );
    triggerSmoothZoom();
    setView((current) =>
      current.zoom > 1.001
        ? fitImageView()
        : zoomImageViewAt(current, secondaryImageZoom(metrics), anchor, metrics),
    );
  }

  function endDrag(pointerId?: number) {
    if (!dragRef.current) return;
    if (pointerId !== undefined && dragRef.current.pointerId !== pointerId) return;
    dragRef.current = null;
    setDragging(false);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (isViewerControl(event.target) || !canPan) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!event.isPrimary) return;
    event.preventDefault();
    clearSmoothZoom();
    dragRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is a nicety; dragging still works inside the stage.
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !metrics) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (dx === 0 && dy === 0) return;
    event.preventDefault();
    setView((current) => panImageView(current, dx, dy, metrics));
  }

  const extension = extensionOf(file.name).toUpperCase();
  useLayoutEffect(() => {
    const slot = imageSlotRef.current;
    if (!slot || !image) return;
    image.alt = file.name;
    image.draggable = false;
    image.className = "block size-full select-none object-contain";
    slot.replaceChildren(image);
  }, [image, file.name]);

  const dimensionsLabel = natural
    ? `${natural.width} × ${natural.height}`
    : localActions?.dimensionsLabel;
  const zoomPercent = metrics
    ? view.zoom * metrics.fitScale * 100
    : null;
  const zoomLabel =
    zoomPercent === null
      ? "—"
      : zoomPercent < 1
        ? "<1%"
        : `${Math.round(zoomPercent)}%`;
  const supportsAlpha = ALPHA_IMAGE_EXTENSIONS.has(extension);
  const parentFolder = parentOf(file.key);
  const cursorClass = viewerError
    ? ""
    : !metrics
      ? ""
      : dragging
        ? "cursor-grabbing"
        : view.zoom > 1.001
          ? "cursor-grab"
          : "cursor-zoom-in";

  const localDockColumns = onOpenInspector ? "grid-cols-3" : "grid-cols-2";
  const cloudDockColumns =
    publicUrl && onCopyPublicUrl && onOpenInspector
      ? "grid-cols-2"
      : "grid-cols-1";

  const isClosing = phase === "closing";
  const hasActiveFlight = heroFlight !== null;
  const navEnterClass =
    !natural || hasActiveFlight ? "" : navDirection === 1
      ? "image-viewer-enter-next"
      : navDirection === -1
        ? "image-viewer-enter-prev"
        : "";

  // Let layout resolve the fitted pixels and their center together. An
  // observer can arrive a frame later, so use it only for controls/gestures.
  const fitStyle = natural && requestedView.sourceFit === null && !smoothZoom ? {
    "--photo-width": `${natural.width}px`,
    "--photo-height": `${natural.height}px`,
    "--photo-ratio": natural.width / natural.height,
    "--photo-inset": `${2 * IMAGE_VIEWER_PADDING}px`,
  } : null;

  const viewerNode = (
    <div
      ref={viewerRootRef}
      data-stage-preview="true"
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      tabIndex={-1}
      className={cn(
        stageHostEl ? "absolute inset-0 z-50" : "fixed inset-0 z-50",
        "isolate flex h-full min-h-0 w-full flex-col overflow-hidden text-foreground outline-none md:rounded-2xl",
        isClosing && "pointer-events-none",
        isClosing && !hasActiveFlight && "image-viewer-sheet-closing-fallback",
      )}
    >
      <div aria-hidden="true" className={cn(
        "image-viewer-sheet absolute inset-0 -z-10",
        isClosing ? hasActiveFlight && "image-viewer-sheet-closing" : "image-viewer-sheet-in",
      )} />
      <header
        data-window-drag
        className={cn(
          "relative h-12 shrink-0 select-none border-b border-border/60 bg-transparent",
          isClosing ? "image-viewer-chrome-out" : "image-viewer-chrome-in",
        )}
      >
        <div className="image-viewer-topbar flex h-full w-full items-center gap-2 px-5 md:px-7">
          <div className={cn(HEADER_PILL_BASE, "gap-2 px-2.5")}>
            <FileTypeIcon name={file.name} size={14} className="shrink-0" />
            <MiddleTruncate
              text={file.name}
              className="text-xs font-medium text-foreground"
            />
            {hasGallery ? (
              <>
                <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border" />
                <span className="shrink-0 font-mono text-[11px] font-normal tabular-nums text-muted-foreground">
                  {currentIndex + 1} / {total}
                </span>
              </>
            ) : null}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {onDownload ? (
              <button
                type="button"
                className={HEADER_ACTION_PILL}
                aria-label={t("下载")}
                onClick={onDownload}
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{t("下载")}</span>
              </button>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={showInfo ? t("收起信息栏") : t("展开信息栏")}
                  aria-expanded={showInfo}
                  aria-controls="image-viewer-info"
                  aria-pressed={showInfo}
                  onClick={() => setInfoRequested((value) => !value)}
                  className={cn(
                    HEADER_ICON_PILL,
                    showInfo && "text-[var(--brand)] hover:text-[var(--brand)]",
                  )}
                >
                  <PanelRight className="size-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {showInfo ? `${t("收起信息栏")} (I)` : `${t("展开信息栏")} (I)`}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t("关闭")}
                  onClick={requestClose}
                  className={HEADER_ICON_PILL}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{`${t("关闭")} (Esc)`}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={stageRef}
            className={cn(
              "image-viewer-stage relative min-h-0 flex-1 touch-none select-none bg-black/[0.015] dark:bg-black/20",
              hasActiveFlight ? "z-30" : "overflow-hidden",
              cursorClass,
            )}
            onDoubleClick={handleDoubleClick}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => endDrag(event.pointerId)}
            onPointerCancel={(event) => endDrag(event.pointerId)}
            onLostPointerCapture={(event) => endDrag(event.pointerId)}
          >
            {image ? (
              <div
                ref={imageFrameRef}
                className={cn(
                  "pointer-events-none absolute max-w-none select-none overflow-hidden",
                  "ring-1 ring-inset ring-black/[0.07]",
                  "dark:shadow-[0_24px_72px_rgba(0,0,0,0.55)] dark:ring-white/[0.09]",
                  supportsAlpha && "image-viewer-checker",
                  fitStyle && !hasActiveFlight && "image-viewer-fit",
                  hasActiveFlight ? "z-30 origin-top-left" : "top-1/2 left-1/2",
                  smoothZoom && !hasActiveFlight &&
                    "transition-[width,height,transform] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                )}
                style={heroFlight ? {
                  right: heroFlight.right,
                  top: heroFlight.top,
                  width: heroFlight.rect.width,
                  height: heroFlight.rect.height,
                } : {
                  ...fitStyle,
                  width: metrics ? metrics.baseWidth * view.zoom : undefined,
                  height: metrics ? metrics.baseHeight * view.zoom : undefined,
                  transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px)`,
                }}
              >
                <div
                  ref={imageSlotRef}
                  key={file.key}
                  className={cn("size-full", navEnterClass)}
                />
              </div>
            ) : null}

            {viewerError ? (
              <div
                className="absolute inset-0 z-10 flex items-center justify-center p-6"
                role="alert"
              >
                <div
                  className={cn(
                    GLASS_INSET,
                    "w-full max-w-[420px] rounded-2xl bg-card/90 px-6 py-6 text-center shadow-[0_20px_60px_rgba(15,23,42,0.12)] backdrop-blur-xl dark:bg-card/95 dark:shadow-[0_24px_64px_rgba(0,0,0,0.45)]",
                  )}
                >
                  <span className="mx-auto flex size-11 items-center justify-center rounded-full border border-rose-500/20 bg-rose-500/[0.08] text-rose-600 dark:border-rose-300/15 dark:bg-rose-300/[0.08] dark:text-rose-200/80">
                    <CircleAlert className="size-5" aria-hidden="true" />
                  </span>
                  <p className="mt-4 text-sm font-medium text-foreground">
                    {t("无法加载图片")}
                  </p>
                  <p className="mt-1.5 break-words text-xs leading-relaxed text-muted-foreground">
                    {viewerError}
                  </p>
                  <button
                    type="button"
                    className={cn(
                      "btn-toolbar-secondary mt-5 inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-3 text-xs font-medium",
                      FOCUS_VISIBLE,
                    )}
                    onClick={onRetry}
                  >
                    {t("重试")}
                  </button>
                </div>
              </div>
            ) : null}

            {hasGallery ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        NAV_BUTTON,
                        "left-4",
                        isClosing ? "image-viewer-chrome-out" : "image-viewer-chrome-in",
                        dragging && "pointer-events-none opacity-0",
                      )}
                      aria-label={t("上一个文件")}
                      onClick={onPrevious}
                    >
                      <ChevronLeft className="size-4" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{`${t("上一个文件")} (←)`}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        NAV_BUTTON,
                        "right-4",
                        isClosing ? "image-viewer-chrome-out" : "image-viewer-chrome-in",
                        dragging && "pointer-events-none opacity-0",
                      )}
                      aria-label={t("下一个文件")}
                      onClick={onNext}
                    >
                      <ChevronRight className="size-4" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{`${t("下一个文件")} (→)`}</TooltipContent>
                </Tooltip>
              </>
            ) : null}
          </div>

          <footer
            className={cn(
              "grid h-12 shrink-0 select-none grid-cols-[1fr_auto_1fr] items-center gap-3 border-t border-border/60 bg-transparent px-5 md:px-7",
              isClosing ? "image-viewer-chrome-out" : "image-viewer-chrome-in",
            )}
          >
            <div className="hidden min-w-0 items-center gap-2 text-xs text-muted-foreground sm:flex">
              {dimensionsLabel ? (
                <span className="truncate font-mono text-[11px] tabular-nums">
                  {dimensionsLabel}
                </span>
              ) : null}
              {dimensionsLabel ? (
                <span aria-hidden="true" className="shrink-0 opacity-50">
                  ·
                </span>
              ) : null}
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {formatBytes(file.size)}
              </span>
              {!showInfo && extension ? (
                <>
                  <span aria-hidden="true" className="shrink-0 opacity-50">
                    ·
                  </span>
                  <span className="shrink-0 font-mono text-[11px]">
                    {extension}
                  </span>
                </>
              ) : null}
            </div>

            <div className="glass-pill col-start-2 inline-flex h-8 items-center rounded-lg p-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(ZOOM_PILL_BUTTON, "size-7 px-0")}
                    aria-label={t("缩小")}
                    disabled={!controlsReady || atFit}
                    onClick={() => zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)}
                  >
                    <ZoomOut className="size-3.5" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{`${t("缩小")} (−)`}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      ZOOM_PILL_BUTTON,
                      "min-w-12 px-1.5 font-mono text-[11px] tabular-nums text-foreground/85",
                    )}
                    aria-label={t("缩放比例")}
                    disabled={!controlsReady}
                    onClick={toggleFitOrActual}
                  >
                    {zoomLabel}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {isFitSelected
                    ? fitEqualsActual
                      ? `${t("适应窗口")} (0)`
                      : `${t("实际大小")} (1)`
                    : `${t("适应窗口")} (0)`}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(ZOOM_PILL_BUTTON, "size-7 px-0")}
                    aria-label={t("放大")}
                    disabled={!controlsReady || atMax}
                    onClick={() => zoomBy(IMAGE_VIEWER_ZOOM_STEP)}
                  >
                    <ZoomIn className="size-3.5" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{`${t("放大")} (+)`}</TooltipContent>
              </Tooltip>
              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(ZOOM_PILL_BUTTON, isFitSelected && ZOOM_PILL_ACTIVE)}
                    aria-label={t("适应窗口")}
                    aria-pressed={isFitSelected}
                    disabled={!controlsReady}
                    onClick={resetToFit}
                  >
                    <Scan className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{t("适应")}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>{`${t("适应窗口")} (0)`}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      ZOOM_PILL_BUTTON,
                      "font-mono",
                      isActualSelected && ZOOM_PILL_ACTIVE,
                    )}
                    aria-label={t("实际大小")}
                    aria-pressed={isActualSelected}
                    disabled={!controlsReady}
                    onClick={showActualSize}
                  >
                    1:1
                  </button>
                </TooltipTrigger>
                <TooltipContent>{`${t("实际大小")} (1)`}</TooltipContent>
              </Tooltip>
            </div>

            <div className="hidden sm:block" aria-hidden="true" />
          </footer>
        </div>

        <aside
          ref={infoRef}
          id="image-viewer-info"
          style={isClosing ? { width: closingInfoWidth, transition: "none" } : undefined}
          aria-label={t("图片信息")}
          aria-hidden={!showInfo}
          inert={!showInfo}
          className={cn(
            "h-full shrink-0 overflow-hidden transition-[width] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            showInfo ? "w-[var(--inspector-width)]" : "pointer-events-none w-0",
            isClosing ? "image-viewer-chrome-out" : "image-viewer-chrome-in",
          )}
        >
          <div
            className={cn(
              "flex h-full w-[var(--inspector-width)] flex-col border-l border-border/60 bg-transparent transition-[transform,opacity] duration-[210ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              showInfo ? "translate-x-0 opacity-100" : "translate-x-3 opacity-0",
            )}
          >
            <div className="app-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="flex min-h-full flex-col p-4">
                <div className="space-y-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cn(
                        GLASS_INSET,
                        "flex size-10 shrink-0 items-center justify-center",
                      )}
                    >
                      <FileTypeIcon name={file.name} size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <MiddleTruncate
                        text={file.name}
                        className="text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-foreground"
                      />
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        <span className={parentFolder ? "font-mono" : undefined}>
                          {parentFolder || t("根目录")}
                        </span>
                        {extension ? (
                          <>
                            <span aria-hidden="true" className="mx-1 opacity-55">
                              ·
                            </span>
                            <span className="font-mono">{extension}</span>
                          </>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  {isLocal && localActions ? (
                    <div className="space-y-2">
                      <button
                        type="button"
                        className={cn(PRIMARY_ACTION_BTN, FOCUS_VISIBLE)}
                        onClick={() => localActions.onCopyCloudLink(file.key)}
                      >
                        <LinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {localActions.hasUploads
                            ? t("复制云端链接")
                            : t("获取云端链接…")}
                        </span>
                      </button>
                      <div className={cn(DOCK_BAR_CLASS, localDockColumns)}>
                        <button
                          type="button"
                          className={cn(DOCK_ITEM_CLASS, FOCUS_VISIBLE)}
                          onClick={() => localActions.onReveal(file.key)}
                        >
                          <FolderOpen
                            className="size-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>Finder</span>
                        </button>
                        <button
                          type="button"
                          className={cn(DOCK_ITEM_CLASS, FOCUS_VISIBLE)}
                          onClick={() => localActions.onPromote(file.key)}
                        >
                          <CloudUpload
                            className="size-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span>{t("丢到桶…")}</span>
                        </button>
                        {onOpenInspector ? (
                          <button
                            type="button"
                            className={cn(DOCK_ITEM_CLASS, FOCUS_VISIBLE)}
                            onClick={inspectImage}
                          >
                            <Info
                              className="size-3.5 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span>{t("详情")}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : onDownload || (publicUrl && onCopyPublicUrl) || onOpenInspector ? (
                    <div className="space-y-2">
                      {onDownload ? (
                        <button
                          type="button"
                          className={cn(PRIMARY_ACTION_BTN, FOCUS_VISIBLE)}
                          onClick={onDownload}
                        >
                          <Download className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{t("下载")}</span>
                        </button>
                      ) : null}
                      {(publicUrl && onCopyPublicUrl) || onOpenInspector ? (
                        <div className={cn(DOCK_BAR_CLASS, cloudDockColumns)}>
                          {publicUrl && onCopyPublicUrl ? (
                            <button
                              type="button"
                              className={cn(DOCK_ITEM_CLASS, FOCUS_VISIBLE)}
                              onClick={onCopyPublicUrl}
                            >
                              <Clipboard
                                className="size-3.5 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span>{t("复制公开链接")}</span>
                            </button>
                          ) : null}
                          {onOpenInspector ? (
                            <button
                              type="button"
                              className={cn(DOCK_ITEM_CLASS, FOCUS_VISIBLE)}
                              onClick={inspectImage}
                            >
                              <Info
                                className="size-3.5 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span>{t("详情")}</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="mt-5 space-y-1 border-t border-border/45 pt-4">
                  <p className="pb-0.5 text-[11px] font-medium text-muted-foreground">
                    {t("文件信息")}
                  </p>
                  <div className="divide-y divide-border/40">
                    <InfoRow
                      label={t("尺寸")}
                      value={dimensionsLabel ?? ""}
                      mono
                    />
                    <InfoRow
                      label={t("大小")}
                      value={formatBytes(file.size)}
                      mono
                    />
                    <InfoRow
                      label={t("格式")}
                      value={extension}
                      mono
                    />
                    <InfoRow
                      label={t("修改时间")}
                      value={formatDate(file.lastModified)}
                    />
                    <InfoRow
                      label={t("路径")}
                      value={file.key}
                      mono
                      truncateMiddle
                      copyLabel={t("路径")}
                    />
                  </div>
                </div>

                {publicUrl ? (
                  <div className="mt-4 space-y-1.5 border-t border-border/45 pt-4">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {t("公开链接")}
                    </p>
                    <div
                      className={cn(
                        GLASS_INSET,
                        "flex items-center gap-2 px-2.5 py-1.5",
                      )}
                    >
                      <Globe
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/80">
                        {publicUrl}
                      </span>
                      {onCopyPublicUrl ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("复制公开链接")}
                              onClick={onCopyPublicUrl}
                            >
                              <Clipboard className="size-3" aria-hidden="true" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{t("复制公开链接")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <section className="mt-auto pt-4">
                  <div className="border-t border-border/45 pt-3.5">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {t("快捷键")}
                    </p>
                    <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] text-muted-foreground">
                      <div className="flex items-center gap-2">
                        <dt className="flex shrink-0 gap-1">
                          <kbd className={KBD_CLASS}>←</kbd>
                          <kbd className={KBD_CLASS}>→</kbd>
                        </dt>
                        <dd className="truncate">{t("切换")}</dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <dt className="flex shrink-0 gap-1">
                          <kbd className={KBD_CLASS}>+</kbd>
                          <kbd className={KBD_CLASS}>−</kbd>
                        </dt>
                        <dd className="truncate">{t("缩放")}</dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <dt className="shrink-0">
                          <kbd className={KBD_CLASS}>0</kbd>
                        </dt>
                        <dd className="truncate">{t("适应")}</dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <dt className="shrink-0">
                          <kbd className={KBD_CLASS}>1</kbd>
                        </dt>
                        <dd className="truncate">{t("实际大小")}</dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <dt className="shrink-0">
                          <kbd className={KBD_CLASS}>I</kbd>
                        </dt>
                        <dd className="truncate">{t("信息")}</dd>
                      </div>
                      <div className="flex items-center gap-2">
                        <dt className="shrink-0">
                          <kbd className={KBD_CLASS}>Esc</kbd>
                        </dt>
                        <dd className="truncate">{t("关闭")}</dd>
                      </div>
                    </dl>
                  </div>
                </section>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );

  return createPortal(viewerNode, stageHostEl ?? document.body);
}
