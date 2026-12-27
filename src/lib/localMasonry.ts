import type { LocalFileEntry } from "@/types";

export const MASONRY_MIN_RATIO = 0.45;
export const MASONRY_MAX_RATIO = 2.6;

/** Stepless target row height bounds (px) for the justified waterfall layout. */
export const MASONRY_MIN_ROW_HEIGHT = 90;
export const MASONRY_DEFAULT_ROW_HEIGHT = 180;
export const MASONRY_MAX_ROW_HEIGHT = 320;

const ROW_HEIGHT_KEY = "linkr2:local-justified-row-height";

export function clampRowHeight(value: number): number {
  if (!Number.isFinite(value)) return MASONRY_DEFAULT_ROW_HEIGHT;
  return Math.round(
    Math.max(MASONRY_MIN_ROW_HEIGHT, Math.min(MASONRY_MAX_ROW_HEIGHT, value)),
  );
}

export function readStoredMasonrySize(): number {
  try {
    const raw = localStorage.getItem(ROW_HEIGHT_KEY);
    if (!raw) return MASONRY_DEFAULT_ROW_HEIGHT;
    return clampRowHeight(Number(raw));
  } catch {
    return MASONRY_DEFAULT_ROW_HEIGHT;
  }
}

export function writeStoredMasonrySize(height: number): void {
  try {
    localStorage.setItem(ROW_HEIGHT_KEY, String(clampRowHeight(height)));
  } catch {
    // Ignore storage unavailability.
  }
}

export function isMasonryImage(contentType: string, name: string): boolean {
  if (contentType.startsWith("image/")) return true;
  return /\.(?:png|jpe?g|webp|gif|avif|bmp|svg|ico)$/i.test(name);
}

export function isMasonryVideo(contentType: string, name: string): boolean {
  if (contentType.startsWith("video/")) return true;
  return /\.(?:mp4|webm|mov|m4v)$/i.test(name);
}

export type ResolvedMasonryAspect = {
  /** Display width / height ratio (already clamped for layout stability). */
  ratio: number;
  /** True when an ultra-tall screenshot was capped to MASONRY_MIN_RATIO. */
  clampedTall: boolean;
  /** Raw intrinsic width / height when known. */
  intrinsicRatio?: number;
};

export function resolveMasonryAspect(
  file: Pick<LocalFileEntry, "width" | "height" | "contentType" | "name">,
  measuredRatio?: number,
): ResolvedMasonryAspect {
  let raw: number | undefined;
  if (file.width && file.height && file.width > 0 && file.height > 0) {
    raw = file.width / file.height;
  } else if (measuredRatio && Number.isFinite(measuredRatio) && measuredRatio > 0) {
    raw = measuredRatio;
  }

  if (raw !== undefined) {
    const clampedTall = raw < MASONRY_MIN_RATIO;
    const ratio = Math.min(MASONRY_MAX_RATIO, Math.max(MASONRY_MIN_RATIO, raw));
    return { ratio, clampedTall, intrinsicRatio: raw };
  }

  if (isMasonryVideo(file.contentType, file.name)) {
    return { ratio: 16 / 10, clampedTall: false };
  }

  return { ratio: 4 / 3, clampedTall: false };
}

export type JustifiedRowItem<T> = {
  item: T;
  /** Index inside the original sorted list (keeps preview & Shift-select order intact). */
  index: number;
  ratio: number;
  left: number;
  width: number;
  height: number;
};

export type JustifiedRow<T> = {
  height: number;
  justified: boolean;
  items: Array<JustifiedRowItem<T>>;
};

function sanitizeRatio(rawRatio: number): number {
  if (!Number.isFinite(rawRatio) || rawRatio <= 0) return 4 / 3;
  return Math.min(MASONRY_MAX_RATIO, Math.max(MASONRY_MIN_RATIO, rawRatio));
}

