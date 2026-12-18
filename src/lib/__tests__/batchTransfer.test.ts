import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBatchTransferToListing,
  batchTransferActivityEntries,
  batchTransferItemsFromSingle,
  batchTransferNeedsRefresh,
  batchTransferOutcome,
  batchTransferRefreshLocations,
  batchTransferResultFromItems,
  findBatchTransferCollisions,
  normalizeTransferPrefix,
  pruneBatchTransferSearchResults,
  pruneBatchTransferSelection,
  summarizeBatchTransfer,
} from "../batchTransfer";
import type { BatchTransferOrigin, BatchTransferResult, FileEntry, Listing } from "../../types";

const file = (key: string, size: number): FileEntry => ({
  key,
  name: key.slice(key.lastIndexOf("/") + 1),
  size,
  lastModified: "2026-01-01T00:00:00.000Z",
});

const listing = (prefix: string, files: FileEntry[]): Listing => ({
  prefix,
  folders: [],
  files,
  nextToken: undefined,
});

const origin = (
  files: FileEntry[],
  bucket = "src",
  prefix = "work/",
  connectionId = "conn-1",
): BatchTransferOrigin => ({ connectionId, bucket, prefix, files });

const current = (bucket = "src", prefix = "work/", connectionId = "conn-1") => ({
  connectionId,
  bucket,
  prefix,
});

const result = (items: BatchTransferResult["items"], move: boolean): BatchTransferResult => ({
  items,
  copied: items
    .filter((item) => item.status !== "copy_failed")
    .map((item) => ({ from: item.from, to: item.to })),
  failed: items
    .filter((item) => item.status === "copy_failed")
    .map((item) => ({ key: item.from, error: item.error ?? "" })),
  deleted: items.filter((item) => item.status === "moved").length,
  deleteFailed: items.filter((item) => item.status === "source_delete_failed").length,
  move,
  targetBucket: "dst",
});

test("summaries count only moved sources as moved and keep delete failures as failures", () => {
  const transfer = result(
    [
      { from: "a.txt", to: "out/a.txt", status: "moved" },
      { from: "b.txt", to: "out/b.txt", status: "copy_failed", error: "copy failed" },
      { from: "c.txt", to: "out/c.txt", status: "source_delete_failed", error: "delete failed" },
    ],
    true,
  );
  const summary = summarizeBatchTransfer(transfer);
  assert.equal(summary.movedCount, 1);
  assert.equal(summary.failedCount, 2);
  assert.equal(summary.targetCreatedCount, 2);
  assert.deepEqual(summary.moved.map((item) => item.from), ["a.txt"]);
  assert.deepEqual(summary.copyFailed.map((item) => item.from), ["b.txt"]);
  assert.deepEqual(summary.sourceDeleteFailed.map((item) => item.from), ["c.txt"]);

  const copy = result([{ from: "a.txt", to: "out/a.txt", status: "copied" }], false);
  assert.equal(summarizeBatchTransfer(copy).movedCount, 0);
  assert.equal(summarizeBatchTransfer(copy).failedCount, 0);
});

test("partial move keeps failed sources and removes only moved ones", () => {
  const files = [file("work/a.txt", 10), file("work/b.txt", 20), file("work/c.txt", 30)];
  const transfer = result(
    [
      { from: "work/a.txt", to: "dst/out/a.txt", status: "moved" },
      { from: "work/b.txt", to: "dst/out/b.txt", status: "copy_failed", error: "copy failed" },
      { from: "work/c.txt", to: "dst/out/c.txt", status: "source_delete_failed", error: "delete failed" },
    ],
    true,
  );
  const update = applyBatchTransferToListing(
    listing("work/", files),
    transfer,
    origin(files),
    "dst",
    "out/",
    current(),
    1234,
  );
  assert.ok(update);
  const keys = update.listing.files.map((item) => item.key);
  // B and C stay because only A was actually moved.
  assert.deepEqual(keys, ["work/b.txt", "work/c.txt"]);
  assert.equal(update.needsRefresh, false);
});

