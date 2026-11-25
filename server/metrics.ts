import { classify } from "./usage";

const GRAPHQL_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";

export type MetricsRange = "24h" | "7d" | "30d";

export type MetricsPoint = {
  t: string;
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
  bytesUpload: number;
  bytesDownload: number;
};

export type MetricsAction = { action: string; requests: number };
export type MetricsBucket = { name: string; storageBytes: number; objectCount: number };

export type UsageMetrics = {
  source: "cloudflare";
  range: MetricsRange;
  periodStart: string;
  periodEnd: string;
  points: MetricsPoint[];
  actions: MetricsAction[];
  buckets: MetricsBucket[];
  storageAverage: number;
  storageCurrent: number;
  objectCount: number;
  classA: number;
  classB: number;
  bytesUpload: number;
  bytesDownload: number;
};

type Group = {
  sum?: { requests?: number; bytesUpload?: number; bytesDownload?: number };
  max?: { payloadSize?: number; metadataSize?: number; objectCount?: number };
  dimensions?: {
    actionType?: string;
    datetime?: string;
    datetimeHour?: string;
    bucketName?: string;
  };
};

type Response = {
  data?: {
    viewer?: {
      accounts?: Array<{
        r2OperationsAdaptiveGroups?: Group[];
        r2StorageAdaptiveGroups?: Group[];
        r2BandwidthUsageAdaptiveGroups?: Group[];
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
};

export const METRICS_RANGES: MetricsRange[] = ["24h", "7d", "30d"];

export function parseMetricsRange(raw: string | undefined): MetricsRange {
  return raw === "24h" || raw === "7d" || raw === "30d" ? raw : "30d";
}

function rangeMilliseconds(range: MetricsRange): number {
  if (range === "24h") return 24 * 60 * 60 * 1000;
  if (range === "7d") return 7 * 24 * 60 * 60 * 1000;
  return 30 * 24 * 60 * 60 * 1000;
}

function hourKey(value: string): string {
  const date = new Date(value);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
}

export async function fetchCloudflareMetrics(
  accountId: string,
  token: string,
  range: MetricsRange,
  bucket?: string,
): Promise<UsageMetrics> {
  if (!/^[0-9a-f]{32}$/i.test(accountId)) {
    throw new Error("连接缺少有效的 Cloudflare Account ID。");
  }

  const end = new Date();
  const start = new Date(end.getTime() - rangeMilliseconds(range));
  const periodStart = start.toISOString();
  const periodEnd = end.toISOString();
  const bucketFilter = bucket ? ", bucketName: $bucket" : "";
  const bucketVariable = bucket ? "$bucket: string" : "";

  const query = `
    query R2Metrics($accountTag: string!, $start: Time!, $end: Time!${bucketVariable}) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          r2OperationsAdaptiveGroups(
            limit: 10000
            filter: { datetime_geq: $start, datetime_leq: $end${bucketFilter} }
          ) {
            sum { requests }
            dimensions { actionType datetime }
          }
          r2StorageAdaptiveGroups(
            limit: 10000
            filter: { datetime_geq: $start, datetime_leq: $end${bucketFilter} }
            orderBy: [datetime_ASC]
          ) {
            max { payloadSize metadataSize objectCount }
            dimensions { datetime bucketName }
          }
          r2BandwidthUsageAdaptiveGroups(
            limit: 1000
            filter: { datetime_geq: $start, datetime_lt: $end${bucketFilter} }
            orderBy: [datetimeHour_ASC]
          ) {
            sum { bytesUpload bytesDownload }
            dimensions { datetimeHour }
          }
        }
      }
    }
  `;

  const response = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      query,
      variables: {
        accountTag: accountId,
        start: periodStart,
        end: periodEnd,
        ...(bucket ? { bucket } : {}),
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });

  const payload = (await response.json().catch(() => null)) as Response | null;
  if (!response.ok) {
    throw new Error(
      payload?.errors?.[0]?.message || `Cloudflare Analytics HTTP ${response.status}`,
    );
  }
  if (payload?.errors?.length) {
    throw new Error(payload.errors[0]?.message || "Cloudflare Analytics 返回错误。");
  }
  const account = payload?.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("Cloudflare Analytics 没有返回这个账户的数据。");

  const storage = new Map<string, { sum: number; count: number; objects: number }>();
  const operations = new Map<string, { classA: number; classB: number }>();
  const actionTotals = new Map<string, number>();
  const bucketStorage = new Map<string, { sum: number; count: number; objects: number; latest: string; currentBytes: number }>();
  const bandwidth = new Map<string, { upload: number; download: number }>();

  // The newest bucket is still being aggregated by Cloudflare, so its sample can
  // be a partial hour. "Current" values use the last completed hour instead.
  const currentHour = hourKey(new Date().toISOString());

  for (const group of account.r2StorageAdaptiveGroups ?? []) {
    const datetime = group.dimensions?.datetime;
    if (!datetime) continue;
    const key = hourKey(datetime);
    const point = storage.get(key) ?? { sum: 0, count: 0, objects: 0 };
    point.sum += (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0);
    point.count += 1;
    point.objects = group.max?.objectCount ?? point.objects;
    storage.set(key, point);
    const bucket = group.dimensions?.bucketName ?? "__account";
    const bucketPoint = bucketStorage.get(bucket) ?? {
      sum: 0,
      count: 0,
      objects: 0,
      latest: "",
      currentBytes: 0,
    };
    bucketPoint.sum += (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0);
    bucketPoint.count += 1;
    if (datetime < currentHour && datetime > bucketPoint.latest) {
      bucketPoint.latest = datetime;
      bucketPoint.objects = group.max?.objectCount ?? bucketPoint.objects;
      bucketPoint.currentBytes =
        (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0);
    }
    bucketStorage.set(bucket, bucketPoint);
  }

  for (const group of account.r2OperationsAdaptiveGroups ?? []) {
    const datetime = group.dimensions?.datetime;
    if (!datetime) continue;
    const key = hourKey(datetime);
    const point = operations.get(key) ?? { classA: 0, classB: 0 };
    const requests = group.sum?.requests ?? 0;
    const actionType = group.dimensions?.actionType ?? "";
    const kind = classify(actionType);
    if (kind === "A") point.classA += requests;
    if (kind === "B") point.classB += requests;
    operations.set(key, point);
    actionTotals.set(actionType, (actionTotals.get(actionType) ?? 0) + requests);
  }

  for (const group of account.r2BandwidthUsageAdaptiveGroups ?? []) {
    const datetime = group.dimensions?.datetimeHour;
    if (!datetime) continue;
    const key = hourKey(datetime);
    const point = bandwidth.get(key) ?? { upload: 0, download: 0 };
    point.upload += group.sum?.bytesUpload ?? 0;
    point.download += group.sum?.bytesDownload ?? 0;
    bandwidth.set(key, point);
  }

  const times = [...new Set([...storage.keys(), ...operations.keys(), ...bandwidth.keys()])].sort();
  let lastStorage = 0;
  let lastObjects = 0;
  let completeStorage = 0;
  let completeObjects = 0;
  let classA = 0;
  let classB = 0;
  let bytesUpload = 0;
  let bytesDownload = 0;
  const points: MetricsPoint[] = [];

  for (const t of times) {
    const storagePoint = storage.get(t);
    if (storagePoint) {
      lastStorage = storagePoint.sum / Math.max(1, storagePoint.count);
      lastObjects = storagePoint.objects;
      if (t < currentHour) {
        completeStorage = lastStorage;
        completeObjects = lastObjects;
      }
    }
    const op = operations.get(t);
    const bw = bandwidth.get(t);
    classA += op?.classA ?? 0;
    classB += op?.classB ?? 0;
    bytesUpload += bw?.upload ?? 0;
    bytesDownload += bw?.download ?? 0;
    points.push({
      t,
      storageBytes: lastStorage,
      objectCount: lastObjects,
      classA: op?.classA ?? 0,
      classB: op?.classB ?? 0,
      bytesUpload: bw?.upload ?? 0,
      bytesDownload: bw?.download ?? 0,
    });
  }

  let storageAverage = 0;
  for (const bucket of bucketStorage.values()) {
    storageAverage += bucket.sum / Math.max(1, bucket.count);
  }

  const actions = [...actionTotals.entries()]
    .map(([action, requests]) => ({ action, requests }))
    .sort((a, b) => b.requests - a.requests);
  const buckets = [...bucketStorage.entries()].map(([name, bucket]) => ({
    name,
    storageBytes: bucket.currentBytes,
    objectCount: bucket.objects,
  }));

  return {
    source: "cloudflare",
    range,
    periodStart,
    periodEnd,
    points,
    actions,
    buckets,
    storageAverage,
    storageCurrent: completeStorage || lastStorage,
    objectCount: completeStorage ? completeObjects : lastObjects,
    classA,
    classB,
    bytesUpload,
    bytesDownload,
  };
}
