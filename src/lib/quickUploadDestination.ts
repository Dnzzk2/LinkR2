import type {
  ConnectionInfo,
  QuickUploadConfig,
  QuickUploadItem,
  QuickUploadTarget,
} from "../types";
import { bucketDisplayName } from "./paths";

export type UploadBucketOption = {
  connectionId: string;
  bucket: string;
  label: string;
};

/**
 * Directory prefixes are stored with one trailing slash, except for the bucket
 * root which is the empty string. Ignore dot segments so a picker path can
 * never escape the selected folder through a hand-written value.
 */
export function normalizeUploadDirectory(raw: string): string {
  const segments = raw
    .trim()
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    );
  return segments.length > 0 ? `${segments.join("/")}/` : "";
}

/** Display form without the bookkeeping trailing slash. */
export function displayUploadDirectory(directory: string): string {
  return directory.replace(/^\/+|\/+$/g, "");
}

export function destinationKey(target: QuickUploadTarget): string {
  return `${target.connectionId}\u0000${target.bucket}\u0000${normalizeUploadDirectory(target.directory)}`;
}

export function sameDestination(
  left: QuickUploadTarget | null | undefined,
  right: QuickUploadTarget | null | undefined,
): boolean {
  if (!left || !right) return left === right;
  return destinationKey(left) === destinationKey(right);
}

/** The saved default for the global shortcut and the main window. */
export function defaultDestination(
  config: QuickUploadConfig | null,
): QuickUploadTarget | null {
  if (!config?.connectionId || !config.bucket) return null;
  return {
    connectionId: config.connectionId,
    bucket: config.bucket,
    directory: normalizeUploadDirectory(config.prefix),
  };
}

/** Temporary selection wins for the next tray upload only. */
export function activeDestination(
  temporary: QuickUploadTarget | null,
  config: QuickUploadConfig | null,
): QuickUploadTarget | null {
  return temporary ?? defaultDestination(config);
}

export function bucketOptionValue(
  option: Pick<UploadBucketOption, "connectionId" | "bucket">,
): string {
  return `${option.connectionId}::${option.bucket}`;
}

export function bucketOptionLabel(
  target: QuickUploadTarget,
  options: UploadBucketOption[],
  connections: ConnectionInfo[],
): string {
  const exact = options.find(
    (option) =>
      option.connectionId === target.connectionId && option.bucket === target.bucket,
  );
  if (exact) return exact.label;
  const connection = connections.find((item) => item.id === target.connectionId);
  if (!connection) return target.bucket || "—";
  const display = bucketDisplayName(connection, target.bucket);
  return connections.length > 1 ? `${connection.name} / ${display}` : display;
}

/** Short bucket label for the narrow tray destination bar. */
export function bucketNameLabel(
  target: QuickUploadTarget,
  connections: ConnectionInfo[],
): string {
  const connection = connections.find((item) => item.id === target.connectionId);
  return connection ? bucketDisplayName(connection, target.bucket) : target.bucket || "—";
}

/**
 * Add destination buckets that came from the main window or recent history to
 * the connection-fetched choices, preserving the first label we have for each.
 */
export function mergeBucketOptions(
  options: UploadBucketOption[],
  targets: Array<QuickUploadTarget | null>,
  connections: ConnectionInfo[],
): UploadBucketOption[] {
  const result = [...options];
  const seen = new Set(result.map(bucketOptionValue));
  for (const target of targets) {
    if (!target) continue;
    const value = bucketOptionValue(target);
    if (seen.has(value)) continue;
    seen.add(value);
    result.push({
      connectionId: target.connectionId,
      bucket: target.bucket,
      label: bucketOptionLabel(target, options, connections),
    });
  }
  return result;
}

export function parentUploadDirectory(directory: string): string {
  const normalized = normalizeUploadDirectory(directory);
  if (!normalized) return "";
  const segments = normalized.slice(0, -1).split("/");
  segments.pop();
  return segments.length > 0 ? `${segments.join("/")}/` : "";
}

/** Breadcrumb entries below the bucket root, with cumulative prefixes. */
export function uploadDirectoryTrail(
  directory: string,
): Array<{ label: string; prefix: string }> {
  const normalized = normalizeUploadDirectory(directory);
  if (!normalized) return [];
  const segments = normalized.slice(0, -1).split("/");
  return segments.map((label, index) => ({
    label,
    prefix: `${segments.slice(0, index + 1).join("/")}/`,
  }));
}

/**
 * Unique base directories from recent successful uploads. New history items
 * carry the selected base directory even when a legacy template added folders;
 * old in-memory items fall back to the key's parent.
 */
export function recentDestinations(
  items: QuickUploadItem[],
  limit = 3,
): QuickUploadTarget[] {
  const seen = new Set<string>();
  const result: QuickUploadTarget[] = [];
  for (const item of items) {
    const directory =
      typeof item.targetDirectory === "string"
        ? item.targetDirectory
        : item.key.includes("/")
          ? item.key.slice(0, item.key.lastIndexOf("/") + 1)
          : "";
    const target: QuickUploadTarget = {
      connectionId: item.connectionId,
      bucket: item.bucket,
      directory: normalizeUploadDirectory(directory),
    };
    const key = destinationKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(target);
    if (result.length >= limit) break;
  }
  return result;
}
