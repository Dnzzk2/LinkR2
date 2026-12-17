import test from "node:test";
import assert from "node:assert/strict";

import {
  folderMoveCounts,
  inspectFolderMoveConflicts,
  planFolderMove,
  runFileTransferFlow,
  runFolderMoveFlow,
  runSingleTargetFlow,
  type FolderMovePolicy,
} from "../folderMove";
import {
  applyBatchTransferToListing,
  batchTransferResultFromItems,
} from "../batchTransfer";

const file = (key: string) => ({
  key,
  name: key.slice(key.lastIndexOf("/") + 1),
});

test("existing archive/a.png opens the conflict decision without any write or delete", async () => {
  let transferCalls = 0;
  let decided = 0;
  const run = await runFolderMoveFlow([file("a.png")], "archive/", "bucket-a", {
    objectExists: async (key) => {
      assert.equal(key, "archive/a.png");
      return true;
    },
    decide: async () => {
      decided += 1;
      // Closing the dialog resolves with null: this is the cancel path.
      return null;
    },
    transfer: async () => {
      transferCalls += 1;
      throw new Error("cancelled move must not call copy or delete");
    },
  });

  assert.equal(run, null);
  assert.equal(decided, 1);
  assert.equal(transferCalls, 0);
});

test("keep-both picks the first suffix that is also confirmed free", async () => {
  const checked: string[] = [];
  const seen: Array<{ to: string; ifNoneMatch: boolean }> = [];
  const run = await runFolderMoveFlow([file("a.png")], "archive/", "bucket-a", {
    objectExists: async (key) => {
      checked.push(key);
      return key === "archive/a.png" || key === "archive/a (1).png";
    },
    decide: async () => "keepBoth",
    transfer: async ({ items }) => {
      for (const item of items) seen.push(item);
      return batchTransferResultFromItems(
        items.map((item) => ({ from: item.from, to: item.to, status: "moved" as const })),
        true,
        "bucket-a",
      );
    },
  });

  assert.ok(run);
  assert.deepEqual(checked, [
    "archive/a.png",
    "archive/a (1).png",
    "archive/a (2).png",
  ]);
  assert.deepEqual(seen, [{ from: "a.png", to: "archive/a (2).png", ifNoneMatch: true }]);
  assert.equal(run.result.items[0].status, "moved");
  assert.deepEqual(folderMoveCounts(run.result, run.skippedCount), {
    success: 1,
    failed: 0,
    unconfirmed: 0,
    skipped: 0,
    reviewRequired: 0,
    notStarted: 0,
  });
});

test("skip keeps the existing target and sends no transfer for it", async () => {
  let transferCalls = 0;
  const run = await runFolderMoveFlow([file("a.png")], "archive/", "bucket-a", {
    objectExists: async () => true,
    decide: async () => "skip",
    transfer: async () => {
      transferCalls += 1;
      throw new Error("skipped conflicts must not be copied");
    },
  });

  assert.ok(run);
  assert.equal(transferCalls, 0);
  assert.equal(run.skippedCount, 1);
  assert.equal(run.skipped[0].to, "archive/a.png");
  assert.equal(run.result.items.length, 0);
});

test("explicit overwrite disables the destination condition only for the conflicted item", async () => {
  const plans: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runFolderMoveFlow(
    [file("a.png"), file("b.png")],
    "archive/",
    "bucket-a",
    {
      objectExists: async (key) => key === "archive/a.png",
      decide: async () => "overwrite",
      transfer: async ({ items }) => {
        plans.push(...items);
        return batchTransferResultFromItems(
          items.map((item) => ({ from: item.from, to: item.to, status: "moved" as const })),
          true,
          "bucket-a",
        );
      },
    },
  );

  assert.ok(run);
  assert.deepEqual(plans, [
    { from: "a.png", to: "archive/a.png", ifNoneMatch: false },
    { from: "b.png", to: "archive/b.png", ifNoneMatch: true },
  ]);
  assert.deepEqual(run.result.items.map((item) => item.to), [
    "archive/a.png",
    "archive/b.png",
  ]);
});

