import { api } from "./api";
import type { ActivityInput } from "@/types";

/** Activity history must never block the primary operation. */
export function logActivity(input: ActivityInput): void {
  void api.activity.record(input).catch(() => {
    // Ignore: history is best-effort.
  });
}
