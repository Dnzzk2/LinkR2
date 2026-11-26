import "dotenv/config";

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { logger } from "hono/logger";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { Zip, ZipDeflate } from "fflate";

import {
  ConfigError,
  abortMultipartUpload,
  completeMultipartUpload,
  config,
  copyObject,
  createFolder,
  createMultipartUpload,
  deleteObject,
  deleteObjects,
  createBucket,
  deleteBucket,
  listBuckets,
  listMultipartParts,
  listObjects,
  presignDownload,
  presignUpload,
  presignUploadPart,
  currentTargetBucket,
  bucketUsage,
  getObjectStream,
  headObject,
  searchObjects,
  runWithTarget,
} from "./r2";
import { fetchCloudflareUsage } from "./usage";
import { fetchCloudflareMetrics, parseMetricsRange } from "./metrics";
import { readLedger, recordOperation } from "./ledger";
import { readActivities, recordActivity } from "./activity";
import {
  VaultError,
  addConnection,
  deleteConnection,
  firstConnectionId,
  getAccountAnalytics,
  getConnection,
  getQuotaPolicy,
  getTarget,
  listConnections,
  lockVault,
  setupVault,
  unlockVault,
  updateConnection,
  updateQuotaPolicy,
  vaultStatus,
} from "./vault";

const app = new Hono();

app.use("*", logger());

const sessionSecret = process.env.SESSION_SECRET?.trim() || randomBytes(32).toString("hex");
const cookieSecure = process.env.COOKIE_SECURE === "1";
const SESSION_COOKIE = "r2lab_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;

const allowedOrigins = new Set(
  (
    process.env.LAB_ORIGINS?.trim() ||
    "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:8787,http://localhost:8787"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

const loginAttempts: number[] = [];

function signSession(payload: string): string {
  return createHmac("sha256", sessionSecret).update(payload).digest("base64url");
}

function createSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({ exp: Date.now() + SESSION_TTL_MS, nonce: randomBytes(8).toString("hex") }),
  ).toString("base64url");
  return `${payload}.${signSession(payload)}`;
}

function verifySessionToken(token: string | undefined): boolean {
  if (!token) return false;

  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;

  const provided = Buffer.from(signature);
  const expected = Buffer.from(signSession(payload));
  if (provided.length !== expected.length) return false;
  if (!timingSafeEqual(provided, expected)) return false;

  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "Strict" as const,
  path: "/",
  maxAge: Math.floor(SESSION_TTL_MS / 1000),
  secure: cookieSecure,
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// CSRF: SameSite=Strict already blocks most cross-site posts. This extra check
// rejects state-changing requests whose Origin is not explicitly allowed.
app.use("/api/*", async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && !allowedOrigins.has(origin)) {
      return c.json({ error: "Origin 不被允许。" }, 403);
    }
  }
  return next();
});

const PUBLIC_PATHS = new Set([
  "/api/health",
  "/api/auth/status",
  "/api/vault/status",
  "/api/vault/setup",
  "/api/vault/unlock",
  "/api/vault/lock",
  "/api/logout",
]);

app.get("/api/auth/status", (c) => {
  const status = vaultStatus();
  return c.json({
    required: status.initialized,
    authenticated:
      status.initialized &&
      status.unlocked &&
      verifySessionToken(getCookie(c, SESSION_COOKIE)),
    vault: status,
  });
});

app.get("/api/vault/status", (c) => c.json(vaultStatus()));

app.post("/api/vault/setup", async (c) => {
  const body = await c.req.json<{ password?: unknown }>().catch(() => null);
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 8) {
    return c.json({ error: "主密码至少 8 位。" }, 400);
  }
  if (password.length > 1024) {
    return c.json({ error: "主密码过长。" }, 400);
  }

  setupVault(password);
  setCookie(c, SESSION_COOKIE, createSessionToken(), SESSION_COOKIE_OPTIONS);
  return c.json({ ok: true, vault: vaultStatus(), connections: listConnections() });
});

app.post("/api/vault/unlock", async (c) => {
  if (!vaultStatus().initialized) {
    return c.json({ error: "先创建主密码。", code: "VAULT_SETUP_REQUIRED" }, 428);
  }

  const now = Date.now();
  while (loginAttempts.length > 0 && now - loginAttempts[0] > LOGIN_WINDOW_MS) {
    loginAttempts.shift();
  }
  if (loginAttempts.length >= MAX_LOGIN_ATTEMPTS) {
    return c.json({ error: "尝试太多，请 5 分钟后再试。" }, 429);
  }

  const body = await c.req.json<{ password?: unknown }>().catch(() => null);
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length > 1024) {
    return c.json({ error: "主密码过长。" }, 400);
  }

  try {
    unlockVault(password);
  } catch (error) {
    if (error instanceof VaultError) {
      if (error.status === 401) loginAttempts.push(now);
      return c.json(
        { error: error.message },
        error.status as ContentfulStatusCode,
      );
    }
    throw error;
  }

  loginAttempts.length = 0;
  setCookie(c, SESSION_COOKIE, createSessionToken(), SESSION_COOKIE_OPTIONS);
  return c.json({ ok: true, vault: vaultStatus(), connections: listConnections() });
});

const lockHandler = (c: Context) => {
  lockVault();
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
};

app.post("/api/vault/lock", lockHandler);
app.post("/api/logout", lockHandler);

// Every non-public API route needs an unlocked vault and a valid session.
app.use("/api/*", async (c, next) => {
  if (PUBLIC_PATHS.has(c.req.path)) return next();

  const status = vaultStatus();
  if (!status.initialized) {
    return c.json({ error: "先创建主密码。", code: "VAULT_SETUP_REQUIRED" }, 428);
  }
  if (!status.unlocked || !verifySessionToken(getCookie(c, SESSION_COOKIE))) {
    return c.json({ error: "Vault 已锁定。", code: "VAULT_LOCKED" }, 401);
  }

  // Object/bucket routes run inside the selected connection's S3 target.
  if (c.req.path.startsWith("/api/buckets")) {
    const requested = c.req.header("x-r2-connection")?.trim();
    const connectionId = requested || firstConnectionId();
    if (!connectionId) {
      return c.json({ error: "先添加一个 R2 连接。", code: "NO_CONNECTION" }, 400);
    }
    const target = getTarget(connectionId);
    return runWithTarget(target, () => next());
  }

  return next();
});