function finalizeRow<T>(
  rawItems: Array<{ item: T; index: number; ratio: number }>,
  height: number,
  containerWidth: number,
  gap: number,
  justified: boolean,
): JustifiedRow<T> {
  const safeHeight = Math.max(48, height);
  const items: Array<JustifiedRowItem<T>> = [];
  let usedWidth = 0;

  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i]!;
    const isLast = i === rawItems.length - 1;
    let width = entry.ratio * safeHeight;
    if (justified && isLast) {
      width = Math.max(40, containerWidth - usedWidth - gap * (rawItems.length - 1));
    } else {
      width = Math.max(40, Math.min(containerWidth, width));
    }
    items.push({
      item: entry.item,
      index: entry.index,
      ratio: entry.ratio,
      left: usedWidth + i * gap,
      width,
      height: safeHeight,
    });
    usedWidth += width;
  }

  return { height: safeHeight, justified, items };
}

/**
 * Stepless Justified Waterfall layout (Google Photos / Eagle / Lightroom style).
 * - Preserves exact original aspect ratio with zero cropping.
 * - Full rows align flush left-to-right; the final partial row renders cleanly at exact `targetRowHeight`.
 * - Every 1px change to `targetRowHeight` smoothly resizes every tile with zero dead zones.
 * - Reading & drag-to-reorder order stays strictly left-to-right, top-to-bottom.
 */
export function computeJustifiedRows<T>(
  items: readonly T[],
  containerWidth: number,
  targetRowHeight = MASONRY_DEFAULT_ROW_HEIGHT,
  gap = 10,
  getRatio: (item: T) => number,
): Array<JustifiedRow<T>> {
  if (items.length === 0) return [];
  const safeWidth =
    Number.isFinite(containerWidth) && containerWidth > 120 ? containerWidth : 720;
  const target = clampRowHeight(targetRowHeight);
  const rows: Array<JustifiedRow<T>> = [];

  let current: Array<{ item: T; index: number; ratio: number }> = [];
  let ratioSum = 0;

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const ratio = sanitizeRatio(getRatio(item));
    current.push({ item, index, ratio });
    ratioSum += ratio;

    const totalGap = gap * (current.length - 1);
    const naturalWidth = ratioSum * target + totalGap;

    if (naturalWidth >= safeWidth) {
      if (current.length === 1) {
        const fittedHeight = Math.min(target * 1.45, safeWidth / ratioSum);
        rows.push(finalizeRow(current, fittedHeight, safeWidth, gap, true));
        current = [];
        ratioSum = 0;
        continue;
      }

      const hWith = (safeWidth - totalGap) / ratioSum;
      const prevRatioSum = ratioSum - ratio;
      const prevGap = gap * (current.length - 2);
      const hWithout = (safeWidth - prevGap) / prevRatioSum;

      // Pick whichever break keeps row height closer to targetRowHeight (avoiding squished or over-stretched rows).
      const errWith = Math.abs(Math.log(Math.max(1, hWith) / target));
      const errWithout = Math.abs(Math.log(Math.max(1, hWithout) / target));

      if (errWithout < errWith && hWithout <= target * 1.42) {
        const popped = current.pop()!;
        rows.push(finalizeRow(current, hWithout, safeWidth, gap, true));
        current = [popped];
        ratioSum = popped.ratio;
      } else {
        rows.push(finalizeRow(current, hWith, safeWidth, gap, true));
        current = [];
        ratioSum = 0;
      }
    }
  }

  if (current.length > 0) {
    // Keep final partial row at exact `targetRowHeight` so stepless slider scaling works smoothly even on 1–4 items!
    const totalGap = gap * (current.length - 1);
    const maxAllowedHeight = (safeWidth - totalGap) / ratioSum;
    const height = Math.min(target, maxAllowedHeight);
    const fillsWidth = ratioSum * target + totalGap >= safeWidth * 0.92;
    rows.push(
      finalizeRow(
        current,
        fillsWidth ? maxAllowedHeight : height,
        safeWidth,
        gap,
        fillsWidth,
      ),
    );
  }

  return rows;
}
