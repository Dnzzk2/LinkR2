import test from "node:test";
import assert from "node:assert/strict";
import {
  GenerationTracker,
  LISTING_CACHE_TTL_MS,
  ListingCache,
  listingCacheKey,
} from "../listingCache";
import type { Listing } from "../../types";

function makeListing(prefix: string, fileCount = 1): Listing {
  return {
    prefix,
    folders: [{ prefix: `${prefix}sub/`, name: "sub" }],
    files: Array.from({ length: fileCount }, (_, i) => ({
      key: `${prefix}file-${i}.txt`,
      name: `file-${i}.txt`,
      size: 128 + i,
      lastModified: "2026-11-30T00:00:00Z",
    })),
  };
}

test("listingCacheKey namespaces connection, bucket, and prefix", () => {
  assert.equal(
    listingCacheKey("conn-1", "assets", "photos/"),
    "conn-1:assets:photos/",
  );
  assert.notEqual(
    listingCacheKey("conn-1", "assets", "a/b/"),
    listingCacheKey("conn-1", "archive", "a/b/"),
  );
});

test("ListingCache serves fresh entries within TTL and expires stale ones", () => {
  const cache = new ListingCache(LISTING_CACHE_TTL_MS);
  const key = listingCacheKey("c1", "b1", "");
  const listing = makeListing("");

  cache.set(key, listing, 1_000);
  assert.deepEqual(cache.get(key, 1_000 + LISTING_CACHE_TTL_MS - 1), listing);
  assert.equal(cache.get(key, 1_000 + LISTING_CACHE_TTL_MS + 1), null);
});

test("ListingCache.patch refreshes timestamp and replaces listing", () => {
  const cache = new ListingCache(1_000);
  const key = listingCacheKey("c1", "b1", "docs/");
  cache.set(key, makeListing("docs/", 1), 100);

  const updated = makeListing("docs/", 3);
  cache.patch(key, updated, 900);
  assert.deepEqual(cache.get(key, 1_500), updated);

  cache.clear();
  assert.equal(cache.get(key, 1_500), null);
});

test("GenerationTracker invalidates previous location tokens on bump", () => {
  const tracker = new GenerationTracker();
  const initial = tracker.current();
  assert.equal(tracker.isCurrent(initial), true);

  const next = tracker.bump();
  assert.notEqual(next, initial);
  assert.equal(tracker.isCurrent(initial), false);
  assert.equal(tracker.isCurrent(next), true);
});

test("stale listing requests cannot own the current loading state", () => {
  const tracker = new GenerationTracker();
  const requestGeneration = tracker.current();

  tracker.bump();

  assert.equal(tracker.isCurrent(requestGeneration), false);
  assert.equal(tracker.isCurrent(tracker.current()), true);
});