function connectionField(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

app.get("/api/preferences", (c) => c.json({ preferences: getQuotaPolicy() }));

app.patch("/api/preferences", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object") {
    throw new ApiError(400, "请求体需要是对象。");
  }
  return c.json({ preferences: updateQuotaPolicy(body) });
});

app.get("/api/connections", (c) => c.json({ connections: listConnections() }));

app.post("/api/connections", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const endpoint = connectionField(body?.endpoint);
  if (!endpoint) return c.json({ error: "Endpoint 不能为空。" }, 400);
  try {
    new URL(endpoint);
  } catch {
    return c.json({ error: "Endpoint 不是合法 URL。" }, 400);
  }

  const accessKeyId = connectionField(body?.accessKeyId);
  const secretAccessKey = connectionField(body?.secretAccessKey);
  if (!accessKeyId || !secretAccessKey) {
    return c.json({ error: "Access Key 和 Secret 不能为空。" }, 400);
  }

  const connection = addConnection({
    endpoint,
    accessKeyId,
    secretAccessKey,
    name: connectionField(body?.name) || undefined,
    accountLabel: connectionField(body?.accountLabel) || undefined,
    accountId: connectionField(body?.accountId) || undefined,
    region: connectionField(body?.region) || undefined,
    bucket: connectionField(body?.bucket) || undefined,
    publicBaseUrl: connectionField(body?.publicBaseUrl) || undefined,
    quota:
      body?.quota && typeof body.quota === "object"
        ? (body.quota as { storageGB?: number; classA?: number; classB?: number })
        : undefined,
    analyticsToken:
      body?.analyticsToken === undefined ? undefined : connectionField(body.analyticsToken),
  });
  clearUsageCache();
  bucketCache.clear();
  invalidateListingCache();
  return c.json({ connection }, 201);
});

app.patch("/api/connections/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const connection = updateConnection(c.req.param("id"), {
    name: body?.name === undefined ? undefined : connectionField(body.name),
    accountLabel:
      body?.accountLabel === undefined ? undefined : connectionField(body.accountLabel),
    endpoint: body?.endpoint === undefined ? undefined : connectionField(body.endpoint),
    region: body?.region === undefined ? undefined : connectionField(body.region),
    accountId: body?.accountId === undefined ? undefined : connectionField(body.accountId),
    bucket: body?.bucket === undefined ? undefined : connectionField(body.bucket),
    publicBaseUrl:
      body?.publicBaseUrl === undefined ? undefined : connectionField(body.publicBaseUrl),
    accessKeyId: body?.accessKeyId === undefined ? undefined : connectionField(body.accessKeyId),
    secretAccessKey:
      body?.secretAccessKey === undefined ? undefined : connectionField(body.secretAccessKey),
    quota:
      body?.quota && typeof body.quota === "object"
        ? (body.quota as { storageGB?: number; classA?: number; classB?: number })
        : undefined,
    analyticsToken:
      body?.analyticsToken === undefined ? undefined : connectionField(body.analyticsToken),
  });
  clearUsageCache();
  bucketCache.clear();
  invalidateListingCache();
  return c.json({ connection });
});

app.delete("/api/connections/:id", (c) => {
  deleteConnection(c.req.param("id"));
  clearUsageCache();
  bucketCache.clear();
  invalidateListingCache();
  return c.json({ ok: true });
});

app.post("/api/connections/:id/test", async (c) => {
  const target = getTarget(c.req.param("id"));
  const buckets = await runWithTarget(target, () => listBuckets());
  bucketCache.set(c.req.param("id"), { buckets, fetchedAt: Date.now() });
  return c.json({ ok: true, buckets });
});