test("a failed existence query stops that item and reports why before any write", async () => {
  let transferCalls = 0;
  let decideCalls = 0;
  const run = await runFolderMoveFlow([file("a.png")], "archive/", "bucket-a", {
    objectExists: async () => {
      throw new Error("403 AccessDenied");
    },
    decide: async () => {
      decideCalls += 1;
      return "overwrite";
    },
    transfer: async () => {
      transferCalls += 1;
      throw new Error("query failure must stop the item");
    },
  });

  assert.ok(run);
  assert.equal(decideCalls, 0);
  assert.equal(transferCalls, 0);
  assert.equal(run.result.items.length, 1);
  assert.equal(run.result.items[0].status, "copy_failed");
  const error = run.result.items[0].error ?? "";
  assert.match(error, /403 AccessDenied/);
  assert.match(error, /已停止该项/);
  assert.match(error, /未复制或删除/);
});

test("a query failure for one file does not block a different file", async () => {
  const run = await runFolderMoveFlow(
    [file("a.png"), file("b.png")],
    "archive/",
    "bucket-a",
    {
      objectExists: async (key) => {
        if (key === "archive/a.png") throw new Error("timeout");
        return false;
      },
      decide: async () => {
        throw new Error("there are no confirmed conflicts");
      },
      transfer: async ({ items }) => {
        assert.deepEqual(items.map((item) => item.from), ["b.png"]);
        return batchTransferResultFromItems(
          items.map((item) => ({ from: item.from, to: item.to, status: "moved" as const })),
          true,
          "bucket-a",
        );
      },
    },
  );

  assert.ok(run);
  assert.equal(run.result.items.length, 2);
  assert.equal(run.result.items.filter((item) => item.status === "moved").length, 1);
  assert.equal(run.result.items.filter((item) => item.status === "copy_failed").length, 1);
});

test("partial results report success, failure and unconfirmed counts separately", async () => {
  const run = await runFolderMoveFlow(
    [file("a.png"), file("b.png"), file("c.png")],
    "archive/",
    "bucket-a",
    {
      objectExists: async () => false,
      decide: async () => {
        throw new Error("no conflicts expected");
      },
      transfer: async () =>
        batchTransferResultFromItems(
          [
            { from: "a.png", to: "archive/a.png", status: "moved" },
            { from: "b.png", to: "archive/b.png", status: "copy_failed", error: "复制失败" },
            {
              from: "c.png",
              to: "archive/c.png",
              status: "source_delete_failed",
              error: "目标副本已创建，但无法确认源文件已删除",
            },
          ],
          true,
          "bucket-a",
        ),
    },
  );

  assert.ok(run);
  assert.deepEqual(folderMoveCounts(run.result, run.skippedCount), {
    success: 1,
    failed: 1,
    unconfirmed: 1,
    skipped: 0,
    reviewRequired: 0,
    notStarted: 0,
  });
  const unconfirmed = run.result.items.find((item) => item.status === "source_delete_failed");
  assert.equal(unconfirmed?.to, "archive/c.png");
});

test("same-batch duplicate destinations are not allowed to overwrite one another", async () => {
  const checked: string[] = [];
  const inspection = await inspectFolderMoveConflicts(
    [file("a/photo.jpg"), file("b/photo.jpg")],
    "archive/",
    async (key) => {
      checked.push(key);
      return false;
    },
  );
  assert.deepEqual(checked, ["archive/photo.jpg", "archive/photo.jpg"]);
  // Both map to the same key. The storage layer rejects the collision before
  // copy/delete; the preflight does not hide either input.
  assert.equal(inspection.candidates.length, 2);

  const plan = await planFolderMove(inspection, "skip", async () => false);
  assert.deepEqual(plan.items.map((item) => item.to), [
    "archive/photo.jpg",
    "archive/photo.jpg",
  ]);
});

test("planning function can be inspected independently of the flow", async () => {
  const inspection = await inspectFolderMoveConflicts(
    [file("a.png"), file("b.png")],
    "archive",
    async (key) => key === "archive/a.png",
  );
  assert.deepEqual(inspection.conflicts.map((item) => item.to), ["archive/a.png"]);
  assert.deepEqual(inspection.failures, []);

  const plan = await planFolderMove(inspection, "keepBoth" as FolderMovePolicy, async () => false);
  assert.deepEqual(plan.items, [
    { from: "a.png", to: "archive/a (1).png", ifNoneMatch: true },
    { from: "b.png", to: "archive/b.png", ifNoneMatch: true },
  ]);
  const skipped = await planFolderMove(inspection, "skip", async () => false);
  assert.deepEqual(skipped.skipped.map((item) => item.from), ["a.png"]);
});

