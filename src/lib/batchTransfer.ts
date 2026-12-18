import type {
  ActivityInput,
  ActivityType,
  BatchTransferItem,
  BatchTransferOrigin,
  BatchTransferResult,
  FileEntry,
  Listing,
  SingleCopyResult,
} from "../types";

export type TransferLocation = {
  connectionId: string;
  bucket: string;
  prefix: string;
};

export type BatchTransferSummary = {
  moved: BatchTransferItem[];
  copied: BatchTransferItem[];
  sourceDeleteFailed: BatchTransferItem[];
  copyFailed: BatchTransferItem[];
  reviewRequired: BatchTransferItem[];
  notStarted: BatchTransferItem[];
  /** Items whose destination object exists (copy succeeded). */
  targetCreated: BatchTransferItem[];
  movedCount: number;
  copiedCount: number;
  targetCreatedCount: number;
  failedCount: number;
};

export type TransferCollision = {
  target: string;
  sources: string[];
};

/** Matches the Rust side: trim, then strip leading/trailing `/`, then add one. */
export function normalizeTransferPrefix(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "");
  return trimmed ? `${trimmed}/` : "";
}

export function destinationForSourceKey(key: string, targetPrefix: string): string {
  const name = key.slice(key.lastIndexOf("/") + 1);
  return `${normalizeTransferPrefix(targetPrefix)}${name}`;
}

/**
 * Destinations shared by more than one source key. Batch copy/move preserves
 * basenames, so `a/x.jpg` and `b/x.jpg` both target `<prefix>x.jpg`.
 */
export function findBatchTransferCollisions(
  keys: string[],
  targetPrefix: string,
): TransferCollision[] {
  const prefix = normalizeTransferPrefix(targetPrefix);
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const key of keys) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const target = `${prefix}${key.slice(key.lastIndexOf("/") + 1)}`;
    const group = groups.get(target) ?? [];
    group.push(key);
    groups.set(target, group);
  }
  return [...groups.entries()]
    .filter(([, sources]) => sources.length > 1)
    .map(([target, sources]) => ({ target, sources }));
}

export function summarizeBatchTransfer(result: BatchTransferResult): BatchTransferSummary {
  const items = result.items ?? [];
  const moved = items.filter((item) => item.status === "moved");
  const copied = items.filter((item) => item.status === "copied");
  const sourceDeleteFailed = items.filter(
    (item) => item.status === "source_delete_failed",
  );
  const copyFailed = items.filter((item) => item.status === "copy_failed");
  const reviewRequired = items.filter((item) => item.status === "review_required");
  const notStarted = items.filter((item) => item.status === "not_started");
  const targetCreated = items.filter(
    (item) =>
      item.status === "copied" ||
      item.status === "moved" ||
      item.status === "source_delete_failed",
  );
  const failedCount = result.move
    ? copyFailed.length + sourceDeleteFailed.length
    : copyFailed.length;
  return {
    moved,
    copied,
    sourceDeleteFailed,
    copyFailed,
    reviewRequired,
    notStarted,
    targetCreated,
    movedCount: moved.length,
    copiedCount: copied.length,
    targetCreatedCount: targetCreated.length,
    failedCount,
  };
}

/** Build the legacy summary fields from the per-item source of truth. */
export function batchTransferResultFromItems(
  items: BatchTransferItem[],
  move: boolean,
  targetBucket: string,
): BatchTransferResult {
  const targetWritten = (status: BatchTransferItem["status"]) =>
    status === "copied" || status === "moved" || status === "source_delete_failed";
  return {
    items,
    copied: items
      .filter((item) => targetWritten(item.status))
      .map((item) => ({ from: item.from, to: item.to })),
    failed: items
      .filter((item) => item.status === "copy_failed")
      .map((item) => ({ key: item.from, error: item.error ?? "" })),
    deleted: items.filter((item) => item.status === "moved").length,
    deleteFailed: items.filter((item) => item.status === "source_delete_failed").length,
    move,
    targetBucket,
  };
}

/**
 * Normalize a single-file copy/move response to the same per-item shape the
 * batch endpoint returns. Older response fixtures without `items` still yield
 * a safe status instead of being treated as a completed move.
 */
export function batchTransferItemsFromSingle(
  response: SingleCopyResult,
  sourceKey: string,
): BatchTransferItem[] {
  if (response.items && response.items.length > 0) return response.items;
  const status = response.sourceDeleteFailed
    ? "source_delete_failed"
    : response.moved
      ? "moved"
      : "copied";
  return [
    {
      from: sourceKey,
      to: response.key,
      status,
      ...(response.error ? { error: response.error } : {}),
    },
  ];
}