class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code?: string;

  constructor(status: ContentfulStatusCode, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type LocalUsage = {
  source: "local";
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
  totalOps: number;
  bucketCount: number;
  periodStart: string;
  periodEnd: string;
};

type UsageRecord = Awaited<ReturnType<typeof fetchCloudflareUsage>> | LocalUsage;

const usageCache = new Map<string, { usage: UsageRecord; fetchedAt: number }>();
const USAGE_TTL_MS = 5 * 60 * 1000;
const metricsCache = new Map<string, { metrics: Awaited<ReturnType<typeof fetchCloudflareMetrics>>; fetchedAt: number }>();
const metricsInflight = new Map<string, Promise<Awaited<ReturnType<typeof fetchCloudflareMetrics>>>>();

function usageKeyFor(
  connection: { accountKey: string },
  bucket: string,
  hasAnalytics: boolean,
): string {
  return hasAnalytics
    ? `analytics:${connection.accountKey}`
    : `local:${connection.accountKey}:${bucket}`;
}

function clearUsageCache() {
  usageCache.clear();
}

type BucketRecord = Awaited<ReturnType<typeof listBuckets>>;

const bucketCache = new Map<string, { buckets: BucketRecord; fetchedAt: number }>();
const BUCKET_TTL_MS = 5 * 60_000;

/** Bucket lists change rarely; reuse them so overview refreshes stay cheap. */
async function cachedBuckets(
  connectionId: string,
  refresh = false,
): Promise<{ buckets: BucketRecord; cached: boolean }> {
  const cached = bucketCache.get(connectionId);
  if (!refresh && cached && Date.now() - cached.fetchedAt < BUCKET_TTL_MS) {
    return { buckets: cached.buckets, cached: true };
  }
  const buckets = await runWithTarget(getTarget(connectionId), () => listBuckets());
  bucketCache.set(connectionId, { buckets, fetchedAt: Date.now() });
  return { buckets, cached: false };
}

function requestConnectionId(c: Context): string {
  return (
    c.req.header("x-r2-connection")?.trim() ||
    c.req.query("connection")?.trim() ||
    firstConnectionId() ||
    ""
  );
}

type ListingRecord = Awaited<ReturnType<typeof listObjects>>;

const listingCache = new Map<
  string,
  { listing: ListingRecord; expiresAt: number }
>();
const LISTING_TTL_MS = 20_000;
const LISTING_CACHE_MAX = 200;

function listingCacheKey(
  connectionId: string,
  bucket: string,
  prefix: string,
  token: string | undefined,
): string {
  return `${connectionId}:${bucket}:${prefix}:${token ?? ""}`;
}

function invalidateListingCache(connectionId?: string, bucket?: string) {
  if (!connectionId) {
    listingCache.clear();
    return;
  }
  const prefix = bucket === undefined ? `${connectionId}:` : `${connectionId}:${bucket}:`;
  for (const key of listingCache.keys()) {
    if (key.startsWith(prefix)) listingCache.delete(key);
  }
}

function cacheListing(key: string, listing: ListingRecord) {
  listingCache.set(key, { listing, expiresAt: Date.now() + LISTING_TTL_MS });
  while (listingCache.size > LISTING_CACHE_MAX) {
    const oldest = listingCache.keys().next().value;
    if (!oldest) break;
    listingCache.delete(oldest);
  }
}

function invalidateRequestListings(c: Context, bucket: string) {
  invalidateListingCache(requestConnectionId(c), bucket);
}


const usageInflight = new Map<string, Promise<UsageRecord>>();

async function loadUsage(
  connectionId: string,
  bucket: string,
  force = false,
): Promise<UsageRecord> {
  const connection = getConnection(connectionId);
  if (!connection) throw new ApiError(404, "连接不存在。");
  const accountAnalytics = getAccountAnalytics(connection.accountKey);
  const key = usageKeyFor(connection, bucket, Boolean(accountAnalytics));
  const cached = usageCache.get(key);
  if (!force && cached && Date.now() - cached.fetchedAt < USAGE_TTL_MS) {
    return cached.usage;
  }

  const existing = usageInflight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<UsageRecord> => {
    if (accountAnalytics) {
      if (!accountAnalytics.accountId) {
        throw new ApiError(400, "账号缺少 Cloudflare Account ID，无法查询 Analytics。");
      }
      const usage = await fetchCloudflareUsage(
        accountAnalytics.accountId,
        accountAnalytics.token,
      );
      usageCache.set(key, { usage, fetchedAt: Date.now() });
      return usage;
    }

    const ledger = readLedger(connection.accountKey);
    let storageBytes = 0;
    let objectCount = 0;
    let bucketCount = 0;

    if (bucket) {
      const target = getTarget(connectionId);
      const local = await runWithTarget(target, () => bucketUsage(bucket));
      storageBytes = local.bytes;
      objectCount = local.objects;
      bucketCount = 1;
      if (local.pages > 0) {
        recordOperation(connection.accountKey, "A", local.pages);
        // `ledger` was read before the scan; include the scan itself in this
        // snapshot as well as persisting it.
        ledger.classA += local.pages;
      }
    }

    const usage: LocalUsage = {
      source: "local",
      storageBytes,
      objectCount,
      classA: ledger.classA,
      classB: ledger.classB,
      totalOps: ledger.classA + ledger.classB,
      bucketCount,
      periodStart: ledger.periodStart,
      periodEnd: ledger.periodEnd,
    };
    usageCache.set(key, { usage, fetchedAt: Date.now() });
    return usage;
  })();

  usageInflight.set(key, task);
  try {
    return await task;
  } finally {
    usageInflight.delete(key);
  }
}

function recordRequestOperation(c: Context, kind: "A" | "B", count = 1) {
  const connectionId = requestConnectionId(c);
  if (!connectionId) return;
  const connection = getConnection(connectionId);
  if (!connection) return;
  recordOperation(connection.accountKey, kind, count);
  for (const [key, entry] of usageCache) {
    if (!key.startsWith(`local:${connection.accountKey}:`)) continue;
    if (entry.usage.source !== "local") continue;
    if (kind === "A") entry.usage.classA += count;
    else entry.usage.classB += count;
    entry.usage.totalOps += count;
  }
}

type QuotaAction = "upload" | "copy" | "download" | "list";

const ACTION_LABEL: Record<QuotaAction, string> = {
  upload: "上传",
  copy: "复制/移动",
  download: "下载",
  list: "浏览/列表",
};

function policyBlocksAction(
  policy: ReturnType<typeof getQuotaPolicy>,
  action: QuotaAction,
): boolean {
  if (action === "upload") return policy.blockUploads;
  if (action === "copy") return policy.blockCopies;
  if (action === "download") return policy.blockDownloads;
  return policy.blockLists;
}

async function assertQuota(
  c: Context,
  bucket: string,
  action: QuotaAction,
  expectedBytes = 0,
) {
  const connectionId = requestConnectionId(c);
  if (!connectionId) return;

  const connection = getConnection(connectionId);
  if (!connection) return;

  const policy = getQuotaPolicy();
  if (!policyBlocksAction(policy, action)) return;

  let usage: UsageRecord;
  try {
    usage = await loadUsage(connectionId, bucket);
  } catch {
    if (policy.unknownUsage === "block") {
      throw new ApiError(
        403,
        `无法确认当前用量，已按偏好阻止${ACTION_LABEL[action]}。`,
      );
    }
    return;
  }

  const quota = connection.quota;
  const storageLimit = quota.storageGB * 1_000_000_000;
  const checks = [
    {
      enabled: policy.blockOnStorage && storageLimit > 0,
      label: "存储",
      percent:
        storageLimit > 0
          ? ((usage.storageBytes + expectedBytes) / storageLimit) * 100
          : 0,
    },
    {
      enabled: policy.blockOnClassA && quota.classA > 0 && usage.classA !== null,
      label: "Class A",
      percent:
        quota.classA > 0 && usage.classA !== null
          ? (usage.classA / quota.classA) * 100
          : 0,
    },
    {
      enabled: policy.blockOnClassB && quota.classB > 0 && usage.classB !== null,
      label: "Class B",
      percent:
        quota.classB > 0 && usage.classB !== null
          ? (usage.classB / quota.classB) * 100
          : 0,
    },
  ];

  const exceeded = checks
    .filter((check) => check.enabled)
    .sort((left, right) => right.percent - left.percent)[0];

  if (exceeded && exceeded.percent >= policy.hardPercent) {
    throw new ApiError(
      403,
      `${ACTION_LABEL[action]}已被额度偏好阻止：${exceeded.label} ${exceeded.percent.toFixed(
        0,
      )}% 已达到 ${policy.hardPercent}% 上限。`,
    );
  }

  if (action === "upload" && expectedBytes > 0) {
    // Reserve the upload in the cache. A later sync corrects aborted uploads.
    usage.storageBytes += expectedBytes;
  }
}