test("single-file keep-both preserves the user-entered new name and checks the suffix", async () => {
  const checked: string[] = [];
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async (key) => {
        checked.push(key);
        return key === "work/renamed.png";
      },
      decide: async () => "keepBoth",
      transfer: async (input) => {
        transferred.push(input);
        return batchTransferResultFromItems(
          [{ from: input.from, to: input.to, status: "moved" }],
          true,
          "bucket-a",
        );
      },
    },
  );

  assert.ok(run);
  assert.deepEqual(checked, ["work/renamed.png", "work/renamed (1).png"]);
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "work/renamed (1).png", ifNoneMatch: true },
  ]);
  assert.equal(run.result.targetBucket, "bucket-a");
  assert.equal(run.result.items[0].status, "moved");
});

test("a stale loaded listing cannot hide a remote target conflict in the inline path", async () => {
  let decideCalls = 0;
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async (key) => key === "work/renamed.png",
      decide: async () => {
        decideCalls += 1;
        return "keepBoth";
      },
      transfer: async (input) => {
        transferred.push(input);
        return batchTransferResultFromItems(
          [{ from: input.from, to: input.to, status: "moved" }],
          true,
          "bucket-a",
        );
      },
    },
  );

  assert.ok(run);
  assert.equal(decideCalls, 1);
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "work/renamed (1).png", ifNoneMatch: true },
  ]);
});

test("cross-bucket move checks the final key and keeps the destination condition", async () => {
  let decideCalls = 0;
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runSingleTargetFlow(
    "work/a.png",
    "archive/a.png",
    "bucket-b",
    true,
    {
      objectExists: async (key) => {
        assert.equal(key, "archive/a.png");
        return false;
      },
      decide: async () => {
        decideCalls += 1;
        return "overwrite";
      },
      transfer: async (input) => {
        transferred.push(input);
        return batchTransferResultFromItems(
          [{ from: input.from, to: input.to, status: "moved" }],
          true,
          "bucket-b",
        );
      },
    },
  );

  assert.ok(run);
  assert.equal(decideCalls, 0);
  assert.equal(run.result.targetBucket, "bucket-b");
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "archive/a.png", ifNoneMatch: true },
  ]);
});

test("copy uses the same conflict policy and preserves the user-entered filename", async () => {
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runSingleTargetFlow(
    "work/a.png",
    "copies/a.png",
    "bucket-b",
    false,
    {
      objectExists: async (key) => key === "copies/a.png",
      decide: async () => "keepBoth",
      transfer: async (input) => {
        transferred.push(input);
        return batchTransferResultFromItems(
          [{ from: input.from, to: input.to, status: "copied" }],
          false,
          "bucket-b",
        );
      },
    },
  );

  assert.ok(run);
  assert.equal(run.result.move, false);
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "copies/a (1).png", ifNoneMatch: true },
  ]);
});

test("cancel and a failed target check send no copy or delete request", async () => {
  let transferCalls = 0;
  const cancelled = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async () => true,
      decide: async () => null,
      transfer: async () => {
        transferCalls += 1;
        throw new Error("cancelled operation must not write");
      },
    },
  );
  assert.equal(cancelled, null);
  assert.equal(transferCalls, 0);

  let decideCalls = 0;
  const failed = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async () => {
        throw new Error("403 AccessDenied");
      },
      decide: async () => {
        decideCalls += 1;
        return "overwrite";
      },
      transfer: async () => {
        transferCalls += 1;
        throw new Error("failed check must stop the item");
      },
    },
  );
  assert.ok(failed);
  assert.equal(decideCalls, 0);
  assert.equal(transferCalls, 0);
  assert.equal(failed.result.items[0].status, "copy_failed");
  assert.match(failed.result.items[0].error ?? "", /403 AccessDenied/);
  assert.match(failed.result.items[0].error ?? "", /已停止该项/);
});

test("only an explicit overwrite disables the single-file destination condition", async () => {
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  const run = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async () => true,
      decide: async () => "overwrite",
      transfer: async (input) => {
        transferred.push(input);
        return batchTransferResultFromItems(
          [{ from: input.from, to: input.to, status: "moved" }],
          true,
          "bucket-a",
        );
      },
    },
  );

  assert.ok(run);
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "work/renamed.png", ifNoneMatch: false },
  ]);
});

