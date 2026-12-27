import assert from "node:assert/strict";
import test from "node:test";

import type { LocalFileEntry, LocalFolderEntry } from "@/types";
import {
  computeReorderedNames,
  filterAndSortLocalFiles,
  filterAndSortLocalFolders,
  summarizeLocalDirectory,
  toggleSortField,
} from "../localSort";

const mkFile = (overrides: Partial<LocalFileEntry>): LocalFileEntry => ({
  relativePath: "a.png",
  name: "a.png",
  size: 100,
  lastModified: "2026-12-20T10:00:00Z",
  contentType: "image/png",
  uploads: [],
  ...overrides,
});

test("toggleSortField flips direction for active field and picks natural defaults for new fields", () => {
  const s1 = toggleSortField({ field: "modified", dir: "desc" }, "modified");
  assert.deepEqual(s1, { field: "modified", dir: "asc" });

  const s2 = toggleSortField(s1, "name");
  assert.deepEqual(s2, { field: "name", dir: "asc" });

  const s3 = toggleSortField(s2, "size");
  assert.deepEqual(s3, { field: "size", dir: "desc" });
});

test("filterAndSortLocalFiles supports natural name order, size/type/time sort, and read-only cloud receipt filter", () => {
  const uploadedReceipt = {
    connectionId: "c1",
    bucket: "assets",
    key: "k.png",
    url: "https://cdn.example/k.png",
    formattedLink: "https://cdn.example/k.png",
    isPresigned: false,
    isPublicHost: true,
    uploadedAt: "2026-12-21T00:00:00Z",
  };
  const files: LocalFileEntry[] = [
    mkFile({ relativePath: "img-10.png", name: "img-10.png", size: 500, lastModified: "2026-12-21T01:00:00Z" }),
    mkFile({
      relativePath: "img-2.jpg",
      name: "img-2.jpg",
      size: 200,
      lastModified: "2026-12-22T01:00:00Z",
      contentType: "image/jpeg",
      uploads: [uploadedReceipt],
    }),
    mkFile({
      relativePath: "clip.mp4",
      name: "clip.mp4",
      size: 9000,
      lastModified: "2026-12-19T01:00:00Z",
      contentType: "video/mp4",
    }),
  ];

  // Natural name ascending: clip -> img-2 -> img-10
  const byName = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "name", dir: "asc" },
    cloudFilter: "all",
  });
  assert.deepEqual(
    byName.map((f) => f.name),
    ["clip.mp4", "img-2.jpg", "img-10.png"],
  );

  // Size descending
  const bySize = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "size", dir: "desc" },
    cloudFilter: "all",
  });
  assert.deepEqual(
    bySize.map((f) => f.name),
    ["clip.mp4", "img-10.png", "img-2.jpg"],
  );

  // Type ascending: images before video
  const byType = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "type", dir: "asc" },
    cloudFilter: "all",
  });
  assert.equal(byType[2]?.name, "clip.mp4");

  // Cloud receipt filter
  const uploadedOnly = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "modified", dir: "desc" },
    cloudFilter: "uploaded",
    statusByPath: new Map([["img-2.jpg", "uploaded"]]),
  });
  assert.deepEqual(
    uploadedOnly.map((f) => f.name),
    ["img-2.jpg"],
  );

  const localOnly = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "modified", dir: "desc" },
    cloudFilter: "local_only",
  });
  assert.deepEqual(
    localOnly.map((f) => f.name),
    ["img-10.png", "clip.mp4"],
  );
});

test("filterAndSortLocalFolders and summarizeLocalDirectory return accurate totals", () => {
  const folders: LocalFolderEntry[] = [
    { relativePath: "组10", name: "组10" },
    { relativePath: "组2", name: "组2" },
  ];
  const sorted = filterAndSortLocalFolders(folders, "", { field: "name", dir: "asc" });
  assert.deepEqual(
    sorted.map((f) => f.name),
    ["组2", "组10"],
  );

  const stats = summarizeLocalDirectory(folders, [
    mkFile({ size: 1000 }),
    mkFile({
      size: 2500,
      uploads: [
        {
          connectionId: "c1",
          bucket: "b",
          key: "k",
          url: "u",
          formattedLink: "u",
          isPresigned: false,
          isPublicHost: true,
          uploadedAt: "2026-12-21T00:00:00Z",
        },
      ],
    }),
  ]);
  assert.deepEqual(stats, {
    folderCount: 2,
    fileCount: 2,
    totalBytes: 3500,
    statusCounts: {
      local_only: 1,
      uploaded: 0,
      locally_modified: 0,
      cloud_changed: 0,
      unverified: 1,
      cloud_missing: 0,
      association_error: 0,
    },
  });
});

