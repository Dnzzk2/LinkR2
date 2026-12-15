export type BiometricsStatus = {
  supported: boolean;
  enabled: boolean;
  biometryType: "touchId" | "faceId" | "opticId" | "none";
};

export type VaultStatus = {
  initialized: boolean;
  unlocked: boolean;
  biometrics?: BiometricsStatus;
};

/** Top-level screens: the file browser doubles as the overview when no bucket is open. */
export type AppView = "objects" | "usage" | "activity" | "preferences";

export type ConnectionHealth = "unknown" | "testing" | "ok" | "error";

/**
 * `list_buckets_denied` is the common, benign case: the token is scoped to one
 * bucket, so R2 refuses ListBuckets. It is a missing setting, not a fault.
 */
export type ConnectionIssueCode =
  | "list_buckets_denied"
  | "access_denied"
  | "credentials"
  | "network"
  | "unknown";

/** Which repair path the fix dialog opens on. */
export type ConnectionFixMode = "bucket" | "token";

export type ConnectionIssue = {
  code: ConnectionIssueCode;
  message: string;
};

/** Progress of the streamed ZIP download shown in the corner notice. */
export type ArchiveJob = {
  count: number;
  bytes: number;
  status: "running" | "error";
  error?: string;
};

export type AuthStatus = {
  required: boolean;
  authenticated: boolean;
  vault?: VaultStatus;
};

export type ConnectionQuota = {
  storageGB: number;
  classA: number;
  classB: number;
};

export type QuotaPolicy = {
  blockUploads: boolean;
  blockCopies: boolean;
  blockDownloads: boolean;
  blockLists: boolean;
  blockOnStorage: boolean;
  blockOnClassA: boolean;
  blockOnClassB: boolean;
  warningPercent: number;
  hardPercent: number;
  unknownUsage: "allow" | "block";
};

export type ConnectionInfo = {
  id: string;
  name: string;
  accountId?: string;
  accountKey: string;
  accountLabel?: string;
  endpoint: string;
  region: string;
  bucket?: string;
  quota: ConnectionQuota;
  hasAnalyticsToken: boolean;
  /** Public HTTP prefix used to build permanent links, e.g. https://cdn.example.com */
  publicBaseUrl?: string;
  /** Per-bucket public HTTP prefixes (takes precedence over legacy `publicBaseUrl`). */
  publicBaseUrls?: Record<string, string>;
  /** Local-only friendly display aliases per bucket name. */
  bucketAliases?: Record<string, string>;
  createdAt: string;
};

export type ConnectionInput = {
  name?: string;
  accountLabel?: string;
  accountId?: string;
  endpoint: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  deriveS3FromToken?: boolean;
  bucket?: string;
  quota?: Partial<ConnectionQuota>;
  analyticsToken?: string;
  publicBaseUrl?: string;
  publicBaseUrls?: Record<string, string>;
  bucketAliases?: Record<string, string>;
};

export type UsagePoint = {
  t: string;
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
};

export type Usage = {
  source: "cloudflare" | "local";
  series?: UsagePoint[];
  storageBytes: number;
  averageStorageBytes?: number;
  objectCount: number;
  classA: number | null;
  classB: number | null;
  totalOps: number;
  bucketCount: number;
  periodStart: string | null;
  periodEnd: string | null;
};

export type BucketInfo = {
  name: string;
  creationDate?: string;
};

export type FolderEntry = {
  prefix: string;
  name: string;
};

export type FileEntry = {
  key: string;
  name: string;
  size: number;
  lastModified: string;
  etag?: string;
};

export type Listing = {
  prefix: string;
  folders: FolderEntry[];
  files: FileEntry[];
  nextToken?: string;
};

export type MultipartPart = {
  partNumber: number;
  etag: string;
  size: number;
  lastModified: string;
};