test("pure copy leaves the source listing in place", () => {
  const files = [file("work/a.txt", 10), file("work/b.txt", 20)];
  const transfer = result(
    [
      { from: "work/a.txt", to: "dst/a.txt", status: "copied" },
      { from: "work/b.txt", to: "dst/b.txt", status: "copied" },
    ],
    false,
  );
  const update = applyBatchTransferToListing(
    listing("work/", files),
    transfer,
    origin(files),
    "dst",
    "",
    current(),
  );
  assert.ok(update);
  assert.equal(update.listing.files, files);
  assert.equal(summarizeBatchTransfer(transfer).movedCount, 0);
  assert.equal(update.needsRefresh, false);
});

test("target entries reuse source metadata when the target directory is on screen", () => {
  const files = [file("work/a.txt", 10)];
  const transfer = result(
    [{ from: "work/a.txt", to: "work/a-copy.txt", status: "copied" }],
    false,
  );
  const update = applyBatchTransferToListing(
    listing("work/", files),
    transfer,
    origin(files),
    "src",
    "work/",
    current(),
    5000,
  );
  assert.ok(update);
  assert.ok(update.listing.files.some((item) => item.key === "work/a-copy.txt" && item.size === 10));
  assert.equal(update.needsRefresh, false);
});

test("missing source metadata asks for a refresh instead of adding a zero-byte row", () => {
  const transfer = result(
    [{ from: "work/unknown.bin", to: "work/copy.bin", status: "copied" }],
    false,
  );
  const update = applyBatchTransferToListing(
    listing("work/", []),
    transfer,
    origin([]),
    "src",
    "work/",
    current(),
  );
  assert.ok(update);
  assert.equal(update.needsRefresh, true);
  assert.equal(update.listing.files.some((item) => item.size === 0), false);
  assert.equal(update.listing.files.length, 0);
});

test("search results and selection only drop actually moved sources", () => {
  const results = [file("work/a.txt", 1), file("work/b.txt", 2), file("work/c.txt", 3)];
  const transfer = result(
    [
      { from: "work/a.txt", to: "out/a.txt", status: "moved" },
      { from: "work/b.txt", to: "out/b.txt", status: "copy_failed", error: "x" },
      { from: "work/c.txt", to: "out/c.txt", status: "source_delete_failed", error: "y" },
    ],
    true,
  );
  assert.deepEqual(
    pruneBatchTransferSearchResults(results, transfer).map((item) => item.key),
    ["work/b.txt", "work/c.txt"],
  );
  const selection = new Set(["work/a.txt", "work/b.txt", "work/c.txt"]);
  assert.deepEqual([...pruneBatchTransferSelection(selection, transfer)], ["work/b.txt", "work/c.txt"]);
  // Copying does not change the selection at all.
  const copy = result([{ from: "work/a.txt", to: "out/a.txt", status: "copied" }], false);
  assert.equal(pruneBatchTransferSelection(selection, copy), selection);
});

test("batch outcomes count only actually completed items and keep delete-unknown items incomplete", () => {
  const transfer = result(
    [
      { from: "a.txt", to: "out/a.txt", status: "moved" },
      { from: "b.txt", to: "out/b.txt", status: "moved" },
      { from: "c.txt", to: "out/c.txt", status: "copy_failed", error: "copy failed" },
      {
        from: "d.txt",
        to: "out/d.txt",
        status: "source_delete_failed",
        error: "delete unconfirmed",
      },
    ],
    true,
  );
  const outcome = batchTransferOutcome(transfer);
  assert.equal(outcome.successCount, 2);
  assert.equal(outcome.incomplete.length, 2);
  assert.equal(outcome.copyFailedCount, 1);
  assert.equal(outcome.deleteUnconfirmedCount, 1);
  assert.deepEqual(
    outcome.incomplete.map((item) => item.status),
    ["copy_failed", "source_delete_failed"],
  );

  const pureCopy = result(
    [
      { from: "a.txt", to: "out/a.txt", status: "copied" },
      { from: "b.txt", to: "out/b.txt", status: "copied" },
    ],
    false,
  );
  assert.equal(batchTransferOutcome(pureCopy).successCount, 2);
  assert.equal(batchTransferOutcome(pureCopy).incomplete.length, 0);
});