test("all five material states can be filtered and summarized", () => {
  const receipt = {
    connectionId: "c1",
    bucket: "assets",
    key: "k.png",
    url: "https://cdn.example/k.png",
    formattedLink: "https://cdn.example/k.png",
    isPresigned: false,
    isPublicHost: true,
    uploadedAt: "2026-12-21T00:00:00Z",
  };
  const files = [
    mkFile({ relativePath: "local.png", name: "local.png" }),
    mkFile({ relativePath: "uploaded.png", name: "uploaded.png", uploads: [receipt] }),
    mkFile({ relativePath: "modified.png", name: "modified.png", locallyModified: true }),
    mkFile({ relativePath: "missing.png", name: "missing.png", uploads: [{ ...receipt, key: "missing.png" }] }),
    mkFile({ relativePath: "broken.png", name: "broken.png", uploads: [{ ...receipt, key: "broken.png" }] }),
  ];
  const statusByPath = new Map([
    ["local.png", "local_only"],
    ["uploaded.png", "uploaded"],
    ["modified.png", "locally_modified"],
    ["missing.png", "cloud_missing"],
    ["broken.png", "association_error"],
  ] as const);
  const expected = [
    ["local_only", "local.png"],
    ["uploaded", "uploaded.png"],
    ["locally_modified", "modified.png"],
    ["cloud_missing", "missing.png"],
    ["association_error", "broken.png"],
  ] as const;

  for (const [cloudFilter, name] of expected) {
    const filtered = filterAndSortLocalFiles(files, {
      query: "",
      sort: { field: "name", dir: "asc" },
      cloudFilter,
      statusByPath,
    });
    assert.deepEqual(filtered.map((file) => file.name), [name]);
  }

  const stats = summarizeLocalDirectory([], files, statusByPath);
  assert.deepEqual(stats.statusCounts, {
    local_only: 1,
    uploaded: 1,
    locally_modified: 1,
    cloud_changed: 0,
    unverified: 0,
    cloud_missing: 1,
    association_error: 1,
  });
});

test("manual sort orders by custom list with brand-new files surfacing at the front", () => {
  const files: LocalFileEntry[] = [
    mkFile({ relativePath: "a.png", name: "a.png", lastModified: "2026-12-20T01:00:00Z" }),
    mkFile({ relativePath: "b.png", name: "b.png", lastModified: "2026-12-20T02:00:00Z" }),
    mkFile({ relativePath: "c.png", name: "c.png", lastModified: "2026-12-20T03:00:00Z" }),
    mkFile({ relativePath: "fresh.png", name: "fresh.png", lastModified: "2026-12-22T10:00:00Z" }),
  ];

  const sorted = filterAndSortLocalFiles(files, {
    query: "",
    sort: { field: "manual", dir: "asc" },
    cloudFilter: "all",
    manualOrder: ["c.png", "a.png", "b.png"],
  });
  assert.deepEqual(
    sorted.map((f) => f.name),
    ["fresh.png", "c.png", "a.png", "b.png"],
  );
});

test("computeReorderedNames moves single or multi-selected items and skips no-op drops", () => {
  assert.deepEqual(
    computeReorderedNames(["a", "b", "c", "d"], ["d"], "b", "before"),
    ["a", "d", "b", "c"],
  );
  assert.deepEqual(
    computeReorderedNames(["a", "b", "c", "d"], ["a", "b"], "d", "after"),
    ["c", "d", "a", "b"],
  );
  // Dropping right before next sibling or onto self is a no-op -> returns null
  assert.equal(computeReorderedNames(["a", "b", "c"], ["a"], "b", "before"), null);
  assert.equal(computeReorderedNames(["a", "b", "c"], ["b"], "b", "after"), null);
});
