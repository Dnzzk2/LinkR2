import { useCallback, useEffect, useRef, useState } from "react";

import { ScrollOverlay } from "@/components/ui/scroll-area";

function clampZoom(value: number): number {
  return Math.max(1, Math.min(4, Math.round(value * 100) / 100));
}

export function ImagePreview({
  src,
  alt,
}: {
  src: string | undefined;
  alt: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [stage, setStage] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  // Reset zoom & loaded state whenever the image source changes.
  const [prevSrc, setPrevSrc] = useState(src);
  if (src !== prevSrc) {
    setPrevSrc(src);
    setZoom(1);
    setLoaded(false);
    setNatural(null);
  }

  // Handle already-cached images where onLoad may have fired before hydration/effect.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setNatural({ w: img.naturalWidth, h: img.naturalHeight });
      setLoaded(true);
    }
  }, [src]);

  // Track the scroll viewport dimensions so zoomed dimensions scale accurately.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setStage({ w: el.clientWidth, h: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const applyZoom = useCallback((nextZoom: number) => {
    const clamped = clampZoom(nextZoom);
    const el = scrollRef.current;
    if (!el) {
      setZoom(clamped);
      return;
    }

    // Preserve the current viewport center ratio when zooming in/out.
    const ratioX =
      el.scrollWidth > el.clientWidth
        ? (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth
        : 0.5;
    const ratioY =
      el.scrollHeight > el.clientHeight
        ? (el.scrollTop + el.clientHeight / 2) / el.scrollHeight
        : 0.5;

    setZoom(clamped);

    requestAnimationFrame(() => {
      if (!scrollRef.current) return;
      if (clamped <= 1) {
        scrollRef.current.scrollTo({ left: 0, top: 0 });
        return;
      }
      const nextLeft = Math.max(
        0,
        ratioX * scrollRef.current.scrollWidth - scrollRef.current.clientWidth / 2,
      );
      const nextTop = Math.max(
        0,
        ratioY * scrollRef.current.scrollHeight - scrollRef.current.clientHeight / 2,
      );
      scrollRef.current.scrollTo({ left: nextLeft, top: nextTop });
    });
  }, []);

  // Support Ctrl/Cmd + wheel zoom on the image viewport.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.2 : 1 / 1.2;
      applyZoom(zoom * factor);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoom, applyZoom]);

  // Compute the fitted base size inside the stage (padding 24px each side).
  const pad = 24;
  const availW = Math.max(1, stage.w - pad * 2);
  const availH = Math.max(1, stage.h - pad * 2);
  const fitScale =
    natural && natural.w > 0 && natural.h > 0
      ? Math.min(availW / natural.w, availH / natural.h, 1)
      : 1;
  const baseW = natural ? natural.w * fitScale : 0;
  const baseH = natural ? natural.h * fitScale : 0;
  const isZoomed = zoom > 1.01;
  const scaledW = baseW > 0 ? Math.round(baseW * zoom) : undefined;
  const scaledH = baseH > 0 ? Math.round(baseH * zoom) : undefined;

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!isZoomed || event.button !== 0) return;
    const el = scrollRef.current;
    if (!el) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    const el = scrollRef.current;
    if (!d.active || !el) return;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      d.moved = true;
    }
    el.scrollLeft = d.scrollLeft - dx;
    el.scrollTop = d.scrollTop - dy;
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function onImageClick() {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    applyZoom(isZoomed ? 1 : 2);
  }

  return (
    <div className="sb-root h-full w-full">
      <div
        ref={scrollRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={
          "sb-viewport flex h-full w-full overflow-auto p-6 select-none " +
          (isZoomed ? (dragging ? "cursor-grabbing" : "cursor-grab") : "")
        }
      >
      {/*
        `m-auto` inside a flex scroll container safely centers when the image
        is smaller than the viewport, and aligns to (0, 0) when larger so
        top-left edges are never clipped into unreachable negative scroll.
      */}
      <div className="m-auto shrink-0">
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          draggable={false}
          onClick={onImageClick}
          onLoad={(event) => {
            const target = event.currentTarget;
            if (target.naturalWidth > 0 && target.naturalHeight > 0) {
              setNatural({ w: target.naturalWidth, h: target.naturalHeight });
            }
            setLoaded(true);
          }}
          style={
            isZoomed && scaledW && scaledH
              ? { width: `${scaledW}px`, height: `${scaledH}px` }
              : undefined
          }
          className={
            (isZoomed
              ? "block max-w-none cursor-zoom-out"
              : "block max-h-[calc(65vh-3rem)] max-w-full cursor-zoom-in object-contain") +
            " transition-opacity duration-[var(--duration-sm)] ease-[var(--ease-out)] " +
            (loaded ? "opacity-100" : "opacity-0")
          }
        />
      </div>
      </div>
      <ScrollOverlay viewportRef={scrollRef} axis="both" />
    </div>
  );
}
