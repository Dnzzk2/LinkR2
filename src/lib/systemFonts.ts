import { api } from "./api";
import type { SystemFont } from "./fonts";

let cached: SystemFont[] | null = null;
let inflight: Promise<SystemFont[]> | null = null;

/** Return the already-loaded list without triggering a second native scan. */
export function peekSystemFonts(): SystemFont[] | null {
  return cached;
}

/**
 * System font enumeration is a native CoreText scan. Both font pickers share
 * one request, and reopening a picker reuses the same result for the session.
 */
export function loadSystemFonts(): Promise<SystemFont[]> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api.systemFonts()
      .then((fonts) => {
        cached = fonts;
        return fonts;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Drop a previous result so the explicit Retry action performs a fresh scan. */
export function invalidateSystemFonts(): void {
  cached = null;
  inflight = null;
}
