import type { AppView } from "@/types";

export const LOCATION_KEY = "linkr2:location";
export const ONBOARDING_KEY = "linkr2:onboarding-v1";

export type SavedLocation = {
  connectionId: string;
  bucket: string;
  prefix: string;
  view: AppView;
};

/** Last visited place, restored on unlock. Malformed state is ignored. */
export function readSavedLocation(): SavedLocation | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCATION_KEY) ?? "null") as
      | {
          connectionId?: unknown;
          bucket?: unknown;
          prefix?: unknown;
          view?: unknown;
        }
      | null;
    if (
      parsed &&
      typeof parsed.connectionId === "string" &&
      typeof parsed.bucket === "string" &&
      typeof parsed.prefix === "string"
    ) {
      return {
        connectionId: parsed.connectionId,
        bucket: parsed.bucket,
        prefix: parsed.prefix,
        view:
          parsed.view === "usage" ||
          parsed.view === "activity" ||
          parsed.view === "preferences"
            ? parsed.view
            : "objects",
      };
    }
  } catch {
    // Ignore malformed local state.
  }
  return null;
}

export function saveLocation(location: SavedLocation): void {
  localStorage.setItem(LOCATION_KEY, JSON.stringify(location));
}
