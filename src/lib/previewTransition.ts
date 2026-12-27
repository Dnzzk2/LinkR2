import { IMAGE_VIEWER_PADDING, imageViewMetrics, type ImageViewSize } from "@/lib/imageViewer";

export type PreviewRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PreviewAnchor = {
  key: string;
  element: HTMLImageElement;
  rect: PreviewRect;
  borderRadius: number;
  objectFit: "cover" | "contain";
  objectPositionTop: boolean;
};

export type HeroFlightKeyframes = {
  cardTransform: string;
  cardClipPath: string;
  fullTransform: string;
  fullClipPath: string;
};

function parseLeadingPx(value: string): number {
  const num = Number.parseFloat(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function rectsIntersectViewport(rect: DOMRect, vw: number, vh: number): boolean {
  return rect.right > 0 && rect.bottom > 0 && rect.left < vw && rect.top < vh;
}

function resolveAnchorBorderRadius(element: HTMLImageElement): number {
  const own = parseLeadingPx(getComputedStyle(element).borderTopLeftRadius);
  if (own > 0) return own;
  const parent = element.parentElement;
  if (!parent) return 0;
  const parentStyle = getComputedStyle(parent);
  if (parentStyle.overflow === "hidden" || parentStyle.overflowX === "hidden" || parentStyle.overflowY === "hidden") {
    return parseLeadingPx(parentStyle.borderTopLeftRadius);
  }
  return 0;
}

/**
 * Find the currently visible source thumbnail matching `key` without relying on
 * CSS selector escaping (keys can contain quotes, slashes, spaces, or CJK).
 */
export function findPreviewAnchor(key: string): PreviewAnchor | null {
  if (typeof document === "undefined" || !key) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const candidates = document.querySelectorAll<HTMLImageElement>("img[data-preview-key]");
  for (const el of candidates) {
    if (el.dataset.previewKey !== key) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 8 || rect.height <= 8) continue;
    if (!rectsIntersectViewport(rect, vw, vh)) continue;
    const style = getComputedStyle(el);
    const objectFit: "cover" | "contain" = style.objectFit === "cover" ? "cover" : "contain";
    const posY = style.objectPosition.trim().split(/\s+/)[1] ?? "50%";
    const objectPositionTop =
      el.classList.contains("object-top") || posY === "0%" || posY === "0px" || posY === "top";
    return {
      key,
      element: el,
      rect: {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      },
      borderRadius: resolveAnchorBorderRadius(el),
      objectFit,
      objectPositionTop,
    };
  }
  return null;
}

/** The preview occupies the measured stage, plus only the margin being
 * vacated by the left sidebar. This also works in a full-bleed portal. */
export function computeViewerTargetRect(
  stage: PreviewRect,
  natural: ImageViewSize,
  recedingMargin = 0,
  padding = IMAGE_VIEWER_PADDING,
): PreviewRect | null {
  const width = stage.width + recedingMargin;
  const metrics = imageViewMetrics(natural, { width, height: stage.height }, padding);
  if (!metrics) return null;
  return {
    left: stage.left - recedingMargin + (width - metrics.baseWidth) / 2,
    top: stage.top + (stage.height - metrics.baseHeight) / 2,
    width: metrics.baseWidth,
    height: metrics.baseHeight,
  };
}

/**
 * Compute FLIP transform + clip-path keyframes anchored at `fullRect` with
 * `transform-origin: 0 0`. Supports both exact-aspect tiles (`object-contain`)
 * and cropped masonry tiles (`object-cover`, including `object-top` tall cards)
 * with uniform scaling and zero aspect distortion.
 */
export function computeHeroFlightKeyframes(
  fullRect: PreviewRect,
  cardRect: PreviewRect,
  cardRadius: number,
  objectFit: "cover" | "contain",
  objectPositionTop: boolean,
): HeroFlightKeyframes {
  const fw = Math.max(1, fullRect.width);
  const fh = Math.max(1, fullRect.height);
  const cw = Math.max(1, cardRect.width);
  const ch = Math.max(1, cardRect.height);

  const rawScale =
    objectFit === "cover" ? Math.max(cw / fw, ch / fh) : Math.min(cw / fw, ch / fh);
  const scale = Math.max(0.01, rawScale);

  const excessX = Math.max(0, fw - cw / scale);
  const excessY = Math.max(0, fh - ch / scale);
  const insetLeft = excessX / 2;
  const insetRight = excessX / 2;
  const insetTop = objectPositionTop ? 0 : excessY / 2;
  const insetBottom = objectPositionTop ? excessY : excessY / 2;

  // Contain can leave letterboxing inside the anchor. Match the painted pixels.
  const tx = cardRect.left - fullRect.left + (cw - fw * scale) / 2;
  const ty = cardRect.top - fullRect.top + (objectPositionTop ? 0 : (ch - fh * scale) / 2);
  const r = Math.max(0, cardRadius) / scale;

  const fmt = (n: number) => `${Number(n.toFixed(2))}px`;

  return {
    cardTransform: `translate3d(${fmt(tx)}, ${fmt(ty)}, 0) scale(${Number(scale.toFixed(5))})`,
    cardClipPath: `inset(${fmt(insetTop)} ${fmt(insetRight)} ${fmt(insetBottom)} ${fmt(insetLeft)} round ${fmt(r)})`,
    fullTransform: "translate3d(0px, 0px, 0) scale(1)",
    fullClipPath: "inset(0px 0px 0px 0px round 0px)",
  };
}
