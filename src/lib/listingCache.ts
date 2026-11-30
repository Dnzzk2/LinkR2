import type { Listing } from "@/types";

export const LISTING_CACHE_TTL_MS = 30_000;

export function listingCacheKey(
  connectionId: string,
  bucket: string,
  prefix: string,
): string {
  return `${connectionId}:${bucket}:${prefix}`;
}

export class ListingCache {
  private readonly entries = new Map<string, { listing: Listing; fetchedAt: number }>();
  private readonly ttlMs: number;

  constructor(ttlMs = LISTING_CACHE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  get(key: string, now = Date.now()): Listing | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (now - entry.fetchedAt >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return entry.listing;
  }

  set(key: string, listing: Listing, now = Date.now()): void {
    this.entries.set(key, { listing, fetchedAt: now });
  }

  patch(key: string, listing: Listing, now = Date.now()): void {
    this.entries.set(key, { listing, fetchedAt: now });
  }

  clear(): void {
    this.entries.clear();
  }
}

export class GenerationTracker {
  private value = 0;

  current(): number {
    return this.value;
  }

  bump(): number {
    this.value += 1;
    return this.value;
  }

  isCurrent(token: number): boolean {
    return token === this.value;
  }
}
