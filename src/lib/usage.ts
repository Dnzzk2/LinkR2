import type { ConnectionInfo, Usage } from "@/types";

/**
 * Storage is only known when it came from Analytics or from a bucket scan.
 * A local snapshot with no bucket scanned reports 0 bytes, which must not be
 * presented as a real measurement.
 */
export function storageIsKnown(usage: Usage | undefined): boolean {
  if (!usage) return false;
  return usage.source === "cloudflare" || usage.bucketCount > 0;
}

export function combineAccountUsage(
  connections: ConnectionInfo[],
  usages: Record<string, Usage>,
  activeConnectionId: string,
  activeBucket: string,
): Usage | undefined {
  const entries = connections
    .map((connection) => ({
      connection,
      bucket:
        connection.bucket ||
        (connection.id === activeConnectionId ? activeBucket : "") ||
        connection.id,
      usage: usages[connection.id],
    }))
    .filter((entry): entry is { connection: ConnectionInfo; bucket: string; usage: Usage } =>
      Boolean(entry.usage),
    );

  if (entries.length === 0) return undefined;
  const analytics = entries.find((entry) => entry.usage.source === "cloudflare")?.usage;
  if (analytics) return analytics;

  const seen = new Set<string>();
  let storageBytes = 0;
  let objectCount = 0;
  let bucketCount = 0;
  const base = entries[0].usage;

  for (const entry of entries) {
    if (seen.has(entry.bucket)) continue;
    seen.add(entry.bucket);
    storageBytes += entry.usage.storageBytes;
    objectCount += entry.usage.objectCount;
    // Do not invent a bucket: a usage record with no scan reports 0, which the
    // UI reads as "storage unknown" instead of a real 0 B.
    bucketCount += entry.usage.bucketCount;
  }

  return {
    ...base,
    source: "local",
    storageBytes,
    objectCount,
    bucketCount,
    classA: base.classA,
    classB: base.classB,
    totalOps: (base.classA ?? 0) + (base.classB ?? 0),
  };
}
