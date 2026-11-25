import type { ConnectionInfo, Usage } from "@/types";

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
    bucketCount += Math.max(1, entry.usage.bucketCount);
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
