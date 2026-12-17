import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { parseThemeSyncDetail } from "@/lib/themeSync";

/** What the document actually renders. */
export type Theme = "light" | "dark";
/** What the user picked; `system` follows the OS preference. */
export type ThemeMode = "light" | "dark" | "system";

const THEME_KEY = "linkr2:theme";
const TRANSITION_MS = 220;

type ThemeInjection = { __LINKR2_THEME_MODE__?: unknown };

function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

function readMode(): ThemeMode {
  const saved = localStorage.getItem(THEME_KEY);
  if (isThemeMode(saved)) return saved;
  // Each WKWebView can outlive a main-window preference change. The native
  // shell injects the last known mode so a fresh popover has a usable initial
  // value even before the main window broadcasts a live update.
  const injected = (window as Window & ThemeInjection).__LINKR2_THEME_MODE__;
  return isThemeMode(injected) ? injected : "system";
}

/**
 * Theme with three modes: light, dark, and system. The mode is persisted; the
 * resolved theme is what the document and the Toaster use. In system mode the
 * OS preference is watched live, so the app follows it without a reload.
 */
export function useTheme() {
  const isPopoverWindow = document.documentElement.dataset.popover === "true";
  const [mode, setModeState] = useState<ThemeMode>(readMode);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const transitionTimer = useRef<number | null>(null);

  const theme: Theme = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_KEY) {
        setModeState(readMode());
      }
    };
    const onThemeSync = (event: Event) => {
      const detail = parseThemeSyncDetail(
        (event as CustomEvent<unknown>).detail,
      );
      if (!detail) return;
      // Keep the full mode (including "system") instead of writing the
      // resolved theme into the shared preference: a popover must never
      // overwrite the main window's explicit/system choice.
      setModeState(detail.mode);
      setSystemDark(detail.theme === "dark");
    };
    media.addEventListener("change", onChange);
    window.addEventListener("storage", onStorage);
    window.addEventListener("linkr2:theme", onThemeSync);
    return () => {
      media.removeEventListener("change", onChange);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("linkr2:theme", onThemeSync);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    localStorage.setItem(THEME_KEY, mode);
  }, [theme, mode]);

  useEffect(() => {
    if (isPopoverWindow) return;
    // The main window owns the preference. Tell the native shell both the
    // user's mode and its resolved theme; the shell styles and notifies the
    // already-created popover, instead of relying on cross-webview storage
    // events (which WKWebView does not guarantee to deliver).
    void api.syncTheme(mode, theme).catch(() => {});
  }, [isPopoverWindow, mode, theme]);

  useEffect(() => {
    return () => {
      if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
    };
  }, []);

  const beginTransition = useCallback(() => {
    const root = document.documentElement;
    root.classList.add("theme-changing");
    if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
    transitionTimer.current = window.setTimeout(() => {
      root.classList.remove("theme-changing");
      transitionTimer.current = null;
    }, TRANSITION_MS);
  }, []);

  const setMode = useCallback(
    (next: ThemeMode) => {
      beginTransition();
      setModeState(next);
    },
    [beginTransition],
  );

  /** light → dark → system → light */
  const cycleMode = useCallback(() => {
    beginTransition();
    setModeState((current) =>
      current === "light" ? "dark" : current === "dark" ? "system" : "light",
    );
  }, [beginTransition]);

  return { mode, theme, setMode, cycleMode };
}
