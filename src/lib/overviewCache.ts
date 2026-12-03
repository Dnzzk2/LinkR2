import { api } from "@/lib/api";
import type { ActivityEvent, Overview } from "@/types";

let cachedOverview: Overview | null = null;
let cachedEvents: ActivityEvent[] | null = null;
let prewarmPromise: Promise<void> | null = null;

export function getCachedOverview(): Overview | null {
  return cachedOverview;
}

export function setCachedOverview(data: Overview | null): void {
  cachedOverview = data;
}

export function getCachedEvents(): ActivityEvent[] | null {
  return cachedEvents;
}

export function setCachedEvents(events: ActivityEvent[] | null): void {
  cachedEvents = events;
}

/** Pre-fetch Overview + recent activity before unlock finishes so the page renders without flashing. */
export function prewarmOverview(): Promise<void> {
  if (prewarmPromise) return prewarmPromise;
  prewarmPromise = Promise.all([
    api.overview(false).then((data) => {
      cachedOverview = data;
    }),
    api.activity.list({ limit: 8 }).then((result) => {
      cachedEvents = result.events;
    }),
  ])
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      prewarmPromise = null;
    });
  return prewarmPromise;
}

/** Clear cached overview data on vault lock or credential change. */
export function clearOverviewCache(): void {
  cachedOverview = null;
  cachedEvents = null;
  prewarmPromise = null;
}
