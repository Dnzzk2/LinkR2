import type { FileEntry } from "@/types";

// Preview text is cached in memory only: fast re-open, no plaintext on disk.
const MAX_ENTRIES = 20;
const MAX_CHARS = 4_000_000;
const cache = new Map<string, string>();

export function previewCacheKey(
  connectionId: string,
  bucket: string,
  file: FileEntry,
): string {
  const version = file.etag ?? `${file.lastModified}:${file.size}`;
  return `${connectionId}:${bucket}:${file.key}:${version}`;
}

export function getCachedPreview(key: string): string | null {
  const value = cache.get(key);
  if (value === undefined) return null;
  // Refresh LRU order.
  cache.delete(key);
  cache.set(key, value);
  return value;
}

export function setCachedPreview(key: string, text: string): void {
  if (text.length > MAX_CHARS) return;
  cache.delete(key);
  cache.set(key, text);
  let total = 0;
  for (const value of cache.values()) total += value.length;
  while (cache.size > MAX_ENTRIES || total > MAX_CHARS) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    total -= cache.get(oldest)?.length ?? 0;
    cache.delete(oldest);
  }
}

export function clearPreviewCache(): void {
  cache.clear();
}
