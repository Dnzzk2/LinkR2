/**
 * Transparent top strip that drags the desktop window and zooms it on
 * double-click (Tauri's drag script handles both). Browser builds render
 * nothing. Used by the setup/unlock/boot screens, which have no app header.
 */
export function WindowDragStrip() {
  if (typeof document === "undefined" || document.documentElement.dataset.tauri !== "true") {
    return null;
  }
  return (
    <div
      aria-hidden
      data-tauri-drag-region
      className="fixed inset-x-0 top-0 z-20 h-12"
    />
  );
}
