import { useCallback, useEffect, useRef, useState } from "react";

export type Theme = "light" | "dark";

const THEME_KEY = "linkr2:theme";
const TRANSITION_MS = 220;

/**
 * Light/dark theme: persisted locally, defaults to the system preference on the
 * first run. Toggling adds a short-lived class so CSS can soften the repaint.
 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const transitionTimer = useRef<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
    };
  }, []);

  const toggleTheme = useCallback(() => {
    const root = document.documentElement;
    root.classList.add("theme-changing");
    if (transitionTimer.current !== null) window.clearTimeout(transitionTimer.current);
    setTheme((value) => (value === "dark" ? "light" : "dark"));
    transitionTimer.current = window.setTimeout(() => {
      root.classList.remove("theme-changing");
      transitionTimer.current = null;
    }, TRANSITION_MS);
  }, []);

  return { theme, toggleTheme };
}
