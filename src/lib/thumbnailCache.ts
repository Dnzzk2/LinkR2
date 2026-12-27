import type { FileEntry } from "@/types";

let cacheEpoch = 0;

/** Bump cache epoch after manual clear or vault lock so Grid tiles refetch cleanly. */
export function bumpThumbnailCacheEpoch(): void {
  cacheEpoch += 1;
}

/** Canonical object version matching backend `objects` listing reconciliation. */
export function thumbnailVersionOf(file: FileEntry): string {
  return file.etag ?? `${file.lastModified}:${file.size}`;
}

/** Same-origin local encrypted thumbnail endpoint URL for a Grid image tile. */
export function thumbnailUrl(
  connectionId: string,
  bucket: string,
  file: FileEntry,
): string {
  const version = thumbnailVersionOf(file);
  const params = new URLSearchParams({
    key: file.key,
    v: version,
  });
  if (connectionId) params.set("connection", connectionId);
  if (cacheEpoch > 0) params.set("e", String(cacheEpoch));
  return `/preview-media/buckets/${encodeURIComponent(bucket)}/thumbnail?${params.toString()}`;
}
