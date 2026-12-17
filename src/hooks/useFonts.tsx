import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { DEFAULT_FONTS, fontFamily, parseFonts, type FontPreferences } from "@/lib/fonts";

const FONT_KEY = "linkr2:fonts";
const FontContext = createContext<{
  fonts: FontPreferences;
  setFonts: (next: FontPreferences) => void;
} | null>(null);

function readFonts() {
  try {
    return parseFonts(localStorage.getItem(FONT_KEY));
  } catch {
    return DEFAULT_FONTS;
  }
}

export function FontProvider({ children }: { children: ReactNode }) {
  const [fonts, setState] = useState(readFonts);

  useLayoutEffect(() => {
    const style = document.documentElement.style;
    style.setProperty("--app-ui-font", fontFamily("ui", fonts.ui));
    style.setProperty("--app-mono-font", fontFamily("mono", fonts.mono));
  }, [fonts]);

  useLayoutEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === FONT_KEY || event.key === null) setState(readFonts());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  function setFonts(next: FontPreferences) {
    setState(next);
    try {
      localStorage.setItem(FONT_KEY, JSON.stringify(next));
    } catch {
      // Keep the choice for this window if persistence is unavailable.
    }
  }

  return <FontContext.Provider value={{ fonts, setFonts }}>{children}</FontContext.Provider>;
}

export function useFonts() {
  const value = useContext(FontContext);
  if (!value) throw new Error("useFonts requires FontProvider");
  return value;
}
