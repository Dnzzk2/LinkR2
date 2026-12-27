import type { ConnectionInfo, Usage } from "@/types";

/** A hot-reloaded UI may still be talking to a desktop process that falls
 * back to a calendar month. Do not present those totals as a real cycle. */
export function normalizeBillingUsage(usage: Usage): Usage {
  const source = usage.periodSource;
  const start = Date.parse(usage.periodStart ?? "");
  const end = Date.parse(usage.periodEnd ?? "");
  if ((source === "subscription" || source === "billable" || source === "anchor" || source === "manual")
      && start < end) return usage;
  return {
    ...usage, periodSource: "unknown", periodStart: null, periodEnd: null,
    classA: null, classB: null, totalOps: null, estimatedGBMonths: null, sampleDays: null,
    legacyOverlap: false,
    buckets: usage.buckets?.map(item => ({ ...item, estimatedGBMonths: null, sampleDays: null })),
  };
}

/** Account limits use decimal GB. File and download sizes are displayed separately. */
export function formatStorage(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(4, Math.max(0, Math.floor(Math.log10(Math.max(bytes, 1)) / 3)));
  return `${Number((bytes / 1000 ** index).toFixed(2))} ${units[index]}`;
}

export function formatGBMonths(value: number | undefined | null): string {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  return `${value > 0 && value < 0.001 ? "<0.001" : Number(value.toFixed(3))} GB-month`;
}

export function billingDates(usage: Usage, now: number) {
  if (!usage.periodStart || !usage.periodEnd) return null;
  const start = Date.parse(usage.periodStart);
  const end = Date.parse(usage.periodEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const day = 86_400_000;
  // Both dates are boundaries. Show the actual renewal date even at midnight.
  const dateOnly = start % day === 0 && end % day === 0;
  const utc = (time: number) =>
    new Date(time).toISOString().slice(0, dateOnly ? 10 : 19).replace("T", " ");
  return {
    start: utc(start),
    end: utc(end),
    daysLeft: Math.max(0, Math.ceil((end - now) / day)),
    dateOnly,
  };
}

const monthDay = {
  zh: new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", timeZone: "UTC" }),
  en: new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
};

/** Show the start and next renewal in UTC. The renewal belongs to the next period. */
export function billingRangeLabel(usage: Usage, locale: "zh" | "en"): string {
  const start = new Date(usage.periodStart ?? "");
  const renewal = new Date(usage.periodEnd ?? "");
  if (!(renewal > start)) return "—";
  return `${monthDay[locale].format(start)} → ${monthDay[locale].format(renewal)}`;
}

export function guardedStorage(usage: Usage): number {
  return Math.max(usage.storageBytes, (usage.estimatedGBMonths ?? 0) * 1_000_000_000);
}

/** Both Analytics and local scans can return an empty set of observations. */
export function storageIsKnown(usage: Usage | undefined): boolean {
  return (usage?.bucketCount ?? 0) > 0;
}

/** Analytics covers the account. A local storage scan only covers its own bucket. */
export function usageScope(
  connection: ConnectionInfo, analytics: boolean, activeConnectionId: string, activeBucket: string,
): string {
  const bucket = connection.bucket || (connection.id === activeConnectionId ? activeBucket : "");
  return JSON.stringify([connection.accountKey, analytics ? null : bucket]);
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
  let estimate: number | null = null;
  let sampleDays: number | undefined;
  const base = entries[0].usage;
  let classA = base.classA;
  let classB = base.classB;

  for (const entry of entries) {
    if (entry.usage.classA != null) classA = Math.max(classA ?? 0, entry.usage.classA);
    if (entry.usage.classB != null) classB = Math.max(classB ?? 0, entry.usage.classB);
    if (seen.has(entry.bucket)) continue;
    seen.add(entry.bucket);
    storageBytes += entry.usage.storageBytes;
    objectCount += entry.usage.objectCount;
    // Do not invent a bucket: a usage record with no scan reports 0, which the
    // UI reads as "storage unknown" instead of a real 0 B.
    bucketCount += entry.usage.bucketCount;
    if (entry.usage.estimatedGBMonths != null) {
      estimate = (estimate ?? 0) + entry.usage.estimatedGBMonths;
      sampleDays = Math.min(sampleDays ?? Infinity, entry.usage.sampleDays ?? 0);
    }
  }

  return {
    ...base,
    source: "local",
    storageBytes,
    objectCount,
    bucketCount,
    estimatedGBMonths: estimate,
    sampleDays,
    classA,
    classB,
    totalOps: classA == null || classB == null ? null : classA + classB,
  };
}

/** One storage limit per account, even when there are multiple connections
 * to the same bucket. Unknown storage does not count as zero usage. */
export function summarizeStorage(
  connections: ConnectionInfo[],
  usages: Record<string, Usage>,
  activeConnectionId: string,
  activeBucket: string,
) {
  const accounts = new Map<string, ConnectionInfo[]>();
  for (const connection of connections) {
    const key = connection.accountKey || connection.accountId || connection.id;
    const group = accounts.get(key) ?? [];
    group.push(connection);
    accounts.set(key, group);
  }
  let usedBytes = 0;
  let quotaGB = 0;
  let estimate: number | null = null;
  let known = 0;
  let estimated = 0;
  let confirmed = 0;
  let unconfirmed = 0;
  for (const group of accounts.values()) {
    const usage = combineAccountUsage(group, usages, activeConnectionId, activeBucket);
    if (usage?.periodStart) confirmed++;
    else if (usage?.periodSource === "unknown") unconfirmed++;
    if (usage && storageIsKnown(usage)) {
      usedBytes += usage.storageBytes;
      quotaGB += group[0].quota.storageGB;
      known++;
    }
    if (usage?.estimatedGBMonths != null) {
      estimate = (estimate ?? 0) + usage.estimatedGBMonths;
      estimated++;
    }
  }
  return {
    usedBytes, quotaGB, estimate,
    hasUsage: known > 0,
    periodUnconfirmed: !confirmed && unconfirmed > 0,
    partial: known < accounts.size || estimated < accounts.size,
    pct: quotaGB > 0 ? Math.min(100, usedBytes / (quotaGB * 1_000_000_000) * 100) : 0,
  };
}
