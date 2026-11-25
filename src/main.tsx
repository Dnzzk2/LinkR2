import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider } from "@/lib/i18n";
import "./styles.css";

const container = document.getElementById("root");

if (!container) {
  throw new Error("找不到 #root 容器。");
}

createRoot(container).render(
  <StrictMode>
    <I18nProvider>
      <TooltipProvider delayDuration={350}>
        <App />
      </TooltipProvider>
    </I18nProvider>
  </StrictMode>,
);