function sameLocation(left: TransferLocation, right: TransferLocation): boolean {
  return (
    left.connectionId === right.connectionId &&
    left.bucket === right.bucket &&
    left.prefix === right.prefix
  );
}

export type BatchTransferOutcome = {
  successCount: number;
  incomplete: BatchTransferItem[];
  copyFailedCount: number;
  deleteUnconfirmedCount: number;
  reviewRequiredCount: number;
  notStartedCount: number;
};

/**
 * Summarize what the user still needs to look at. Successful items are never
 * part of `incomplete`; a source-delete failure stays incomplete until the user
 * confirms the source's state.
 */
export function batchTransferOutcome(result: BatchTransferResult): BatchTransferOutcome {
  const summary = summarizeBatchTransfer(result);
  return {
    successCount: result.move ? summary.movedCount : summary.copiedCount,
    incomplete: result.items.filter(
      (item) =>
        item.status === "copy_failed" ||
        item.status === "source_delete_failed" ||
        item.status === "review_required" ||
        item.status === "not_started",
    ),
    copyFailedCount: summary.copyFailed.length,
    deleteUnconfirmedCount: summary.sourceDeleteFailed.length,
    reviewRequiredCount: summary.reviewRequired.length,
    notStartedCount: summary.notStarted.length,
  };
}

export type BatchTransferListingUpdate = {
  listing: Listing;
  /** The target directory needs a fresh listing because a destination's metadata is unknown. */
  needsRefresh: boolean;
};

/**
 * Patch the currently shown listing after a batch transfer. Returns the listing
 * unchanged (and no refresh) when the user has moved to a different location:
 * results from the old task must never delete same-named rows in a new bucket.
 */
export function applyBatchTransferToListing(
  listing: Listing,
  result: BatchTransferResult,
  origin: BatchTransferOrigin,
  targetBucket: string,
  targetPrefix: string,
  current: TransferLocation,
  now = Date.now(),
): BatchTransferListingUpdate | undefined {
  const original: TransferLocation = {
    connectionId: origin.connectionId,
    bucket: origin.bucket,
    prefix: origin.prefix,
  };
  if (!sameLocation(original, current)) return undefined;

  const summary = summarizeBatchTransfer(result);
  const removed = new Set(result.move ? summary.moved.map((item) => item.from) : []);
  let files = result.move
    ? listing.files.filter((file) => !removed.has(file.key))
    : listing.files;

  const normalizedTargetPrefix = normalizeTransferPrefix(targetPrefix);
  const targetIsCurrent =
    targetBucket === current.bucket &&
    normalizedTargetPrefix === normalizeTransferPrefix(current.prefix);
  let needsRefresh = false;

  if (targetIsCurrent) {
    const sourceSizes = new Map(origin.files.map((file) => [file.key, file.size]));
    const additions: FileEntry[] = [];
    const additionKeys = new Set<string>();
    for (const item of summary.targetCreated) {
      if (!item.to.startsWith(normalizedTargetPrefix)) continue;
      const relative = item.to.slice(normalizedTargetPrefix.length);
      if (!relative || relative.includes("/")) continue;
      if (additionKeys.has(item.to)) continue;
      additionKeys.add(item.to);
      const size = sourceSizes.get(item.from);
      if (size === undefined) {
        // Never render an unknown size as 0 B; let the caller re-list instead.
        needsRefresh = true;
        continue;
      }
      additions.push({
        key: item.to,
        name: relative,
        size,
        lastModified: new Date(now).toISOString(),
      });
    }
    if (additions.length > 0) {
      files = files.filter((file) => !additionKeys.has(file.key));
      files = [...files, ...additions];
    }
    if (additions.length > 0 || needsRefresh) {
      files = [...files].sort((left, right) => left.name.localeCompare(right.name));
    }
  }

  return {
    listing: result.move || files !== listing.files ? { ...listing, files } : listing,
    needsRefresh,
  };
}

/**
 * The source and target directories that need a fresh listing after a result.
 * An unconfirmed source deletion cannot be represented from local metadata:
 * the remote source may still exist (delete denied) or may already be gone
 * (timeout after the delete committed). Both the current source view and the
 * target view must therefore re-list instead of trusting the old rows.
 */
