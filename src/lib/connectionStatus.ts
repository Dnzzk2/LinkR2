import type { ConnectionHealth, ConnectionIssue } from "@/types";

export type ConnectionTone = "ok" | "warning" | "error" | "testing" | "unknown";

/**
 * The single decision point for how a connection's state is presented.
 *
 * A token scoped to one bucket cannot list buckets, which is a setup step, not
 * a fault — so it reads as a warning everywhere it appears (sidebar dot,
 * overview row, guidance card) instead of turning red in one place and amber in
 * another.
 */
export function connectionTone(
  health: ConnectionHealth | undefined,
  issue?: ConnectionIssue | null,
): ConnectionTone {
  if (health === "ok") return "ok";
  if (health === "testing") return "testing";
  if (health === "error") {
    return issue?.code === "list_buckets_denied" ? "warning" : "error";
  }
  return "unknown";
}

/** Dot colours per tone, shared by the sidebar and the overview. */
export const CONNECTION_TONE_DOT: Record<ConnectionTone, string> = {
  ok: "bg-emerald-500",
  warning: "bg-amber-500",
  error: "bg-destructive",
  testing: "bg-amber-500",
  unknown: "bg-muted-foreground/30",
};

/** Tone → label key (Chinese source, translated by the i18n dictionary). */
export const CONNECTION_TONE_LABEL: Record<ConnectionTone, string> = {
  ok: "Connected",
  warning: "Needs attention",
  error: "Error",
  testing: "Checking",
  unknown: "Unknown",
};
