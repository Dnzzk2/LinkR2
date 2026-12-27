import type { AppView } from "@/types";

export const LOCATION_KEY = "linkr2:location";
export const ONBOARDING_KEY = "linkr2:onboarding-v1";

export type SavedLocation = {
  connectionId: string;
  bucket: string;
  prefix: string;
  view: AppView;
  localSpaceId?: string;
  localSubpath?: string;
};

export type Place =
  | { view: "objects"; connectionId: string; bucket: string; prefix: string }
  | { view: "local"; spaceId: string; subpath: string };

// Local history only stores a vault space ID and an unambiguous relative path.
// Rust resolves the path against the current root and rejects symlinks.
function safeSubpath(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096 || /[\\\0]|^[a-z]:/i.test(value)) return "";
  return value.split("/").some(part => !part || part === "." || part === "..") ? "" : value;
}

export function parseLocation(raw: string | null): SavedLocation | null {
  try {
    const data = JSON.parse(raw ?? "null");
    if (!data || typeof data.connectionId !== "string" ||
      typeof data.bucket !== "string" || typeof data.prefix !== "string") return null;
    const localSpaceId = typeof data.localSpaceId === "string" ? data.localSpaceId : "";
    return {
      connectionId: data.connectionId,
      bucket: data.bucket,
      prefix: data.bucket ? data.prefix : "",
      view: data.view === "usage" || data.view === "activity" ||
        data.view === "preferences" || (data.view === "local" && localSpaceId)
        ? data.view : "objects",
      ...(localSpaceId && { localSpaceId, localSubpath: safeSubpath(data.localSubpath) }),
    };
  } catch {
    return null;
  }
}

export function readSavedLocation(): SavedLocation | null {
  try {
    return parseLocation(localStorage.getItem(LOCATION_KEY));
  } catch {
    return null;
  }
}

export function saveLocation(location: SavedLocation): void {
  try {
    localStorage.setItem(LOCATION_KEY, JSON.stringify(location));
  } catch {
    // Navigation remains available when persistence is disabled.
  }
}

export function resolveLocalPlace(
  saved: SavedLocation | null,
  spaces: readonly { id: string; exists: boolean }[],
): Extract<Place, { view: "local" }> | null {
  const space = spaces.find(item => item.id === saved?.localSpaceId);
  if (!space) return null;
  return { view: "local", spaceId: space.id, subpath: space.exists ? safeSubpath(saved?.localSubpath) : "" };
}

export type LocationTrail = { entries: Place[]; cursor: number };
export const emptyTrail: LocationTrail = { entries: [], cursor: -1 };

export function samePlace(a: Place | undefined, b: Place): boolean {
  if (b.view === "local") return a?.view === "local" && a.spaceId === b.spaceId && a.subpath === b.subpath;
  return a?.view === "objects" && a.connectionId === b.connectionId && a.bucket === b.bucket && a.prefix === b.prefix;
}

export function visitPlace(trail: LocationTrail, place: Place): LocationTrail {
  if (samePlace(trail.entries[trail.cursor], place)) return trail;
  const entries = [...trail.entries.slice(0, trail.cursor + 1), place].slice(-64);
  return { entries, cursor: entries.length - 1 };
}

export function stepTrail(trail: LocationTrail, offset: -1 | 1, available: (place: Place) => boolean) {
  for (let i = trail.cursor + offset; i >= 0 && i < trail.entries.length; i += offset) {
    const place = trail.entries[i]!;
    if (available(place) && !samePlace(trail.entries[trail.cursor], place)) return { ...trail, cursor: i };
  }
  return null;
}

export function forgetPlace(trail: LocationTrail, place: Place): LocationTrail {
  const keep = (entry: Place) => !samePlace(entry, place);
  return {
    entries: trail.entries.filter(keep),
    cursor: trail.entries.slice(0, trail.cursor + 1).filter(keep).length - 1,
  };
}
