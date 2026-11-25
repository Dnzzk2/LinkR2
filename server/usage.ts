const GRAPHQL_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";

const CLASS_A = new Set([
  "ListBuckets",
  "ListObjects",
  "ListObjectsV2",
  "ListMultipartUploads",
  "ListParts",
  "PutObject",
  "CopyObject",
  "CreateMultipartUpload",
  "CompleteMultipartUpload",
  "UploadPart",
  "CreateBucket",
  "PutBucketCors",
  "PutBucketLifecycle",
  "PutBucketEncryption",
  "PutBucketTagging",
  "PutObjectTagging",
]);

export type UsagePoint = {
  t: string;
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
};

export type CloudflareUsage = {
  source: "cloudflare";
  series: UsagePoint[];
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
  totalOps: number;
  bucketCount: number;
  periodStart: string;
  periodEnd: string;
};

export function classify(actionType: string): "A" | "B" | null {
  if (CLASS_A.has(actionType)) return "A";
  if (actionType.startsWith("Get") || actionType.startsWith("Head")) return "B";
  if (actionType.startsWith("List") || actionType.startsWith("Put")) return "A";
  return null;
}

type Group<T> = {
  sum?: { requests?: number };
  max?: { payloadSize?: number; metadataSize?: number; objectCount?: number };
  dimensions?: T;
};

type Response = {
  data?: {
    viewer?: {
      accounts?: Array<{
        r2OperationsAdaptiveGroups?: Array<Group<{ actionType?: string; datetime?: string }>>;
        r2StorageAdaptiveGroups?: Array<Group<{ datetime?: string; bucketName?: string }>>;
      }>;
    };
  };
  errors?: Array<{ message?: string }>;
};

export async function fetchCloudflareUsage(
  accountId: string,
  token: string,
): Promise<CloudflareUsage> {
  if (!/^[0-9a-f]{32}$/i.test(accountId)) {
    throw new Error("连接缺少有效的 Cloudflare Account ID。");
  }

  const now = new Date();
  // Quotas are monthly; use the same month-to-date window for consistency.
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const periodStart = start.toISOString();
  const periodEnd = now.toISOString();

  const query = `
    query R2Usage($accountTag: string!, $start: Time!, $end: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          r2OperationsAdaptiveGroups(
            limit: 10000
            filter: { datetime_geq: $start, datetime_leq: $end }
          ) {
            sum { requests }
            dimensions { actionType datetime }
          }
          r2StorageAdaptiveGroups(
            limit: 10000
            filter: { datetime_geq: $start, datetime_leq: $end }
            orderBy: [datetime_DESC]
          ) {
            max { payloadSize metadataSize objectCount }
            dimensions { datetime bucketName }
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
      variables: { accountTag: accountId, start: periodStart, end: periodEnd },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const payload = (await response.json().catch(() => null)) as Response | null;
  if (!response.ok) {
    throw new Error(payload?.errors?.[0]?.message || `Cloudflare Analytics HTTP ${response.status}`);
  }
  if (payload?.errors?.length) {
    throw new Error(payload.errors[0]?.message || "Cloudflare Analytics 返回错误。");
  }

  const account = payload?.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("Cloudflare Analytics 没有返回这个账户的数据。");

  let classA = 0;
  let classB = 0;
  let totalOps = 0;
  const operationSeries = new Map<string, { classA: number; classB: number }>();
  for (const group of account.r2OperationsAdaptiveGroups ?? []) {
    const requests = group.sum?.requests ?? 0;
    totalOps += requests;
    const kind = classify(group.dimensions?.actionType ?? "");
    if (kind === "A") classA += requests;
    if (kind === "B") classB += requests;
    const datetime = group.dimensions?.datetime;
    if (datetime) {
      const point = operationSeries.get(datetime) ?? { classA: 0, classB: 0 };
      if (kind === "A") point.classA += requests;
      if (kind === "B") point.classB += requests;
      operationSeries.set(datetime, point);
    }
  }

  const storage = new Map<
    string,
    { totalBytes: number; samples: number; datetime: string; objects: number }
  >();
  const storageSeries = new Map<string, { storageBytes: number; objectCount: number }>();
  for (const group of account.r2StorageAdaptiveGroups ?? []) {
    const bucket = group.dimensions?.bucketName;
    const datetime = group.dimensions?.datetime;
    if (!bucket || !datetime) continue;
    const bytes = (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0);
    const point = storageSeries.get(datetime) ?? { storageBytes: 0, objectCount: 0 };
    point.storageBytes += bytes;
    point.objectCount += group.max?.objectCount ?? 0;
    storageSeries.set(datetime, point);
    const previous = storage.get(bucket);
    if (!previous) {
      storage.set(bucket, {
        totalBytes: bytes,
        samples: 1,
        datetime,
        objects: group.max?.objectCount ?? 0,
      });
      continue;
    }
    previous.totalBytes += bytes;
    previous.samples += 1;
    if (datetime > previous.datetime) {
      previous.datetime = datetime;
      previous.objects = group.max?.objectCount ?? 0;
    }
  }

  let storageBytes = 0;
  let objectCount = 0;
  for (const item of storage.values()) {
    storageBytes += item.totalBytes / item.samples;
    objectCount += item.objects;
  }

  let lastStorageBytes = 0;
  let lastObjectCount = 0;
  const hourly = new Map<
    string,
    {
      storageSum: number;
      storageSamples: number;
      objectCount: number;
      classA: number;
      classB: number;
    }
  >();
  for (const t of [...new Set([...storageSeries.keys(), ...operationSeries.keys()])].sort()) {
    const storagePoint = storageSeries.get(t);
    if (storagePoint) {
      lastStorageBytes = storagePoint.storageBytes;
      lastObjectCount = storagePoint.objectCount;
    }
    const hour = new Date(t);
    hour.setUTCMinutes(0, 0, 0);
    const key = hour.toISOString();
    const bucket = hourly.get(key) ?? {
      storageSum: 0,
      storageSamples: 0,
      objectCount: 0,
      classA: 0,
      classB: 0,
    };
    bucket.storageSum += lastStorageBytes;
    bucket.storageSamples += 1;
    bucket.objectCount = lastObjectCount;
    bucket.classA += operationSeries.get(t)?.classA ?? 0;
    bucket.classB += operationSeries.get(t)?.classB ?? 0;
    hourly.set(key, bucket);
  }
  const series = [...hourly.entries()].map(([t, point]) => ({
    t,
    storageBytes: point.storageSum / Math.max(1, point.storageSamples),
    objectCount: point.objectCount,
    classA: point.classA,
    classB: point.classB,
  }));

  return {
    source: "cloudflare",
    series,
    storageBytes,
    objectCount,
    classA,
    classB,
    totalOps,
    bucketCount: storage.size,
    periodStart,
    periodEnd,
  };
}
