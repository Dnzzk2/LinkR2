export const IMAGE_VIEWER_PADDING = 28;
export const IMAGE_VIEWER_ZOOM_STEP = 1.25;
export const IMAGE_VIEWER_SECONDARY_ZOOM = 2.5;
export const IMAGE_VIEWER_MAX_ZOOM = 12;

export type ImageViewSize = { width: number; height: number };
export type ImageViewState = { zoom: number; x: number; y: number };

export type ImageViewMetrics = {
  fitScale: number;
  baseWidth: number;
  baseHeight: number;
  coverZoom: number;
  maxZoom: number;
  viewportWidth: number;
  viewportHeight: number;
};

function clamp(value: number, min: number, max: number): number {
  const result = Math.max(min, Math.min(max, value));
  // Avoid leaking -0 into React state / equality comparisons.
  return result === 0 ? 0 : result;
}

export function imageViewMetrics(
  natural: ImageViewSize | null,
  viewport: ImageViewSize | null,
  padding = IMAGE_VIEWER_PADDING,
): ImageViewMetrics | null {
  if (
    !natural ||
    !viewport ||
    natural.width <= 0 ||
    natural.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }

  const availableWidth = Math.max(1, viewport.width - padding * 2);
  const availableHeight = Math.max(1, viewport.height - padding * 2);
  const fitScale = Math.min(
    availableWidth / natural.width,
    availableHeight / natural.height,
    1,
  );
  const baseWidth = natural.width * fitScale;
  const baseHeight = natural.height * fitScale;
  const coverZoom = Math.max(
    viewport.width / baseWidth,
    viewport.height / baseHeight,
    1,
  );

  return {
    fitScale,
    baseWidth,
    baseHeight,
    coverZoom,
    // Allow at least 4x fit and never more than actual pixels (capped at 12x
    // fit), matching modern lightboxes. Smaller images are not upscaled into
    // huge blurry views just to make both axes scrollable.
    maxZoom: Math.min(
      Math.max(4, 1 / fitScale),
      IMAGE_VIEWER_MAX_ZOOM,
    ),
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
  };
}

export function fitImageView(): ImageViewState {
  return { zoom: 1, x: 0, y: 0 };
}

export function secondaryImageZoom(metrics: ImageViewMetrics): number {
  return Math.min(
    metrics.maxZoom,
    Math.max(IMAGE_VIEWER_SECONDARY_ZOOM, metrics.coverZoom * 1.05),
  );
}

export function actualImageSizeZoom(metrics: ImageViewMetrics): number {
  return clamp(1 / metrics.fitScale, 1, metrics.maxZoom);
}

export function clampImageView(
  state: ImageViewState,
  metrics: ImageViewMetrics,
): ImageViewState {
  const zoom = clamp(state.zoom, 1, metrics.maxZoom);
  const width = metrics.baseWidth * zoom;
  const height = metrics.baseHeight * zoom;
  const maxX = Math.max(0, (width - metrics.viewportWidth) / 2);
  const maxY = Math.max(0, (height - metrics.viewportHeight) / 2);

  return {
    zoom,
    x: clamp(Number.isFinite(state.x) ? state.x : 0, -maxX, maxX),
    y: clamp(Number.isFinite(state.y) ? state.y : 0, -maxY, maxY),
  };
}

/** A user zoom is relative to the fit scale at the time of the gesture.
 * Reproject from that original scale, never from an intermediate animation
 * frame (which may have temporarily clamped both zoom and pan). */
export function imageViewForViewport(
  view: ImageViewState,
  sourceFit: number | null,
  metrics: ImageViewMetrics,
): ImageViewState {
  if (sourceFit === null) return fitImageView();
  const scale = sourceFit * view.zoom;
  const zoom = clamp(scale / metrics.fitScale, 1, metrics.maxZoom);
  const ratio = (metrics.fitScale * zoom) / scale;
  return clampImageView({ zoom, x: view.x * ratio, y: view.y * ratio }, metrics);
}

export function panImageView(
  state: ImageViewState,
  dx: number,
  dy: number,
  metrics: ImageViewMetrics,
): ImageViewState {
  return clampImageView(
    { ...state, x: state.x + dx, y: state.y + dy },
    metrics,
  );
}

/**
 * Zoom around a point (relative to the stage center) so the image detail under
 * the pointer stays under the pointer. Both axes are adjusted together.
 */
export function zoomImageViewAt(
  state: ImageViewState,
  targetZoom: number,
  anchor: { x: number; y: number },
  metrics: ImageViewMetrics,
): ImageViewState {
  const zoom = clamp(targetZoom, 1, metrics.maxZoom);
  const ratio = zoom / state.zoom;
  return clampImageView(
    {
      zoom,
      x: anchor.x + (state.x - anchor.x) * ratio,
      y: anchor.y + (state.y - anchor.y) * ratio,
    },
    metrics,
  );
}

export type PreparedImage = {
  src: string;
  image: HTMLImageElement;
  decoded?: Promise<void>;
};

/**
 * One short-lived local original per directory listing. The local file route
 * is no-store, so hand the actual Image to the viewer rather than reloading
 * the same URL in a second element. Never prefetch a whole directory.
 */
export class LocalImageWarmup {
  private entry?: PreparedImage & { timer: ReturnType<typeof setTimeout> };

  prime(src: string) {
    if (this.entry?.src === src) return;
    this.clear();
    const image = new Image();
    image.decoding = "async";
    image.src = src;
    const timer = setTimeout(() => this.clear(), 5000);
    const decoded = image.decode?.();
    this.entry = { src, image, decoded, timer };
    void decoded?.catch(() => {
      if (this.entry?.image === image) this.clear();
    });
  }

  take(src: string) {
    const entry = this.entry;
    if (!entry || entry.src !== src) return null;
    clearTimeout(entry.timer);
    this.entry = undefined;
    return { src, image: entry.image, decoded: entry.decoded };
  }

  clear() {
    if (!this.entry) return;
    clearTimeout(this.entry.timer);
    this.entry.image.removeAttribute("src");
    this.entry = undefined;
  }
}
