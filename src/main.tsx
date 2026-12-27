import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { TrayPopoverApp } from "./components/TrayPopoverApp";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider } from "@/lib/i18n";
import { FontProvider } from "@/hooks/useFonts";
import "./styles.css";
import { installWindowChrome } from "@/lib/windowChrome";

const isPopover =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("popover") === "1";

// The desktop shell uses a macOS overlay title bar: the traffic lights float
// over the content, so the app shifts down and provides a drag strip.
if (isPopover) {
  document.documentElement.dataset.popover = "true";
} else if ("__TAURI_INTERNALS__" in window) {
  document.documentElement.dataset.tauri = "true";
  installWindowChrome();
}

// WebKit re-samples backdrop filters on every frame while the window is being
// resized; turning them off for the duration keeps the drag smooth.
let resizeTimer = 0;
window.addEventListener("resize", () => {
  document.documentElement.dataset.resizing = "true";
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    delete document.documentElement.dataset.resizing;
  }, 160);
});

function trackSidebar(event: TransitionEvent) {
  if (event.propertyName !== "margin-left" || !(event.target instanceof Element) ||
      !event.target.classList.contains("app-main")) return;
  document.documentElement.toggleAttribute("data-sidebar-transition", event.type === "transitionrun");
}
for (const name of ["transitionrun", "transitionend", "transitioncancel"] as const) {
  document.addEventListener(name, trackSidebar);
}

const container = document.getElementById("root");

if (!container) {
  throw new Error("找不到 #root 容器。");
}

createRoot(container).render(
  <StrictMode>
    <I18nProvider>
      <FontProvider>
        <TooltipProvider delayDuration={400} skipDelayDuration={0} disableHoverableContent>
          {isPopover ? <TrayPopoverApp /> : <App />}
        </TooltipProvider>
      </FontProvider>
    </I18nProvider>
  </StrictMode>,
);