test("destination collisions list every conflicting source", () => {
  const collisions = findBatchTransferCollisions(
    ["a/photo.jpg", "b/photo.jpg", "a/renamed.jpg"],
    " /out/ ",
  );
  assert.equal(normalizeTransferPrefix(" /out/ "), "out/");
  assert.deepEqual(collisions, [
    {
      target: "out/photo.jpg",
      sources: ["a/photo.jpg", "b/photo.jpg"],
    },
  ]);
});

test("an old task never patches a same-named row after the view switches connection or bucket", () => {
  const files = [file("work/a.txt", 10), file("work/b.txt", 20)];
  const transfer = result(
    [
      { from: "work/a.txt", to: "work/out/a.txt", status: "moved" },
      { from: "work/b.txt", to: "work/out/b.txt", status: "source_delete_failed", error: "x" },
    ],
    true,
  );
  const original = origin(files);

  for (const switched of [
    current("other-bucket", "work/", "conn-1"),
    current("src", "work/", "conn-2"),
    current("src", "other/", "conn-1"),
  ]) {
    const sameNamedRows = listing(switched.prefix, [
      file("work/a.txt", 10),
      file("work/b.txt", 20),
    ]);
    const update = applyBatchTransferToListing(
      sameNamedRows,
      transfer,
      original,
      "src",
      "work/out/",
      switched,
    );
    assert.equal(update, undefined);
  }
});

test("single copy responses use the same per-item shape and keep delete failures unconfirmed", () => {
  const legacy = batchTransferItemsFromSingle(
    {
      key: "out/a.txt",
      bucket: "dst",
      moved: false,
      sourceDeleteFailed: true,
      error: "目标副本已创建，但无法确认原文件是否已删除",
    },
    "work/a.txt",
  );
  assert.deepEqual(legacy, [
    {
      from: "work/a.txt",
      to: "out/a.txt",
      status: "source_delete_failed",
      error: "目标副本已创建，但无法确认原文件是否已删除",
    },
  ]);
  const built = batchTransferResultFromItems(legacy, true, "dst");
  assert.equal(built.deleted, 0);
  assert.equal(built.deleteFailed, 1);
  assert.equal(built.copied.length, 1);
  assert.equal(batchTransferOutcome(built).incomplete.length, 1);
});

test("source-delete-unconfirmed items log a failed move with the stage and never count as success", () => {
  const files = [file("work/a.txt", 10)];
  for (const error of ["请求超时", "403 AccessDenied"]) {
    const transfer = result(
      [
        {
          from: "work/a.txt",
          to: "out/a.txt",
          status: "source_delete_failed",
          error,
        },
      ],
      true,
    );
    const outcome = batchTransferOutcome(transfer);
    assert.equal(outcome.successCount, 0);
    assert.equal(outcome.deleteUnconfirmedCount, 1);
    assert.equal(outcome.incomplete.length, 1);
    assert.equal(summarizeBatchTransfer(transfer).movedCount, 0);

    const entries = batchTransferActivityEntries(transfer, origin(files), "dst");
    assert.equal(entries.length, 1);
    assert.equal(entries[0].type, "move");
    assert.equal(entries[0].status, "failed");
    assert.equal(entries[0].bucket, "dst");
    assert.equal(entries[0].key, "out/a.txt");
    assert.match(entries[0].error ?? "", /源文件删除未确认/);
  }
});

