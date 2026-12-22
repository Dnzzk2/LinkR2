import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { DEFAULT_FONTS, fontFamily, parseFonts, type FontPreferences } from "@/lib/fonts";
import {
  buildOpticalFontVars,
  measureFontOpticalOffset,
  needsOpticalAlignment,
} from "@/lib/fontMetrics";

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

function pushFontsToDesktop(next: FontPreferences) {
  void api.syncFontPreferences(next).catch(() => {
    // Vault may still be locked or running in standalone test mode; retry on unlock.
  });
}

export function FontProvider({ children }: { children: ReactNode }) {
  const [fonts, setState] = useState(readFonts);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const style = root.style;
    const uiFamily = fontFamily("ui", fonts.ui);
    const monoFamily = fontFamily("mono", fonts.mono);
    style.setProperty("--app-ui-font", uiFamily);
    style.setProperty("--app-mono-font", monoFamily);

    let cancelled = false;
    const syncOpticalMetrics = () => {
      if (cancelled) return;
      const computedUiFamily = getComputedStyle(root).fontFamily;
      const computedMonoFamily = getComputedStyle(root).getPropertyValue("--app-mono-font").trim() || monoFamily;
      const uiVars = buildOpticalFontVars(
        needsOpticalAlignment(fonts.ui) ? measureFontOpticalOffset(computedUiFamily) : 0,
      );
      const monoVars = buildOpticalFontVars(
        needsOpticalAlignment(fonts.mono) ? measureFontOpticalOffset(computedMonoFamily) : 0,
      );

      if (uiVars.adjusted || monoVars.adjusted) {
        root.dataset.opticalFont = "adjusted";
      } else {
        delete root.dataset.opticalFont;
      }

      style.setProperty("--app-ui-optical-y", uiVars.iconY);
      style.setProperty("--app-icon-optical-y", "var(--app-ui-optical-y)");
      style.setProperty("--app-pill-pad-t", uiVars.pillPadT);
      style.setProperty("--app-pill-pad-b", uiVars.pillPadB);
      style.setProperty("--app-pill-shift-y", uiVars.pillShiftY);

      style.setProperty("--app-mono-optical-y", monoVars.iconY);
      style.setProperty("--app-mono-pill-pad-t", monoVars.pillPadT);
      style.setProperty("--app-mono-pill-pad-b", monoVars.pillPadB);
      style.setProperty("--app-mono-pill-shift-y", monoVars.pillShiftY);
    };

    syncOpticalMetrics();
    void document.fonts?.ready.then(syncOpticalMetrics);
    return () => {
      cancelled = true;
    };
  }, [fonts]);

  useEffect(() => {
    pushFontsToDesktop(fonts);
    function onVaultState(event: Event) {
      const detail = (event as CustomEvent<{ unlocked?: boolean }>).detail;
      if (detail?.unlocked) {
        pushFontsToDesktop(readFonts());
      }
    }
    window.addEventListener("linkr2:vault-state", onVaultState);
    return () => window.removeEventListener("linkr2:vault-state", onVaultState);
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
    pushFontsToDesktop(next);
  }

  return <FontContext.Provider value={{ fonts, setFonts }}>{children}</FontContext.Provider>;
}

export function useFonts() {
  const value = useContext(FontContext);
  if (!value) throw new Error("useFonts requires FontProvider");
  return value;
}