function readSize(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

app.get("/api/connections/:id/usage", async (c) => {
  const connectionId = c.req.param("id");
  const connection = getConnection(connectionId);
  if (!connection) throw new ApiError(404, "连接不存在。");

  const bucket = c.req.query("bucket") || connection.bucket || "";
  const usage = await loadUsage(connectionId, bucket, c.req.query("refresh") === "1");
  return c.json({ usage, quota: connection.quota });
});

app.get("/api/connections/:id/metrics", async (c) => {
  const connectionId = c.req.param("id");
  const connection = getConnection(connectionId);
  if (!connection) throw new ApiError(404, "连接不存在。");
  const analytics = getAccountAnalytics(connection.accountKey);
  if (!analytics?.accountId) {
    throw new ApiError(400, "这个账号还没有配置 Analytics Token。");
  }

  const range = parseMetricsRange(c.req.query("range"));
  const bucket = c.req.query("bucket") || "";
  const key = `${connection.accountKey}:${range}:${bucket}`;
  const cached = metricsCache.get(key);
  if (c.req.query("refresh") !== "1" && cached && Date.now() - cached.fetchedAt < USAGE_TTL_MS) {
    return c.json({ metrics: cached.metrics });
  }
  const existing = metricsInflight.get(key);
  if (existing) return c.json({ metrics: await existing });

  const task = fetchCloudflareMetrics(
    analytics.accountId,
    analytics.token,
    range,
    bucket || undefined,
  );
  metricsInflight.set(key, task);
  try {
    const metrics = await task;
    metricsCache.set(key, { metrics, fetchedAt: Date.now() });
    return c.json({ metrics });
  } finally {
    metricsInflight.delete(key);
  }
});

type OverviewBucket = {
  name: string;
  connectionId: string;
  connectionName: string;
  creationDate?: string;
  storageBytes: number | null;
  objectCount: number | null;
};

type OverviewConnection = {
  id: string;
  name: string;
  accountKey: string;
  accountId?: string;
  accountLabel?: string;
  bucketCount: number;
  hasAnalytics: boolean;
  error?: string;
};

const overviewCache = new Map<
  string,
  { data: unknown; fetchedAt: number; ttl: number }
>();

app.get("/api/overview", async (c) => {
  const refresh = c.req.query("refresh") === "1";
  const cached = overviewCache.get("overview");
  if (!refresh && cached && Date.now() - cached.fetchedAt < cached.ttl) {
    return c.json(cached.data);
  }

  const connections = listConnections();
  const overviewBuckets: OverviewBucket[] = [];
  const connectionRows: OverviewConnection[] = [];
  const accountGroups = new Map<string, typeof connections>();
  const bucketResults = new Map<string, Array<{ name: string; creationDate?: string }>>();
  const connectionErrors = new Map<string, string>();

  for (const connection of connections) {
    const group = accountGroups.get(connection.accountKey) ?? [];
    group.push(connection);
    accountGroups.set(connection.accountKey, group);
    try {
      const { buckets } = await cachedBuckets(connection.id, refresh);
      bucketResults.set(connection.id, buckets);
      for (const bucket of buckets) {
        overviewBuckets.push({
          name: bucket.name,
          connectionId: connection.id,
          connectionName: connection.name,
          creationDate: bucket.creationDate,
          storageBytes: null,
          objectCount: null,
        });
      }
    } catch (cause) {
      connectionErrors.set(connection.id, cause instanceof Error ? cause.message : String(cause));
      bucketResults.set(connection.id, []);
    }
  }

  let storageBytes = 0;
  let objectCount = 0;
  let accountsWithAnalytics = 0;
  let storageAvailable = false;
  let objectsAvailable = false;
  const activity = new Map<string, { classA: number; classB: number }>();
  const storageByDate = new Map<string, number>();
  const objectsByDate = new Map<string, number>();
  const actionTotals = new Map<string, number>();
  const metricBuckets = new Map<string, { storageBytes: number; objectCount: number }>();

  for (const [accountKey, group] of accountGroups) {
    const analytics = getAccountAnalytics(accountKey);
    const primary = group.find((connection) => connection.hasAnalyticsToken) ?? group[0];
    let accountMetrics: Awaited<ReturnType<typeof fetchCloudflareMetrics>> | null = null;
    if (analytics?.accountId && primary) {
      const cacheKey = `${accountKey}:30d:`;
      const cachedMetrics = metricsCache.get(cacheKey);
      if (!refresh && cachedMetrics && Date.now() - cachedMetrics.fetchedAt < USAGE_TTL_MS) {
        accountMetrics = cachedMetrics.metrics;
      } else {
        try {
          accountMetrics = await fetchCloudflareMetrics(analytics.accountId, analytics.token, "30d");
          metricsCache.set(cacheKey, { metrics: accountMetrics, fetchedAt: Date.now() });
        } catch {
          // Keep this account unavailable rather than inventing numbers.
        }
      }
    }
    if (accountMetrics) {
      accountsWithAnalytics += 1;
      storageBytes += accountMetrics.storageCurrent;
      objectCount += accountMetrics.objectCount;
      storageAvailable = true;
      objectsAvailable = true;
      for (const point of accountMetrics.points) {
        const date = point.t.slice(0, 10);
        const day = activity.get(date) ?? { classA: 0, classB: 0 };
        day.classA += point.classA;
        day.classB += point.classB;
        activity.set(date, day);
      }
      const accountStorageByDate = new Map<string, number>();
      const accountObjectsByDate = new Map<string, number>();
      for (const point of accountMetrics.points) {
        accountStorageByDate.set(point.t.slice(0, 10), point.storageBytes);
        accountObjectsByDate.set(point.t.slice(0, 10), point.objectCount);
      }
      for (const [date, value] of accountStorageByDate) {
        storageByDate.set(date, (storageByDate.get(date) ?? 0) + value);
      }
      for (const [date, value] of accountObjectsByDate) {
        objectsByDate.set(date, (objectsByDate.get(date) ?? 0) + value);
      }
      for (const action of accountMetrics.actions) {
        actionTotals.set(action.action, (actionTotals.get(action.action) ?? 0) + action.requests);
      }
      for (const bucket of accountMetrics.buckets) {
        metricBuckets.set(bucket.name, {
          storageBytes: bucket.storageBytes,
          objectCount: bucket.objectCount,
        });
      }
    }

    for (const connection of group) {
      connectionRows.push({
        id: connection.id,
        name: connection.name,
        accountKey,
        accountId: connection.accountId,
        accountLabel: connection.accountLabel,
        bucketCount: bucketResults.get(connection.id)?.length ?? 0,
        hasAnalytics: Boolean(analytics?.accountId),
        error: connectionErrors.get(connection.id),
      });
    }
  }

  for (const bucket of overviewBuckets) {
    const metric = metricBuckets.get(bucket.name);
    if (!metric) continue;
    bucket.storageBytes = metric.storageBytes;
    bucket.objectCount = metric.objectCount;
  }

  const data = {
    asOf: new Date().toISOString(),
    range: "30d" as const,
    connections: connectionRows,
    buckets: overviewBuckets,
    totals: {
      connections: connections.length,
      buckets: overviewBuckets.length,
      objects: objectsAvailable ? objectCount : null,
      storageBytes: storageAvailable ? storageBytes : null,
      accountsWithAnalytics,
      accountsTotal: accountGroups.size,
    },
    activity: [...activity.entries()]
      .map(([date, value]) => ({ date, ...value }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    actions: [...actionTotals.entries()]
      .map(([action, requests]) => ({ action, requests }))
      .sort((a, b) => b.requests - a.requests),
    storage: [...storageByDate.entries()]
      .map(([date, bytes]) => ({ date, bytes }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    objects: [...objectsByDate.entries()]
      .map(([date, objects]) => ({ date, objects }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    // Analytics was configured but returned nothing: keep the answer short-lived
    // so the next load retries instead of serving half-empty storage forever.
    partial: accountsWithAnalytics > 0 && !storageAvailable,
  };

  overviewCache.set("overview", {
    data,
    fetchedAt: Date.now(),
    ttl: data.partial ? 20_000 : USAGE_TTL_MS,
  });
  return c.json(data);
});

app.get("/api/activity", (c) => {
  const events = readActivities({
    limit: Number(c.req.query("limit")) || 20,
    connectionId: c.req.query("connection") || undefined,
    bucket: c.req.query("bucket") || undefined,
    type: c.req.query("type") || undefined,
  });
  return c.json({ events });
});

app.post("/api/activity", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return c.json({ error: "活动数据不合法。" }, 400);
  }
  const event = recordActivity(body as Parameters<typeof recordActivity>[0]);
  return c.json({ event }, event ? 200 : 400);
});

const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

function assertBucket(raw: string): string {
  if (!BUCKET_PATTERN.test(raw)) {
    throw new ApiError(400, "桶名不合法。");
  }
  // A connection can be scoped to one bucket. Never let a request reach
  // another bucket, even if the token happens to be more permissive.
  const pinned = currentTargetBucket();
  if (pinned && raw !== pinned) {
    throw new ApiError(403, `这个连接只允许访问桶：${pinned}`);
  }
  return raw;
}

function validateKey(raw: string): string {
  if (!raw) throw new ApiError(400, "缺少 key。");
  if (raw.startsWith("/")) throw new ApiError(400, "key 不能以 / 开头。");
  if (raw.endsWith("/")) throw new ApiError(400, "key 不能以 / 结尾。");
  if (new TextEncoder().encode(raw).length > 1024) {
    throw new ApiError(400, "key 不能超过 1024 字节。");
  }
  return raw;
}

function validateDeleteKey(raw: string): string {
  if (!raw) throw new ApiError(400, "key 不能为空。");
  if (raw.startsWith("/")) throw new ApiError(400, "key 不能以 / 开头。");
  if (new TextEncoder().encode(raw).length > 1024) {
    throw new ApiError(400, "key 不能超过 1024 字节。");
  }
  return raw;
}

function validateFolderPrefix(raw: string): string {
  if (!raw.trim()) throw new ApiError(400, "文件夹名不能为空。");
  if (raw.startsWith("/")) throw new ApiError(400, "文件夹路径不能以 / 开头。");

  const prefix = raw.endsWith("/") ? raw : `${raw}/`;
  if (new TextEncoder().encode(prefix).length > 1024) {
    throw new ApiError(400, "文件夹路径不能超过 1024 字节。");
  }
  if (prefix.split("/").some((segment) => segment === "..")) {
    throw new ApiError(400, "文件夹路径不能包含 ..。");
  }
  return prefix;
}

function validateUploadId(raw: unknown): string {
  if (typeof raw !== "string" || !raw) {
    throw new ApiError(400, "缺少 uploadId。");
  }
  if (raw.length > 2048) {
    throw new ApiError(400, "uploadId 过长。");
  }
  return raw;
}

function validatePartNumber(raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 10_000) {
    throw new ApiError(400, "partNumber 必须是 1 到 10000 之间的整数。");
  }
  return value;
}

function readContentType(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  const contentType = value || "application/octet-stream";
  if (contentType.length > 255) {
    throw new ApiError(400, "Content-Type 过长。");
  }
  return contentType;
}

function validateParts(raw: unknown): Array<{ partNumber: number; etag: string }> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, "parts 不能为空。");
  }
  if (raw.length > 10_000) {
    throw new ApiError(400, "parts 不能超过 10000 个。");
  }

  const seen = new Set<number>();
  const parts = raw.map((entry) => {
    if (typeof entry !== "object" || entry === null) {
      throw new ApiError(400, "parts 里每个元素都必须是对象。");
    }
    const record = entry as Record<string, unknown>;
    const partNumber = validatePartNumber(record.partNumber);
    if (seen.has(partNumber)) {
      throw new ApiError(400, `分片 ${partNumber} 重复。`);
    }
    seen.add(partNumber);

    const etag = typeof record.etag === "string" ? record.etag.trim() : "";
    if (!etag || etag.length > 256) {
      throw new ApiError(400, `分片 ${partNumber} 的 ETag 不合法。`);
    }

    return { partNumber, etag };
  });

  return parts.sort((left, right) => left.partNumber - right.partNumber);
}

function errorName(error: unknown): string {
  if (typeof error === "object" && error !== null && "name" in error) {
    return String((error as { name?: unknown }).name ?? "");
  }
  return "";
}

function isAccessDenied(error: unknown): boolean {
  return errorName(error) === "AccessDenied";
}

app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/config", (c) => {
  const requested = c.req.header("x-r2-connection")?.trim();
  const id = requested || firstConnectionId();
  const connection = id ? getConnection(id) : null;
  return c.json({
    configured: connection !== null,
    endpoint: connection?.endpoint ?? null,
    region: connection?.region ?? "auto",
    accountId: connection?.accountId ?? null,
    bucket: connection?.bucket ?? null,
    missing: connection ? [] : ["connection"],
  });
});

