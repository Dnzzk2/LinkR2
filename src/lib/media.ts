import { desktopFetch } from "./desktopAccess";

// The public /media/ directory contains bundled artwork. Private previews
// use a different namespace with per-resource grants bound to the session.
const CACHE_TTL = 5 * 60_000;
const MAX_CACHED = 1024;
const MAX_BATCH = 128;
type Pending = { resource: string; resolve: (url: string) => void; reject: (cause: unknown) => void };
const cache = new Map<string, { url: string; expires: number }>();
const inflight = new Map<string, Promise<string>>();
let queue: Pending[] = [];
let generation = 0;

export function clearMediaGrants() {
  generation += 1;
  cache.clear();
  inflight.clear();
  for (const item of queue) item.reject(new DOMException("Locked", "AbortError"));
  queue = [];
}

export function cachedMediaUrl(resource: string): string | null {
  const hit = cache.get(resource);
  if (!hit || hit.expires <= Date.now()) return null;
  return hit.url;
}

async function issue(batch: Pending[], epoch: number) {
  try {
    const response = await desktopFetch("/api/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch.map((entry) => entry.resource)),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const urls: unknown = await response.json();
    if (!Array.isArray(urls) || urls.length !== batch.length ||
        urls.some((url, index) => typeof url !== "string" || !url.startsWith(batch[index].resource + "&grant="))) {
      throw new Error("Invalid media grant");
    }
    if (epoch !== generation) throw new DOMException("Locked", "AbortError");
    batch.forEach(({ resource, resolve }, i) => {
      cache.set(resource, { url: urls[i], expires: Date.now() + CACHE_TTL });
      if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
      resolve(urls[i]);
    });
  } catch (cause) {
    batch.forEach(({ reject }) => reject(cause));
  } finally {
    if (epoch === generation) batch.forEach(({ resource }) => inflight.delete(resource));
  }
}

// Batch all visible thumbnails in a render pass to avoid a round trip per tile.
function flush() {
  const pending = queue;
  queue = [];
  for (let i = 0; i < pending.length; i += MAX_BATCH) {
    void issue(pending.slice(i, i + MAX_BATCH), generation);
  }
}

export function mediaUrl(resource: string): Promise<string> {
  if (!resource.startsWith("/preview-media/")) return Promise.reject(new Error("Invalid media path"));
  const existing = cachedMediaUrl(resource);
  if (existing) return Promise.resolve(existing);
  const pending = inflight.get(resource);
  if (pending) return pending;
  const promise = new Promise<string>((resolve, reject) => {
    if (!queue.length) queueMicrotask(flush);
    queue.push({ resource, resolve, reject });
  });
  inflight.set(resource, promise);
  return promise;
}

export class PreviewTooLarge extends Error {}

/** Enforce the parser limit even if an object grew since it was listed or
 * a storage provider ignores Range and streams an unbounded response. */
export async function previewBytes(url: string, limit: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(url, {
    signal,
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    headers: { Range: `bytes=0-${limit}` },
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || `HTTP ${response.status}`);
  }
  const total = response.headers.get("content-range")?.split("/").pop();
  if (Number(total) > limit || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new PreviewTooLarge();
  }
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new PreviewTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result.buffer;
}