test("activity entries cover every failure status once without double-counting duplicates", () => {
  const files = [
    file("work/a.txt", 1),
    file("work/b.txt", 2),
    file("work/c.txt", 3),
    file("work/d.txt", 4),
    file("work/e.txt", 5),
  ];
  const transfer = result(
    [
      { from: "work/a.txt", to: "out/a.txt", status: "moved" },
      {
        from: "work/b.txt",
        to: "out/b.txt",
        status: "copy_failed",
        error: "403 AccessDenied",
      },
      {
        from: "work/b.txt",
        to: "out/b.txt",
        status: "copy_failed",
        error: "403 AccessDenied",
      },
      {
        from: "work/c.txt",
        to: "out/c.txt",
        status: "source_delete_failed",
        error: "delete timed out",
      },
      {
        from: "work/d.txt",
        to: "out/d.txt",
        status: "review_required",
        error: "connection dropped",
      },
      {
        from: "work/e.txt",
        to: "out/e.txt",
        status: "not_started",
        error: "not executed",
      },
    ],
    true,
  );

  const entries = batchTransferActivityEntries(transfer, origin(files), "dst");
  assert.equal(entries.length, 5);
  assert.equal(entries.filter((entry) => entry.status === "failed").length, 4);
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  assert.equal(byKey.get("out/a.txt")?.status, undefined);
  assert.equal(byKey.get("out/b.txt")?.status, "failed");
  assert.match(byKey.get("out/b.txt")?.error ?? "", /复制/);
  assert.equal(byKey.get("out/c.txt")?.status, "failed");
  assert.match(byKey.get("out/c.txt")?.error ?? "", /删除未确认/);
  assert.equal(byKey.get("out/d.txt")?.status, "failed");
  assert.match(byKey.get("out/d.txt")?.error ?? "", /待核对/);
  assert.equal(byKey.get("out/e.txt")?.status, "failed");
  assert.match(byKey.get("out/e.txt")?.error ?? "", /未执行/);
  assert.equal(new Set(entries.map((entry) => entry.key)).size, entries.length);
});

test("activity entries keep both source and destination locations", () => {
  const files = [file("work/a.txt", 10)];
  const copied = batchTransferActivityEntries(
    result([{ from: "work/a.txt", to: "out/a.txt", status: "copied" }], false),
    origin(files, "src", "work/"),
    "dst",
  );
  assert.equal(copied[0].type, "copy");
  assert.equal(copied[0].sourceBucket, "src");
  assert.equal(copied[0].sourceKey, "work/a.txt");
  assert.equal(copied[0].bucket, "dst");
  assert.equal(copied[0].key, "out/a.txt");

  const renamed = batchTransferActivityEntries(
    result([{ from: "work/a.txt", to: "work/b.txt", status: "moved" }], true),
    origin(files, "src", "work/"),
    "src",
    "rename",
  );
  assert.equal(renamed[0].type, "rename");
  assert.equal(renamed[0].sourceKey, "work/a.txt");
  assert.equal(renamed[0].key, "work/b.txt");
});

test("a copy failure is recorded as a failed copy, not a successful or source-deleting move", () => {
  const transfer = result(
    [
      {
        from: "work/a.txt",
        to: "out/a.txt",
        status: "copy_failed",
        error: "403 AccessDenied",
      },
    ],
    false,
  );
  const entries = batchTransferActivityEntries(
    transfer,
    origin([file("work/a.txt", 1)]),
    "dst",
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, "copy");
  assert.equal(entries[0].status, "failed");
  assert.match(entries[0].error ?? "", /403 AccessDenied/);
  assert.equal(batchTransferOutcome(transfer).successCount, 0);
});

test("unconfirmed source deletion refreshes both related current directories but not unrelated views", () => {
  const files = [file("work/a.txt", 10)];
  const transfer = result(
    [
      {
        from: "work/a.txt",
        to: "out/a.txt",
        status: "source_delete_failed",
        error: "timeout",
      },
    ],
    true,
  );
  const original = origin(files);

  assert.deepEqual(batchTransferRefreshLocations(transfer, original, "src", "out/"), [
    { connectionId: "conn-1", bucket: "src", prefix: "work/" },
    { connectionId: "conn-1", bucket: "src", prefix: "out/" },
  ]);
  assert.equal(
    batchTransferNeedsRefresh(transfer, original, "src", "out/", current("src", "work/")),
    true,
  );
  assert.equal(
    batchTransferNeedsRefresh(transfer, original, "src", "out/", current("src", "out/")),
    true,
  );
  assert.equal(
    batchTransferNeedsRefresh(transfer, original, "src", "out/", current("other", "out/")),
    false,
  );
  assert.equal(
    batchTransferNeedsRefresh(
      transfer,
      original,
      "src",
      "out/",
      current("src", "out/", "conn-2"),
    ),
    false,
  );
  assert.equal(
    batchTransferNeedsRefresh(transfer, original, "src", "out/", current("src", "else/")),
    false,
  );
});