app.get("/api/buckets", async (c) => {
  // Connections pinned to one bucket (by connection setting or R2_BUCKET)
  // cannot list buckets, and their tokens usually lack ListBuckets permission.
  const pinned = currentTargetBucket();
  if (pinned) {
    return c.json({ buckets: [{ name: pinned }] });
  }
  await assertQuota(c, "", "list");
  try {
    const { buckets, cached } = await cachedBuckets(
      requestConnectionId(c),
      c.req.query("refresh") === "1",
    );
    if (!cached) recordRequestOperation(c, "A");
    return c.json({ buckets });
  } catch (error) {
    if (isAccessDenied(error)) {
      throw new ApiError(
        403,
        "这个连接不能列出桶。给连接填 Bucket，或换一个有 ListBuckets 权限的 Token。",
        "list_buckets_denied",
      );
    }
    throw error;
  }
});

app.post("/api/buckets", async (c) => {
  const pinned = currentTargetBucket();
  if (pinned) {
    throw new ApiError(
      400,
      `这个连接限定在桶 ${pinned}，不能创建新桶。先去掉连接里的 Bucket 限制。`,
    );
  }
  await assertQuota(c, "", "list");
  const body = await c.req.json<{ name?: unknown }>().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim().toLowerCase() : "";
  if (!BUCKET_PATTERN.test(name)) {
    throw new ApiError(400, "桶名需为 3-63 位小写字母、数字或连字符，且不能以连字符开头或结尾。");
  }
  try {
    await createBucket(name);
  } catch (error) {
    if (isAccessDenied(error)) {
      throw new ApiError(403, "这个连接没有创建存储桶的权限。");
    }
    throw error;
  }
  recordRequestOperation(c, "A");
  bucketCache.delete(requestConnectionId(c));
  overviewCache.clear();
  invalidateListingCache();
  return c.json({ ok: true, name });
});

