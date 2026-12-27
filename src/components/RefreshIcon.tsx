import { RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";

/** Keep one glyph in place. Fast refreshes finish before the rotation starts. */
export function RefreshIcon({ busy, className }: { busy?: boolean; className?: string }) {
  return (
    <RefreshCw
      aria-hidden
      className={cn("size-3.5", busy && "motion-safe:animate-spin motion-safe:[animation-delay:180ms]", className)}
    />
  );
}
