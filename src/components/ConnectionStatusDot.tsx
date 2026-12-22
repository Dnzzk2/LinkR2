import { CONNECTION_TONE_DOT, connectionTone } from "@/lib/connectionStatus";
import { cn } from "@/lib/utils";
import type { ConnectionHealth, ConnectionIssue } from "@/types";

type ConnectionStatusDotProps = {
  health: ConnectionHealth | undefined;
  issue?: ConnectionIssue | null;
  /** Size and spacing classes; the colour always comes from the shared tone map. */
  className?: string;
};

/** Status dot used wherever a connection is listed, so the colour never diverges. */
export function ConnectionStatusDot({ health, issue, className }: ConnectionStatusDotProps) {
  const tone = connectionTone(health, issue);

  return (
    <span
      aria-hidden
      data-slot="status-dot"
      className={cn(
        "shrink-0 rounded-full",
        CONNECTION_TONE_DOT[tone],
        tone === "testing" && "status-pulse",
        className,
      )}
    />
  );
}