app.delete("/api/buckets/:bucket", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  await assertQuota(c, bucket, "list");
  try {
    await deleteBucket(bucket);
  } catch (error) {
    if (isAccessDenied(error)) {
      throw new ApiError(403, "这个连接没有删除存储桶的权限。");
    }
    if (error instanceof Error && /not empty/i.test(error.message)) {
      throw new ApiError(409, "存储桶不是空的，先删除里面的对象。");
    }
    throw error;
  }
  recordRequestOperation(c, "A");
  bucketCache.delete(requestConnectionId(c));
  overviewCache.clear();
  invalidateListingCache(requestConnectionId(c), bucket);
  return c.json({ ok: true });
});

app.get("/api/buckets/:bucket/objects", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const prefix = c.req.query("prefix") ?? "";
  const token = c.req.query("token") || undefined;

  if (new TextEncoder().encode(prefix).length > 1024) {
    throw new ApiError(400, "prefix 不能超过 1024 字节。");
  }

  await assertQuota(c, bucket, "list");
  const connectionId = requestConnectionId(c);
  const cacheKey = listingCacheKey(connectionId, bucket, prefix, token);
  const force = c.req.query("refresh") === "1";
  if (force) invalidateListingCache(connectionId, bucket);
  if (!force) {
    const cached = listingCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      c.header("x-listing-cache", "hit");
      return c.json(cached.listing);
    }
  }

  const listing = await listObjects(bucket, prefix, token);
  recordRequestOperation(c, "A");
  cacheListing(cacheKey, listing);
  c.header("x-listing-cache", "miss");
  return c.json(listing);
});

app.post("/api/buckets/:bucket/presign-upload", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{ key?: unknown; contentType?: unknown; size?: unknown }>()
    .catch(() => null);

  if (!body || typeof body.key !== "string") {
    throw new ApiError(400, "请求体需要包含 key。");
  }

  const key = validateKey(body.key);
  const contentType = readContentType(body.contentType);
  await assertQuota(c, bucket, "upload", readSize(body.size));

  const { url, expiresIn } = await presignUpload(bucket, key, contentType);
  recordRequestOperation(c, "A");
  invalidateRequestListings(c, bucket);
  return c.json({ url, key, contentType, expiresIn });
});

app.post("/api/buckets/:bucket/multipart/create", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{ key?: unknown; contentType?: unknown; size?: unknown }>()
    .catch(() => null);

  if (!body || typeof body.key !== "string") {
    throw new ApiError(400, "请求体需要包含 key。");
  }

  const key = validateKey(body.key);
  const contentType = readContentType(body.contentType);
  await assertQuota(c, bucket, "upload", readSize(body.size));
  const uploadId = await createMultipartUpload(bucket, key, contentType);
  recordRequestOperation(c, "A");
  invalidateRequestListings(c, bucket);
  return c.json({ uploadId, key, contentType });
});

app.post("/api/buckets/:bucket/multipart/part-url", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{ key?: unknown; uploadId?: unknown; partNumber?: unknown }>()
    .catch(() => null);

  if (!body || typeof body.key !== "string") {
    throw new ApiError(400, "请求体需要包含 key。");
  }

  const key = validateKey(body.key);
  const uploadId = validateUploadId(body.uploadId);
  const partNumber = validatePartNumber(body.partNumber);
  const { url, expiresIn } = await presignUploadPart(bucket, key, uploadId, partNumber);
  recordRequestOperation(c, "A");
  return c.json({ url, partNumber, expiresIn });
});

app.post("/api/buckets/:bucket/multipart/complete", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{ key?: unknown; uploadId?: unknown; parts?: unknown }>()
    .catch(() => null);

  if (!body || typeof body.key !== "string") {
    throw new ApiError(400, "请求体需要包含 key。");
  }

  const key = validateKey(body.key);
  const uploadId = validateUploadId(body.uploadId);
  const parts = validateParts(body.parts);
  const result = await completeMultipartUpload(bucket, key, uploadId, parts);
  recordRequestOperation(c, "A");
  invalidateRequestListings(c, bucket);
  return c.json({ key, etag: result.etag });
});

app.post("/api/buckets/:bucket/multipart/abort", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{ key?: unknown; uploadId?: unknown }>()
    .catch(() => null);

  if (!body || typeof body.key !== "string") {
    throw new ApiError(400, "请求体需要包含 key。");
  }

  const key = validateKey(body.key);
  const uploadId = validateUploadId(body.uploadId);

  await abortMultipartUpload(bucket, key, uploadId);
  recordRequestOperation(c, "A");
  return c.json({ aborted: true });
});

