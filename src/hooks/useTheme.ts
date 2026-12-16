import { useCallback, useEffect, useRef, useState } from "react";

/** What the document actually renders. */
export type Theme = "light" | "dark";
/** What the user picked; `system` follows the OS preference. */
export type ThemeMode = "light" | "dark" | "system";

const THEME_KEY = "linkr2:theme";
const TRANSITION_MS = 220;

function readMode(): ThemeMode {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
}

/**
 * Theme with three modes: light, dark, and system. The mode is persisted; the
 * resolved theme is what the document and the Toaster use. In system mode the
 * OS preference is watched live, so the app follows it without a reload.
 */
export function useTheme() {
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
    media.addEventListener("change", onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      media.removeEventListener("change", onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    localStorage.setItem(THEME_KEY, mode);
  }, [theme, mode]);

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
