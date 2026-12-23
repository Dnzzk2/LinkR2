import test from "node:test";
import assert from "node:assert/strict";

import type {
  ConnectionInfo,
  QuickUploadConfig,
  QuickUploadItem,
  QuickUploadTarget,
} from "../../types";
import {
  activeDestination,
  bucketNameLabel,
  bucketOptionLabel,
  bucketOptionValue,
  defaultDestination,
  destinationKey,
  displayUploadDirectory,
  mergeBucketOptions,
  normalizeUploadDirectory,
  parentUploadDirectory,
  recentDestinations,
  uploadDirectoryTrail,
} from "../quickUploadDestination";

const config: QuickUploadConfig = {
  enabled: true,
  connectionId: "studio",
  bucket: "design-review",
  prefix: "incoming/",
  pathTemplate: "",
  fileNameTemplate: "{name}.{ext}",
  outputFormat: "original",
  quality: 82,
  maxWidth: 0,
  stripExif: true,
  linkFormat: "markdown",
  shortcutEnabled: true,
  shortcut: "Cmd+Shift+U",
};

test("directories normalize consistently for browsing and display", () => {
  assert.equal(normalizeUploadDirectory("  /shots/2026/ "), "shots/2026/");
  assert.equal(normalizeUploadDirectory("shots/../"), "shots/");
  assert.equal(normalizeUploadDirectory("/"), "");
  assert.equal(displayUploadDirectory("shots/2026/"), "shots/2026");
  assert.equal(displayUploadDirectory(""), "");
  assert.equal(parentUploadDirectory("shots/2026/"), "shots/");
  assert.equal(parentUploadDirectory("shots/"), "");
  assert.deepEqual(uploadDirectoryTrail("shots/2026/"), [
    { label: "shots", prefix: "shots/" },
    { label: "2026", prefix: "shots/2026/" },
  ]);
});

test("temporary destination applies once without changing the saved default", () => {
  const fallback = defaultDestination(config);
  assert.deepEqual(fallback, {
    connectionId: "studio",
    bucket: "design-review",
    directory: "incoming/",
  });
  const temporary: QuickUploadTarget = {
    connectionId: "studio",
    bucket: "design-review",
    directory: "review/",
  };
  assert.deepEqual(activeDestination(temporary, config), temporary);
  assert.deepEqual(activeDestination(null, config), fallback);
  assert.equal(config.prefix, "incoming/");
  assert.equal(destinationKey(temporary) !== destinationKey(fallback!), true);
});

test("the default destination is absent until a bucket is configured", () => {
  assert.equal(defaultDestination({ ...config, bucket: "" }), null);
});

test("recent destinations use the base directory and stay unique", () => {
  const item = (
    id: string,
    targetDirectory: string,
    key = "ignored/path.png",
  ): QuickUploadItem => ({
    id,
    connectionId: "studio",
    bucket: "design-review",
    key,
    url: `https://cdn.example.com/${id}`,
    formattedLink: `https://cdn.example.com/${id}`,
    isPresigned: false,
    linkFormat: "url",
    size: 10,
    originalSize: 10,
    contentType: "image/png",
    uploadedAt: "2026-12-16T00:00:00Z",
    targetDirectory,
  });

  const recent = recentDestinations(
    [
      item("1", "review/"),
      item("2", "review/"),
      item("3", ""),
      item("4", "archive/2026/"),
      item("5", "old/"),
    ],
    3,
  );
  assert.deepEqual(
    recent.map((target) => target.directory),
    ["review/", "", "archive/2026/"],
  );
});

test("bucket labels and picker options keep connection context", () => {
  const connection = (
    id: string,
    name: string,
    bucketAliases?: Record<string, string>,
  ): ConnectionInfo => ({
    id,
    name,
    accountKey: `acct-${id}`,
    endpoint: `https://${id}.r2.cloudflarestorage.com`,
    region: "auto",
    quota: { storageGB: 10, classA: 1_000_000, classB: 10_000_000 },
    hasAnalyticsToken: false,
    bucketAliases,
    createdAt: "2026-01-01T00:00:00Z",
  });
  const connections = [
    connection("studio", "Studio R2", { "design-review": "设计评审" }),
    connection("personal", "Personal R2"),
  ];
  const options = [
    {
      connectionId: "studio",
      bucket: "design-review",
      label: "Studio R2 / 设计评审",
    },
  ];
  const personal: QuickUploadTarget = {
    connectionId: "personal",
    bucket: "personal-blog",
    directory: "notes/",
  };
  const studio: QuickUploadTarget = {
    connectionId: "studio",
    bucket: "design-review",
    directory: "",
  };
  assert.equal(bucketNameLabel(studio, connections), "设计评审");
  assert.equal(
    bucketOptionLabel(personal, options, connections),
    "Personal R2 / personal-blog",
  );
  const merged = mergeBucketOptions(options, [personal, studio], connections);
  assert.deepEqual(
    merged.map((item) => item.label),
    ["Studio R2 / 设计评审", "Personal R2 / personal-blog"],
  );
  assert.equal(
    bucketOptionValue({ connectionId: "studio", bucket: "design-review" }),
    "studio::design-review",
  );
});
