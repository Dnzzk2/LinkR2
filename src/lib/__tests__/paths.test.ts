import test from "node:test";
import assert from "node:assert/strict";
import {
  baseOf,
  bucketAliasOf,
  bucketDisplayName,
  buildPublicUrl,
  downloadRelativePath,
  folderAncestors,
  normalizeDroppedPath,
  parentOf,
  resolvePublicBaseUrl,
} from "../paths";

test("parentOf, baseOf, and folderAncestors handle nested and root keys", () => {
  assert.equal(parentOf("a/b/c.txt"), "a/b/");
  assert.equal(parentOf("a/b"), "a/");
  assert.equal(parentOf("a.txt"), "");
  assert.equal(baseOf("a/b/c.txt"), "c.txt");
  assert.equal(baseOf("a/b"), "b");
  assert.deepEqual(folderAncestors("a/b/c.txt"), ["a/b/", "a/"]);
  assert.deepEqual(folderAncestors("a.txt"), []);
});

test("downloadRelativePath keeps the basename for single files and structure for batches", () => {
  assert.equal(
    downloadRelativePath("photos/2026/cover.png", "photos/", false),
    "cover.png",
  );
  assert.equal(
    downloadRelativePath("photos/2026/cover.png", "photos/", true),
    "2026/cover.png",
  );
  assert.equal(
    downloadRelativePath("photos/2026/cover.png", "photos", true),
    "2026/cover.png",
  );
  assert.equal(
    downloadRelativePath("photos/2026/cover.png", "other/", true),
    "cover.png",
  );
  assert.equal(
    downloadRelativePath("photos/2026/cover.png", "", true),
    "photos/2026/cover.png",
  );
});

test("normalizeDroppedPath cleans leading slashes and collapses duplicate separators", () => {
  assert.equal(normalizeDroppedPath("/folder/sub/file.png"), "folder/sub/file.png");
  assert.equal(normalizeDroppedPath("///a//b//c.txt"), "a/b/c.txt");
});

test("buildPublicUrl encodes path segments without double slashes", () => {
  assert.equal(
    buildPublicUrl("https://cdn.example.com/", "/photos/my pic (1).png"),
    "https://cdn.example.com/photos/my%20pic%20(1).png",
  );
  assert.equal(
    buildPublicUrl("https://cdn.example.com/assets", "nested/file#1.txt"),
    "https://cdn.example.com/assets/nested/file%231.txt",
  );
});

test("resolvePublicBaseUrl, bucketAliasOf, and bucketDisplayName apply overrides cleanly", () => {
  const conn = {
    publicBaseUrl: "https://fallback.example.com",
    publicBaseUrls: {
      media: "https://media.example.com",
    },
    bucketAliases: {
      media: "  Production Assets  ",
      blank: "   ",
    },
  };

  assert.equal(resolvePublicBaseUrl(conn, "media"), "https://media.example.com");
  assert.equal(resolvePublicBaseUrl(conn, "other"), "https://fallback.example.com");
  assert.equal(bucketAliasOf(conn, "media"), "Production Assets");
  assert.equal(bucketAliasOf(conn, "blank"), undefined);
  assert.equal(bucketDisplayName(conn, "media"), "Production Assets");
  assert.equal(bucketDisplayName(conn, "blank"), "blank");
});
