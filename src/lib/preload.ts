import { prewarmHighlighter } from "./shiki";

/**
 * Warm the preview bundle on the first sign of intent (the pointer entering the
 * file list) instead of on a timer. A timer pays the cost on every visit, even
 * for users who never open a preview.
 */
let started = false;

export function preloadPreview(): void {
  if (started) return;
  started = true;
  void import("../components/PreviewDialog");
  prewarmHighlighter();
}
