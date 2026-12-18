import { api } from "./api";
import type { ActivityInput } from "@/types";

export const USAGE_CHANGED_EVENT = "linkr2:usage-changed";

/** Activity history must never block the primary operation. */
export function logActivity(input: ActivityInput): void {
  void api.activity
    .record(input)
    .then(() => {
      const usageAffecting =
        input.status !== "failed" &&
        (input.type === "upload" ||
          input.type === "delete" ||
          input.type === "copy" ||
          input.type === "move");
      if (usageAffecting && typeof window !== "undefined") {
        window.dispatchEvent(new Event(USAGE_CHANGED_EVENT));
      }
    })
    .catch(() => {
      // Ignore: history is best-effort.
    });
}
