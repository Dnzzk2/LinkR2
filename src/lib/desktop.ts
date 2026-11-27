/** Desktop-window helpers. Every function is a no-op in the browser build. */

type TauriInternals = {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

export const isDesktop =
  typeof document !== "undefined" && document.documentElement.dataset.tauri === "true";

function invoke(command: string, args?: Record<string, unknown>) {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return internals?.invoke?.(command, args) ?? Promise.resolve();
}

/** Double-clicking the window chrome zooms it, like the macOS title bar. */
export function toggleZoom() {
  if (!isDesktop) return;
  void invoke("plugin:window|toggle_maximize", { label: "main" }).catch(() => undefined);
}