export type UploadItem = {
  id: string;
  name: string;
  key: string;
  progress: number;
  startedAt?: number;
  size?: number;
  bucket?: string;
  connectionId?: string;
  prefix?: string;
  file?: File;
  status: "uploading" | "done" | "error" | "canceled";
  mode: "single" | "multipart";
  detail?: string;
  error?: string;
};

export type DeleteObjectsResult = {
  deleted: string[];
  errors: Array<{ key?: string; code?: string; message?: string }>;
};

export type FileKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "markdown"
  | "csv"
  | "json"
  | "code"
  | "text"
  | "xlsx"
  | "docx"
  | "html"
  | "zip"
  | "archive"
  | "other";

export type UsageRange = "24h" | "7d" | "30d" | "90d" | "mtd";

export type UsageMetricsPoint = {
  t: string;
  storageBytes: number;
  objectCount: number;
  classA: number;
  classB: number;
  bytesUpload: number;
  bytesDownload: number;
};

export type UsageMetrics = {
  source: "cloudflare";
  range: UsageRange;
  periodStart: string;
  periodEnd: string;
  points: UsageMetricsPoint[];
  storageAverage: number;
  storageCurrent: number;
  objectCount: number;
  classA: number;
  classB: number;
  bytesUpload: number;
  bytesDownload: number;
};

export type OverviewConnection = {
  id: string;
  name: string;
  accountKey: string;
  accountId?: string;
  accountLabel?: string;
  bucketCount: number;
  hasAnalytics: boolean;
  error?: string;
};

export type OverviewBucket = {
  name: string;
  connectionId: string;
  connectionName: string;
  creationDate?: string;
  storageBytes: number | null;
  objectCount: number | null;
};

export type OverviewActivity = {
  date: string;
  classA: number;
  classB: number;
};

export type OverviewAction = {
  action: string;
  requests: number;
};

export type Overview = {
  asOf: string;
  range: UsageRange;
  connections: OverviewConnection[];
  buckets: OverviewBucket[];
  totals: {
    connections: number;
    buckets: number;
    objects: number | null;
    storageBytes: number | null;
    accountsWithAnalytics: number;
    accountsTotal: number;
  };
  activity: OverviewActivity[];
  actions: OverviewAction[];
  storage?: Array<{ date: string; bytes: number }>;
  objects?: Array<{ date: string; objects: number }>;
  partial?: boolean;
};

export type ActivityType =
  | "upload"
  | "download"
  | "delete"
  | "rename"
  | "copy"
  | "move"
  | "mkdir"
  | "archive";

export type ActivityInput = {
  type: ActivityType;
  status?: "success" | "failed";
  connectionId: string;
  bucket: string;
  key?: string;
  size?: number;
  count?: number;
  error?: string;
};

export type ActivityEvent = {
  id: string;
  at: string;
  type: ActivityType;
  status: "success" | "failed";
  connectionId: string;
  bucket: string;
  key?: string;
  size?: number;
  count?: number;
  error?: string;
};

export type ThumbnailCacheStats = {
  count: number;
  bytes: number;
  maxBytes: number;
  maxEntries: number;
  maxAgeDays: number;
};

export type QuickUploadConfig = {
  enabled: boolean;
  connectionId: string;
  bucket: string;
  prefix: string;
  pathTemplate: string;
  outputFormat: "original" | "webp" | "jpeg";
  quality: number;
  maxWidth: number;
  stripExif: boolean;
  linkFormat: "url" | "markdown" | "html";
  shortcutEnabled: boolean;
  shortcut: string;
};

export type QuickUploadItem = {
  id: string;
  connectionId: string;
  bucket: string;
  key: string;
  url: string;
  formattedLink: string;
  isPresigned: boolean;
  size: number;
  originalSize: number;
  contentType: string;
  uploadedAt: string;
};

export type QuickUploadResult = {
  items: QuickUploadItem[];
  clipboardText: string;
};

export type VaultBackupVerifyResult = {
  ok: boolean;
  connectionCount: number;
  format: string;
  exportedAt?: string | null;
};