test("single-file skip sends no transfer and leaves the existing target alone", async () => {
  let transferCalls = 0;
  const run = await runSingleTargetFlow(
    "work/a.png",
    "work/renamed.png",
    "bucket-a",
    true,
    {
      objectExists: async () => true,
      decide: async () => "skip",
      transfer: async () => {
        transferCalls += 1;
        throw new Error("skipped conflict must not be written");
      },
    },
  );

  assert.ok(run);
  assert.equal(transferCalls, 0);
  assert.equal(run.skippedCount, 1);
  assert.equal(run.result.items.length, 0);
});

test("a target created after the precheck fails the conditional write once without retry", async () => {
  const transferred: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  let transferCalls = 0;
  await assert.rejects(
    runSingleTargetFlow("work/a.png", "work/renamed.png", "bucket-a", true, {
      objectExists: async () => false,
      decide: async () => {
        throw new Error("there was no preflight conflict");
      },
      transfer: async (input) => {
        transferCalls += 1;
        transferred.push(input);
        throw new Error("S3 412 (PreconditionFailed): destination appeared");
      },
    }),
    /412/,
  );

  assert.equal(transferCalls, 1);
  assert.deepEqual(transferred, [
    { from: "work/a.png", to: "work/renamed.png", ifNoneMatch: true },
  ]);
});

test("drag moves are split into batches of at most 100 items", async () => {
  for (const total of [100, 101, 201]) {
    const batchSizes: number[] = [];
    const files = Array.from({ length: total }, (_, index) => file(`src/f${index}.png`));
    const run = await runFolderMoveFlow(files, "archive/", "bucket-a", {
      objectExists: async () => false,
      decide: async () => {
        throw new Error("there should be no conflicts");
      },
      transfer: async ({ items }) => {
        batchSizes.push(items.length);
        return batchTransferResultFromItems(
          items.map((item) => ({
            from: item.from,
            to: item.to,
            status: "moved" as const,
          })),
          true,
          "bucket-a",
        );
      },
    });

    assert.ok(run);
    assert.deepEqual(
      batchSizes,
      total === 100 ? [100] : total === 101 ? [100, 1] : [100, 100, 1],
    );
    assert.equal(
      run.result.items.filter((item) => item.status === "moved").length,
      total,
    );
  }
});

test("an interrupted second batch keeps first-batch results and lists review and unstarted items separately", async () => {
  const files = Array.from({ length: 201 }, (_, index) => file(`src/f${index}.png`));
  const batchSizes: number[] = [];
  const run = await runFolderMoveFlow(files, "archive/", "bucket-a", {
    objectExists: async () => false,
    decide: async () => {
      throw new Error("there should be no conflicts");
    },
    transfer: async ({ items }) => {
      batchSizes.push(items.length);
      if (batchSizes.length === 2) {
        throw new Error("network interrupted");
      }
      return batchTransferResultFromItems(
        items.map((item) => ({
          from: item.from,
          to: item.to,
          status: "moved" as const,
        })),
        true,
        "bucket-a",
      );
    },
  });

  assert.ok(run);
  assert.deepEqual(batchSizes, [100, 100]);
  assert.equal(run.interruptedBatch, 1);
  assert.equal(run.transfers.length, 1);
  const counts = folderMoveCounts(run.result, run.skippedCount);
  assert.equal(counts.success, 100);
  assert.equal(counts.failed, 0);
  assert.equal(counts.unconfirmed, 0);
  assert.equal(counts.reviewRequired, 100);
  assert.equal(counts.notStarted, 1);
  assert.equal(
    run.result.items.filter((item) => item.status === "moved").length,
    100,
  );
  const review = run.result.items.filter((item) => item.status === "review_required");
  assert.equal(review.length, 100);
  assert.ok(review.every((item) => /待核对/.test(item.error ?? "")));
  const notStarted = run.result.items.filter((item) => item.status === "not_started");
  assert.deepEqual(notStarted.map((item) => item.to), ["archive/f200.png"]);
});