app.get("/api/buckets/:bucket/multipart/parts", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const key = validateKey(c.req.query("key") ?? "");
  const uploadId = validateUploadId(c.req.query("uploadId"));

  await assertQuota(c, bucket, "list");
  const parts = await listMultipartParts(bucket, key, uploadId);
  recordRequestOperation(c, "A");
  return c.json({ parts });
});

app.post("/api/buckets/:bucket/object/copy", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{
      sourceKey?: unknown;
      destinationKey?: unknown;
      move?: unknown;
      targetBucket?: unknown;
    }>()
    .catch(() => null);

  if (
    !body ||
    typeof body.sourceKey !== "string" ||
    typeof body.destinationKey !== "string"
  ) {
    throw new ApiError(400, "请求体需要包含 sourceKey 和 destinationKey。");
  }

  const sourceKey = validateKey(body.sourceKey);
  const destinationKey = validateKey(body.destinationKey);
  const targetBucket = assertBucket(
    typeof body.targetBucket === "string" && body.targetBucket.trim()
      ? body.targetBucket.trim()
      : bucket,
  );
  if (sourceKey === destinationKey && targetBucket === bucket) {
    throw new ApiError(400, "源 key 和目标 key 不能相同。");
  }

  await assertQuota(c, bucket, "copy");
  const result = await copyObject(
    bucket,
    sourceKey,
    targetBucket,
    destinationKey,
    body.move === true,
  );
  recordRequestOperation(c, "A", body.move === true ? 2 : 1);
  invalidateRequestListings(c, bucket);
  if (targetBucket !== bucket) invalidateRequestListings(c, targetBucket);
  return c.json(result);
});

app.post("/api/buckets/:bucket/objects/copy", async (c) => {
  const sourceBucket = assertBucket(c.req.param("bucket"));
  const body = await c.req
    .json<{
      keys?: unknown;
      targetBucket?: unknown;
      targetPrefix?: unknown;
      move?: unknown;
    }>()
    .catch(() => null);

  if (!body || !Array.isArray(body.keys) || body.keys.length === 0) {
    throw new ApiError(400, "请求体需要包含非空的 keys 数组。");
  }
  if (body.keys.length > 100) {
    throw new ApiError(400, "一次最多移动或复制 100 个文件。");
  }
  const keys = [
    ...new Set(
      body.keys.map((key) => {
        if (typeof key !== "string") throw new ApiError(400, "keys 里每个元素都必须是字符串。");
        return validateKey(key);
      }),
    ),
  ];
  const targetBucket = assertBucket(
    typeof body.targetBucket === "string" && body.targetBucket.trim()
      ? body.targetBucket.trim()
      : sourceBucket,
  );
  const rawPrefix = typeof body.targetPrefix === "string" ? body.targetPrefix.trim() : "";
  const targetPrefix = rawPrefix
    ? `${rawPrefix.replace(/^\/+/, "").replace(/\/+$/, "")}/`
    : "";
  const move = body.move === true;

  await assertQuota(c, sourceBucket, "copy");

  const copied: Array<{ from: string; to: string }> = [];
  const failed: Array<{ key: string; error: string }> = [];
  for (const key of keys) {
    const name = key.slice(key.lastIndexOf("/") + 1);
    const destinationKey = `${targetPrefix}${name}`;
    if (targetBucket === sourceBucket && destinationKey === key) {
      failed.push({ key, error: "目标路径与源文件相同。" });
      continue;
    }
    try {
      await copyObject(sourceBucket, key, targetBucket, destinationKey, false);
      copied.push({ from: key, to: destinationKey });
    } catch (error) {
      failed.push({ key, error: error instanceof Error ? error.message : String(error) });
    }
  }

  let deleted = 0;
  let deleteFailed = 0;
  if (move && copied.length > 0) {
    const result = await deleteObjects(
      sourceBucket,
      copied.map((item) => item.from),
    );
    deleted = result.deleted.length;
    deleteFailed = result.errors.length;
  }

  recordRequestOperation(c, "A", copied.length + deleted);
  invalidateRequestListings(c, sourceBucket);
  if (targetBucket !== sourceBucket) invalidateRequestListings(c, targetBucket);
  return c.json({ copied, failed, deleted, deleteFailed, move, targetBucket });
});

app.post("/api/buckets/:bucket/objects/delete", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req.json<{ keys?: unknown }>().catch(() => null);

  if (!body || !Array.isArray(body.keys) || body.keys.length === 0) {
    throw new ApiError(400, "请求体需要包含非空的 keys 数组。");
  }
  if (body.keys.length > 1000) {
    throw new ApiError(400, "一次最多删除 1000 个对象。");
  }

  const keys = [
    ...new Set(
      body.keys.map((key) => {
        if (typeof key !== "string") throw new ApiError(400, "keys 里每个元素都必须是字符串。");
        return validateDeleteKey(key);
      }),
    ),
  ];

  const result = await deleteObjects(bucket, keys);
  recordRequestOperation(c, "A", keys.length);
  invalidateRequestListings(c, bucket);
  return c.json(result);
});

app.post("/api/buckets/:bucket/folder", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const body = await c.req.json<{ prefix?: unknown }>().catch(() => null);

  if (!body || typeof body.prefix !== "string") {
    throw new ApiError(400, "请求体需要包含 prefix。");
  }

  const prefix = validateFolderPrefix(body.prefix);
  await assertQuota(c, bucket, "upload");
  const result = await createFolder(bucket, prefix);
  recordRequestOperation(c, "A");
  invalidateRequestListings(c, bucket);
  return c.json(result);
});

app.get("/api/buckets/:bucket/presign-download", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const key = validateKey(c.req.query("key") ?? "");
  const download = c.req.query("download") === "1";
  // A download URL is handed straight to the browser, so keep it short-lived.
  // A share URL is copied by hand and needs a little more room.
  const requested = Number(c.req.query("expires"));
  const expiresIn = Number.isFinite(requested) && requested > 0
    ? Math.min(604800, Math.max(60, Math.round(requested)))
    : download
      ? 300
      : 3600;
  const filename = (c.req.query("filename") ?? "").trim().slice(0, 200);

  await assertQuota(c, bucket, "download");
  const url = await presignDownload(bucket, key, download, expiresIn, filename || undefined);
  recordRequestOperation(c, "B");
  return c.json({ url, expiresIn });
});

