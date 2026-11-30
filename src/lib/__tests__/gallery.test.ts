import test from "node:test";
import assert from "node:assert/strict";
import { adjacentFiles, findFileIndex, stepGalleryIndex } from "../gallery";
import {
  PREVIEW_URL_TTL_MS,
  clearPreviewCache,
  getCachedPreviewUrl,
  previewCacheKey,
  setCachedPreviewUrl,
} from "../previewCache";
import type { FileEntry } from "../../types";

function makeFiles(count: number): FileEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `photos/img-${i}.png`,
    name: `img-${i}.png`,
    size: 1000 + i,
    lastModified: "2026-11-30T00:00:00Z",
    etag: `etag-${i}`,
  }));
}

test("findFileIndex and stepGalleryIndex wrap cleanly forward and backward", () => {
  const files = makeFiles(4);
  assert.equal(findFileIndex(files, files[2]!), 2);
  assert.equal(findFileIndex(files, null), -1);

  assert.equal(stepGalleryIndex(4, 0, -1), 3);
  assert.equal(stepGalleryIndex(4, 3, 1), 0);
  assert.equal(stepGalleryIndex(4, 1, 1), 2);
  assert.equal(stepGalleryIndex(0, 0, 1), -1);
});

test("adjacentFiles picks next and previous neighbors without duplicates", () => {
  const one = makeFiles(1);
  assert.deepEqual(adjacentFiles(one, 0), []);

  const two = makeFiles(2);
  assert.deepEqual(
    adjacentFiles(two, 0).map((f) => f.key),
    ["photos/img-1.png"],
  );

  const four = makeFiles(4);
  assert.deepEqual(
    adjacentFiles(four, 0).map((f) => f.key),
    ["photos/img-1.png", "photos/img-3.png"],
  );
});

test("previewCache stores presigned URLs until TTL expires or clearPreviewCache runs", () => {
  clearPreviewCache();
  const [file] = makeFiles(1);
  const key = previewCacheKey("conn-1", "media", file!);

  setCachedPreviewUrl(key, "https://signed.example/a", 10_000, PREVIEW_URL_TTL_MS);
  assert.equal(
    getCachedPreviewUrl(key, 10_000 + PREVIEW_URL_TTL_MS - 1),
    "https://signed.example/a",
  );
  assert.equal(getCachedPreviewUrl(key, 10_000 + PREVIEW_URL_TTL_MS), null);

  setCachedPreviewUrl(key, "https://signed.example/b", 20_000, 60_000);
  clearPreviewCache();
  assert.equal(getCachedPreviewUrl(key, 20_001), null);
});
