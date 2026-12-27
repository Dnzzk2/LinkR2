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
export type AppView = "objects" | "local" | "usage" | "activity" | "preferences";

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
  manualAnchorDay?: number;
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
  manualAnchorDay?: number | null;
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
  /** Observed UTC daily peaks / 30. Null means no storage observation. */
  estimatedGBMonths?: number | null;
  sampleDays?: number | null;
  periodSource?: "subscription" | "billable" | "anchor" | "manual" | "unknown";
  /** Only a safe reason code is returned. A transient error may retain confirmed dates. */
  periodIssue?: "noToken" | "accessDenied" | "timeout" | "unavailable" | "noR2"
    | "noCurrentPeriod" | "conflictingPeriods" | null;
  asOf?: string;
  legacyOverlap?: boolean;
  truncated?: boolean;
  objectCount: number;
  classA: number | null;
  classB: number | null;
  totalOps: number | null;
  bucketCount: number;
  /** Per-bucket storage snapshots when Cloudflare Analytics is the source. */
  buckets?: Array<{
    name: string;
    storageBytes: number;
    objectCount: number;
    estimatedGBMonths?: number | null;
    sampleDays?: number | null;
  }>;
  periodStart: string | null;
  /** Exclusive end of the billing window, independent of the sample time. */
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
  /** Server-provided code when available; details may show it. */
  errorCode?: string;
  /** Failure summaries merge by batch, never by filename. */
  batchId?: string;
  batchTotal?: number;
};

/** A resume claim: existing reservations for this upload should not be counted twice. */
export type UploadReservationClaim = {
  key: string;
  /** Multipart uploadId, or empty to claim the single-PUT placeholder for the key. */
  uploadId?: string;
};

/** Read-only quota preview from the Rust quota evaluator. */
export type UploadPreview = {
  /** Allowed with the expected upload bytes added. Use for the final write check. */
  allowed: boolean;
  /** Allowed without the new expected bytes; conflicts may still reduce the batch. */
  eligible: boolean;
  reason: string | null;
  usageKnown: boolean;
  storageKnown: boolean;
  /** Projected worst utilization percentage, including expected bytes; null when usage is unknown. */
  worstPercent: number | null;
  storagePercent: number;
  classAPercent: number;
  classBPercent: number;
  storageBytes: number;
  reservedBytes: number;
  pendingBytes: number;
  /** Reservation bytes already owned by this resumed upload and credited once. */
  creditedBytes: number;
  accountKey: string;
};

export type BatchTransferItemStatus =
  | "copied"
  | "moved"
  | "copy_failed"
  | "source_delete_failed"
  /** The batch request was interrupted after it was sent; inspect the target. */
  | "review_required"
  /** A later batch was never sent because an earlier batch was interrupted. */
  | "not_started";

export type BatchTransferItem = {
  from: string;
  to: string;
  status: BatchTransferItemStatus;
  error?: string;
};

/**
 * Response from POST /objects/copy. `items` is the source of truth; the
 * legacy summary fields are kept for callers that still read them.
 */
export type BatchTransferResult = {
  items: BatchTransferItem[];
  copied: Array<{ from: string; to: string }>;
  failed: Array<{ key: string; error: string }>;
  deleted: number;
  deleteFailed: number;
  move: boolean;
  targetBucket: string;
};

/** Response from POST /objects/object/copy. `items` is authoritative. */
export type SingleCopyResult = {
  key: string;
  bucket: string;
  moved: boolean;
  copied?: boolean;
  sourceDeleteFailed?: boolean;
  error?: string;
  items?: BatchTransferItem[];
};

/** Location and metadata captured when a batch transfer was submitted. */
export type BatchTransferOrigin = {
  connectionId: string;
  bucket: string;
  prefix: string;
  files: FileEntry[];
};

export type DeleteObjectsResult = {
  deleted: string[];
  errors: Array<{ key?: string; code?: string; message?: string; retryable?: boolean }>;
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

export type UsageRange = "24h" | "7d" | "14d" | "30d" | "mtd";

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
  /** Original bucket/key for move, copy, and rename operations. */
  sourceBucket?: string;
  sourceKey?: string;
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
  /** Present on new move/copy/rename records; older records may not have it. */
  sourceBucket?: string;
  sourceKey?: string;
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
  /** Default target directory (also the quick-upload prefix). */
  prefix: string;
  /** Legacy combined directory + filename template. Empty for new configs. */
  pathTemplate: string;
  /** New filename-only rule, used when `pathTemplate` is empty. */
  fileNameTemplate: string;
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
  linkFormat: "url" | "markdown" | "html";
  size: number;
  originalSize: number;
  contentType: string;
  uploadedAt: string;
  targetDirectory: string;
};

export type QuickUploadTarget = {
  connectionId: string;
  bucket: string;
  directory: string;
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

export type LocalSpaceSummary = {
  id: string;
  name: string;
  rootPath: string;
  createdAt: string;
  exists: boolean;
};

export type UploadReceipt = {
  processed?: boolean;
  uploadId?: string;
  connectionId: string;
  bucket: string;
  key: string;
  url: string;
  formattedLink: string;
  isPresigned: boolean;
  isPublicHost: boolean;
  uploadedAt: string;
  etag?: string;
};

export type LocalFolderEntry = {
  version?: string;
  relativePath: string;
  name: string;
};

export type LocalFileEntry = {
  metadataPending?: boolean;
  version?: string;
  fingerprint?: string;
  relativePath: string;
  name: string;
  size: number;
  lastModified: string;
  contentType: string;
  width?: number;
  height?: number;
  sourcePageUrl?: string;
  sourceTitle?: string;
  capturedAt?: string;
  locallyModified?: boolean;
  uploads: UploadReceipt[];
};

export type LocalListing = {
  space: {
    id: string;
    name: string;
    rootPath: string;
    createdAt: string;
  };
  subpath: string;
  exists: boolean;
  folders: LocalFolderEntry[];
  files: LocalFileEntry[];
  manualOrder?: string[];
};

export type LocalReceiptMatch = {
  keys: string[];
  fingerprint: string;
  spaceId: string;
  spaceName: string;
  relativePath: string;
  name: string;
  exists: boolean;
};

export type PromotedLocalItem = {
  relativePath: string;
  connectionId: string;
  bucket: string;
  key: string;
  url: string;
  formattedLink: string;
  isPresigned: boolean;
  isPublicHost: boolean;
  trashedLocal: boolean;
  reusedExisting: boolean;
};

export type LocalPromoteResult = {
  items: PromotedLocalItem[];
  errors: Array<{ path: string; message: string }>;
  warnings: Array<{ path: string; message: string }>;
  clipboardText: string;
  copied: boolean;
};
