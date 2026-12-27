import { api } from "@/lib/api";
import { sleepWithAbort } from "@/lib/retry";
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

/** Keep the current layout while retrying a potentially transient zero-storage result. */
export async function loadOverview({
  refresh, hasOverview, signal, onSnapshot,
}: {
  refresh: boolean;
  hasOverview: boolean;
  signal: AbortSignal;
  onSnapshot: (data: Overview, events: ActivityEvent[]) => void;
}): Promise<void> {
  const [first, activity] = await Promise.all([
    api.overview(refresh),
    api.activity.list({ limit: 8 }).catch(() => null),
  ]);
  if (signal.aborted) return;

  function publish(data: Overview) {
    setCachedOverview(data);
    if (activity) setCachedEvents(activity.events);
    onSnapshot(data, getCachedEvents() ?? []);
  }

  // On a cold start show useful data immediately. On refresh, avoid briefly
  // removing Storage by bucket and expanding Activity to the full row.
  if (!first.partial || !hasOverview) publish(first);
  if (!first.partial) return;

  await sleepWithAbort(1500, signal);
  if (signal.aborted) return;
  const retry = await api.overview(true).catch(() => null);
  if (signal.aborted) return;
  if (retry) publish(retry);
  else if (hasOverview) publish(first);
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