app.get("/api/buckets/:bucket/archive", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const keys = [...new Set(c.req.queries("key") ?? [])]
    .map((key) => validateKey(key))
    .filter(Boolean);
  if (keys.length === 0) {
    return c.json({ error: "没有选择文件。" }, 400);
  }
  if (keys.length > 100) {
    return c.json({ error: "一次最多打包 100 个文件。" }, 400);
  }

  const connectionId =
    c.req.query("connection")?.trim() || requestConnectionId(c);
  const prefix = c.req.query("prefix") ?? "";
  const target = getTarget(connectionId);

  return runWithTarget(target, async () => {
    await assertQuota(c, bucket, "download");

    const output = new PassThrough();
    const zip = new Zip((error, data, final) => {
      if (error) {
        output.destroy(error);
        return;
      }
      if (data?.length) output.write(Buffer.from(data));
      if (final) output.end();
    });

    void (async () => {
      const names = new Set<string>();
      for (const key of keys) {
        const relative = key.startsWith(prefix)
          ? key.slice(prefix.length)
          : key;
        const base =
          (relative || key)
            .split("/")
            .filter((part) => part && part !== "." && part !== "..")
            .join("/") || "file";
        let name = base;
        let index = 1;
        while (names.has(name)) {
          const dot = base.lastIndexOf(".");
          const stem = dot > 0 ? base.slice(0, dot) : base;
          const extension = dot > 0 ? base.slice(dot) : "";
          name = `${stem} (${index})${extension}`;
          index += 1;
        }
        names.add(name);

        const entry = new ZipDeflate(name, { level: 6 });
        zip.add(entry);
        const body = await getObjectStream(bucket, key);
        for await (const chunk of body) {
          entry.push(new Uint8Array(chunk as Uint8Array), false);
        }
        entry.push(new Uint8Array(0), true);
        recordRequestOperation(c, "B");
      }
      zip.end();
    })().catch((error: unknown) => {
      output.destroy(error instanceof Error ? error : new Error(String(error)));
    });

    const name = `${bucket}${prefix ? `-${prefix.replace(/\/+$/, "").split("/").pop()}` : ""}.zip`;
    return new Response(Readable.toWeb(output) as ReadableStream, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="archive.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "no-store",
      },
    });
  });
});

app.get("/api/buckets/:bucket/search", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const query = (c.req.query("q") ?? "").trim();
  if (!query) return c.json({ error: "先输入搜索词。" }, 400);

  await assertQuota(c, bucket, "list");
  const page = await searchObjects(
    bucket,
    query,
    c.req.query("token"),
    c.req.query("prefix") || undefined,
  );
  recordRequestOperation(c, "A");
  return c.json(page);
});

app.get("/api/buckets/:bucket/object/head", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const key = validateKey(c.req.query("key") ?? "");

  await assertQuota(c, bucket, "download");
  const metadata = await headObject(bucket, key);
  recordRequestOperation(c, "B");
  return c.json(metadata);
});

app.delete("/api/buckets/:bucket/object", async (c) => {
  const bucket = assertBucket(c.req.param("bucket"));
  const key = validateKey(c.req.query("key") ?? "");

  await deleteObject(bucket, key);
  recordRequestOperation(c, "A");
  invalidateRequestListings(c, bucket);
  return c.json({ deleted: true });
});

app.all("/api/*", (c) => c.json({ error: "接口不存在。" }, 404));

// In development Vite serves the UI. After `npm run build`, the API process
// serves the static bundle too, so `npm start` is enough to try the app.
app.use("/*", serveStatic({ root: "./dist" }));
app.get("*", serveStatic({ path: "./dist/index.html" }));

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }

  if (error instanceof VaultError) {
    return c.json({ error: error.message }, error.status as ContentfulStatusCode);
  }

  if (error instanceof ConfigError) {
    return c.json({ error: error.message }, 400);
  }

  if (error instanceof HTTPException) {
    return c.json({ error: error.message }, error.status);
  }

  const name = errorName(error);
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`[r2-lab] ${name || "Error"}: ${detail}`);

  if (name === "InvalidAccessKeyId" || name === "SignatureDoesNotMatch") {
    return c.json(
      { error: "认证失败：检查这个连接的 Access Key / Secret。", detail, code: "credentials" },
      401,
    );
  }
  if (isAccessDenied(error)) {
    return c.json(
      { error: "R2 拒绝了请求：检查 Token 权限和连接绑定的 Bucket。", detail, code: "access_denied" },
      403,
    );
  }
  if (name === "NoSuchBucket") {
    return c.json({ error: "桶不存在，或 Token 没有访问这个桶的权限。", detail }, 404);
  }
  if (name === "NoSuchKey") {
    return c.json({ error: "对象不存在。", detail }, 404);
  }
  if (name === "NoSuchUpload") {
    return c.json({ error: "分片上传不存在或已过期。", detail }, 404);
  }
  if (name === "InvalidPart" || name === "InvalidPartOrder") {
    return c.json(
      { error: "分片校验失败：某个分片的 ETag 或顺序不对，可能没有传成功。", detail },
      400,
    );
  }
  if (name === "EntityTooSmall") {
    return c.json({ error: "分片太小：除最后一片外，每片至少 5 MiB。", detail }, 400);
  }

  return c.json({ error: "R2 请求失败，详情见服务端日志。", detail }, 502);
});

serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`\n  r2-lab api  →  http://127.0.0.1:${info.port}`);


  const status = vaultStatus();
  console.log(
    `  Vault：${status.initialized ? (status.unlocked ? "已解锁" : "已锁定") : "未初始化"}`,
  );
  if (!status.initialized) console.log("  首次打开会引导创建主密码。");
  if (!config.configured) {
    console.log("  .env 里没有默认 R2 凭证；创建 Vault 后可在界面添加连接。");
  }
  console.log("");
});

// Auth is implemented above: password login, HMAC-signed HttpOnly session
// cookie, Origin allowlist for state-changing requests, and login rate
// limiting.
//
// TODO(stage-4): multi-account credentials, audit logs, share-link
// revocation, D1/Postgres metadata, and a Workers deployment. Keep large
// uploads on presigned direct-to-R2 URLs instead of proxying bytes through
// the Worker.
