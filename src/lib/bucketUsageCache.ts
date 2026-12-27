import type { Usage } from "@/types";

export const BUCKET_USAGE_CACHE = new Map<string, { usage: Usage; fetchedAt: number }>();

type Listener = (snapshot: Usage, refresh: boolean) => void;
const listeners = new Map<string, Set<Listener>>();

export function subscribeBucketUsage(key: string, listener: Listener): () => void {
  const group = listeners.get(key) ?? new Set<Listener>();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (group.size === 0) listeners.delete(key);
  };
}

/** Update mounted views as well as previously visited buckets. An account
 * sync covers every bucket, whereas a local scan measures only one. */
export function publishBucketUsage(
  ids: ReadonlySet<string>, bucket: string, snapshot: Usage, refresh = false,
) {
  const fetchedAt = Date.now();
  const observed = Date.parse(snapshot.asOf ?? "");
  for (const key of new Set([...BUCKET_USAGE_CACHE.keys(), ...listeners.keys()])) {
    const separator = key.lastIndexOf(":");
    if (!ids.has(key.slice(0, separator))) continue;
    if (snapshot.source === "local" && key.slice(separator + 1) !== bucket) continue;
    const previous = BUCKET_USAGE_CACHE.get(key)?.usage;
    if (previous === snapshot || Date.parse(previous?.asOf ?? "") > observed) continue;
    BUCKET_USAGE_CACHE.set(key, { usage: snapshot, fetchedAt });
    for (const listener of listeners.get(key) ?? []) listener(snapshot, refresh);
  }
}

export function clearBucketUsageCache(): void {
  BUCKET_USAGE_CACHE.clear();
}