export function batchTransferRefreshLocations(
  result: BatchTransferResult,
  origin: BatchTransferOrigin,
  targetBucket: string,
  targetPrefix: string,
): TransferLocation[] {
  const original: TransferLocation = {
    connectionId: origin.connectionId,
    bucket: origin.bucket,
    prefix: origin.prefix,
  };
  const normalizedTargetPrefix = normalizeTransferPrefix(targetPrefix);
  const target: TransferLocation = {
    connectionId: origin.connectionId,
    bucket: targetBucket,
    prefix: normalizedTargetPrefix,
  };
  const summary = summarizeBatchTransfer(result);
  const sourceKeys = new Set(origin.files.map((file) => file.key));
  const unknownTargetMetadata = summary.targetCreated.some((item) => {
    if (!item.to.startsWith(normalizedTargetPrefix)) return false;
    const relative = item.to.slice(normalizedTargetPrefix.length);
    return Boolean(relative) && !relative.includes("/") && !sourceKeys.has(item.from);
  });

  if (sameLocation(original, target)) {
    const needs = summary.sourceDeleteFailed.length > 0 ||
      summary.reviewRequired.length > 0 ||
      unknownTargetMetadata;
    return needs ? [original] : [];
  }

  const locations: TransferLocation[] = [];
  if (summary.sourceDeleteFailed.length > 0 || summary.reviewRequired.length > 0) {
    locations.push(original);
  }
  if (summary.targetCreated.length > 0 || summary.reviewRequired.length > 0) {
    locations.push(target);
  }
  return locations;
}

/**
 * True when the directory currently on screen is one of the related locations
 * whose cached rows can no longer be trusted. A result from an old task must
 * never trigger a refresh of a different connection, bucket or unrelated
 * prefix the user has switched to.
 */
export function batchTransferNeedsRefresh(
  result: BatchTransferResult,
  origin: BatchTransferOrigin,
  targetBucket: string,
  targetPrefix: string,
  current: TransferLocation,
): boolean {
  return batchTransferRefreshLocations(
    result,
    origin,
    targetBucket,
    targetPrefix,
  ).some((location) => sameLocation(location, current));
}

/**
 * Activity records for a transfer result. A source-delete failure is a failed
 * move (the target exists but the source state is unconfirmed), never a
 * successful move. The stage is kept in the error text so the history is
 * actionable; interrupted review items are also recorded as failed.
 */
export function batchTransferActivityEntries(
  result: BatchTransferResult,
  origin: BatchTransferOrigin,
  targetBucket: string,
  activityType?: ActivityType,
): ActivityInput[] {
  const sizes = new Map(origin.files.map((file) => [file.key, file.size]));
  const type: ActivityType = activityType ?? (result.move ? "move" : "copy");
  const entries: ActivityInput[] = [];
  const seen = new Set<string>();
  for (const item of result.items) {
    const identity = `${item.from}\u0000${item.to}\u0000${item.status}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const base = {
      type,
      connectionId: origin.connectionId,
      sourceBucket: origin.bucket,
      sourceKey: item.from,
      bucket: targetBucket,
      key: item.to,
      size: sizes.get(item.from),
    } as const;
    if (item.status === "moved" || item.status === "copied") {
      entries.push({
        ...base,
      });
    } else if (item.status === "copy_failed") {
      entries.push({
        ...base,
        status: "failed",
        error: `复制失败：${item.error ?? "未知错误"}`,
      });
    } else if (item.status === "source_delete_failed") {
      entries.push({
        ...base,
        status: "failed",
        error: item.error
          ? `源文件删除未确认：${item.error}`
          : "目标副本已创建，源文件删除未确认：请核对源文件状态",
      });
    } else if (item.status === "review_required") {
      entries.push({
        ...base,
        status: "failed",
        error: item.error
          ? `目标状态待核对：${item.error}`
          : "批量请求中断，目标状态待核对：请核对目标",
      });
    } else if (item.status === "not_started") {
      entries.push({
        ...base,
        status: "failed",
        error: item.error ? `未执行：${item.error}` : "未执行：前一批请求中断",
      });
    }
  }
  return entries;
}

export function pruneBatchTransferSearchResults(
  results: FileEntry[],
  result: BatchTransferResult,
): FileEntry[] {
  if (!result.move) return results;
  const moved = new Set(
    result.items
      .filter((item) => item.status === "moved")
      .map((item) => item.from),
  );
  if (moved.size === 0) return results;
  const next = results.filter((file) => !moved.has(file.key));
  return next.length === results.length ? results : next;
}

/** Move succeeded for these keys only; copied or failed sources stay selected. */
export function pruneBatchTransferSelection(
  selection: Set<string>,
  result: BatchTransferResult,
): Set<string> {
  if (!result.move) return selection;
  const moved = result.items
    .filter((item) => item.status === "moved")
    .map((item) => item.from)
    .filter((key) => selection.has(key));
  if (moved.length === 0) return selection;
  const next = new Set(selection);
  for (const key of moved) next.delete(key);
  return next;
}