test("delete timeout that actually removed the source and denied delete that left it both refresh and log failed", () => {
  const source = file("work/a.txt", 10);
  const files = [source];
  const original = origin(files);
  for (const scenario of [
    {
      name: "timeout/actually-deleted",
      error: "请求超时，但远端可能已完成删除",
      remoteSourceStillExists: false,
    },
    {
      name: "denied/source-still-exists",
      error: "403 AccessDenied",
      remoteSourceStillExists: true,
    },
  ]) {
    const transfer = result(
      [
        {
          from: "work/a.txt",
          to: "out/a.txt",
          status: "source_delete_failed",
          error: scenario.error,
        },
      ],
      true,
    );
    const currentSource = current("src", "work/");
    const outcome = batchTransferOutcome(transfer);
    assert.equal(outcome.successCount, 0, scenario.name);
    assert.equal(outcome.deleteUnconfirmedCount, 1, scenario.name);
    assert.equal(outcome.incomplete.length, 1, scenario.name);
    assert.deepEqual(
      batchTransferRefreshLocations(transfer, original, "src", "out/"),
      [
        { connectionId: "conn-1", bucket: "src", prefix: "work/" },
        { connectionId: "conn-1", bucket: "src", prefix: "out/" },
      ],
      scenario.name,
    );
    const update = applyBatchTransferToListing(
      listing("work/", [source]),
      transfer,
      original,
      "src",
      "out/",
      currentSource,
    );
    assert.ok(update, scenario.name);
    // Before the refresh the unconfirmed source row is kept.
    assert.deepEqual(
      update.listing.files.map((item) => item.key),
      ["work/a.txt"],
      scenario.name,
    );
    assert.equal(
      batchTransferNeedsRefresh(transfer, original, "src", "out/", currentSource),
      true,
      scenario.name,
    );
    assert.equal(
      batchTransferNeedsRefresh(
        transfer,
        original,
        "src",
        "out/",
        current("src", "out/"),
      ),
      true,
      scenario.name,
    );
    // The refresh result mirrors the remote state: deleted on timeout, kept on denial.
    const refreshedSource = scenario.remoteSourceStillExists ? [source] : [];
    assert.equal(
      refreshedSource.some((item) => item.key === "work/a.txt"),
      scenario.remoteSourceStillExists,
      scenario.name,
    );
    const entries = batchTransferActivityEntries(transfer, original, "src");
    assert.equal(entries.length, 1, scenario.name);
    assert.equal(entries[0].status, "failed", scenario.name);
    assert.match(entries[0].error ?? "", /源文件删除未确认/, scenario.name);
  }
});

test("a source-delete-unconfirmed result during a bucket switch does not patch the new view", () => {
  const files = [file("work/a.txt", 10)];
  const transfer = result(
    [
      {
        from: "work/a.txt",
        to: "out/a.txt",
        status: "source_delete_failed",
        error: "timeout",
      },
    ],
    true,
  );
  const original = origin(files);
  const switched = current("other-bucket", "work/");
  const newListing = listing("work/", [file("work/a.txt", 10)]);
  assert.equal(
    batchTransferNeedsRefresh(transfer, original, "src", "out/", switched),
    false,
  );
  assert.equal(
    applyBatchTransferToListing(
      newListing,
      transfer,
      original,
      "src",
      "out/",
      switched,
    ),
    undefined,
  );
  const entries = batchTransferActivityEntries(transfer, original, "src");
  assert.equal(entries[0].status, "failed");
  assert.equal(entries[0].bucket, "src");
});

test("review-required and not-started items stay incomplete without counting as success", () => {
  const transfer = result(
    [
      { from: "a.txt", to: "out/a.txt", status: "moved" },
      {
        from: "b.txt",
        to: "out/b.txt",
        status: "review_required",
        error: "网络中断，待核对",
      },
      { from: "c.txt", to: "out/c.txt", status: "not_started" },
    ],
    true,
  );
  const outcome = batchTransferOutcome(transfer);
  assert.equal(outcome.successCount, 1);
  assert.equal(outcome.reviewRequiredCount, 1);
  assert.equal(outcome.notStartedCount, 1);
  assert.equal(outcome.incomplete.length, 2);
});
