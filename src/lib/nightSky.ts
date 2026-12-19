/** Fired after a user-requested full usage sync succeeds. */
export const NIGHT_METEOR_EVENT = "linkr2:night-meteor";

/** Ask the NightSky layer for one meteor. Dark mode only, motion permitting. */
export function requestNightMeteor(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (!document.documentElement.classList.contains("dark")) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  window.dispatchEvent(new Event(NIGHT_METEOR_EVENT));
}