test("cross-batch duplicate destinations are blocked before any batch is sent", async () => {
  const others = Array.from({ length: 199 }, (_, index) => file(`others/u${index}.png`));
  const files = [
    file("a/same.png"),
    ...others.slice(0, 99),
    file("b/same.png"),
    ...others.slice(99),
  ];
  const batchSizes: number[] = [];
  const run = await runFolderMoveFlow(files, "archive/", "bucket-a", {
    objectExists: async () => false,
    decide: async () => {
      throw new Error("there should be no conflicts");
    },
    transfer: async ({ items }) => {
      batchSizes.push(items.length);
      assert.ok(items.every((item) => item.to !== "archive/same.png"));
      return batchTransferResultFromItems(
        items.map((item) => ({
          from: item.from,
          to: item.to,
          status: "moved" as const,
        })),
        true,
        "bucket-a",
      );
    },
  });

  assert.ok(run);
  assert.deepEqual(batchSizes, [100, 99]);
  const failures = run.result.items.filter((item) => item.status === "copy_failed");
  assert.equal(failures.length, 2);
  for (const failure of failures) {
    assert.match(failure.error ?? "", /a\/same\.png/);
    assert.match(failure.error ?? "", /b\/same\.png/);
    assert.match(failure.error ?? "", /archive\/same\.png/);
  }
  assert.equal(
    run.result.items.filter((item) => item.status === "moved").length,
    199,
  );
});

test("generic multi-select copy flow keeps copy mode and never removes a source", async () => {
  const files = [file("work/a.png"), file("work/b.png")];
  const fullFiles = files.map((item) => ({
    ...item,
    size: 10,
    lastModified: "2026-01-01T00:00:00.000Z",
  }));
  let decisions = 0;
  const run = await runFileTransferFlow(files, "archive/", "bucket-a", false, {
    objectExists: async () => false,
    decide: async () => {
      decisions += 1;
      return "overwrite";
    },
    transfer: async ({ items }) =>
      batchTransferResultFromItems(
        items.map((item) => ({
          from: item.from,
          to: item.to,
          status: "copied" as const,
        })),
        false,
        "bucket-a",
      ),
  });

  assert.ok(run);
  assert.equal(decisions, 0);
  assert.equal(run.result.move, false);
  assert.ok(run.result.items.every((item) => item.status === "copied"));
  const current = { connectionId: "conn-1", bucket: "bucket-a", prefix: "work/" };
  const origin = {
    connectionId: "conn-1",
    bucket: "bucket-a",
    prefix: "work/",
    files: fullFiles,
  };
  const update = applyBatchTransferToListing(
    { prefix: "work/", folders: [], files: fullFiles, nextToken: undefined },
    run.result,
    origin,
    "bucket-a",
    "archive/",
    current,
  );
  assert.ok(update);
  assert.deepEqual(
    update.listing.files.map((item) => item.key),
    ["work/a.png", "work/b.png"],
  );
});

test("generic multi-select copy flow uses keep-both and conditional writes for conflicts", async () => {
  const files = [file("work/a.png"), file("work/b.png")];
  const seen: Array<{ from: string; to: string; ifNoneMatch: boolean }> = [];
  let decisions = 0;
  const run = await runFileTransferFlow(files, "archive/", "bucket-a", false, {
    objectExists: async (key) => key === "archive/a.png",
    decide: async () => {
      decisions += 1;
      return "keepBoth";
    },
    transfer: async ({ items }) => {
      seen.push(...items);
      return batchTransferResultFromItems(
        items.map((item) => ({
          from: item.from,
          to: item.to,
          status: "copied" as const,
        })),
        false,
        "bucket-a",
      );
    },
  });

  assert.ok(run);
  assert.equal(decisions, 1);
  assert.deepEqual(seen, [
    { from: "work/a.png", to: "archive/a (1).png", ifNoneMatch: true },
    { from: "work/b.png", to: "archive/b.png", ifNoneMatch: true },
  ]);
  assert.equal(run.result.move, false);
});

test("generic copy flow keeps copy mode through batches over 100 items", async () => {
  const files = Array.from({ length: 101 }, (_, index) =>
    file(`src/f${index}.png`),
  );
  const batchSizes: number[] = [];
  const run = await runFileTransferFlow(files, "archive/", "bucket-a", false, {
    objectExists: async () => false,
    decide: async () => {
      throw new Error("there should be no conflicts");
    },
    transfer: async ({ items }) => {
      batchSizes.push(items.length);
      return batchTransferResultFromItems(
        items.map((item) => ({
          from: item.from,
          to: item.to,
          status: "copied" as const,
        })),
        false,
        "bucket-a",
      );
    },
  });

  assert.ok(run);
  assert.deepEqual(batchSizes, [100, 1]);
  assert.equal(run.batches.length, 2);
  assert.equal(run.result.move, false);
  assert.equal(run.result.items.length, 101);
  assert.ok(run.result.items.every((item) => item.status === "copied"));
});
