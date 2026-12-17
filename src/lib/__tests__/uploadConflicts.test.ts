import test from "node:test";
import assert from "node:assert/strict";

import {
  UploadConflictError,
  inspectUploadConflicts,
  listExistingNames,
  planUpload,
  plannedUploadBytes,
  type ObjectPageQuery,
} from "../uploadConflicts";

type QueryCall = { prefix: string; token?: string; refresh: boolean };

test("inspection follows every page and only refreshes the first page", async () => {
  const calls: QueryCall[] = [];
  const query: ObjectPageQuery = async (prefix, options) => {
    calls.push({ prefix, token: options.token, refresh: options.refresh });
    if (options.token === undefined) {
      return { files: [{ name: "other.jpg" }], nextToken: "page-2" };
    }
    if (options.token === "page-2") {
      return { files: [{ name: "a.jpg" }] };
    }
    throw new Error("unexpected page");
  };

  const inspection = await inspectUploadConflicts([{ path: "a.jpg" }], query);

  // First page had no conflict; the second page does.
  assert.deepEqual(inspection.remoteConflicts, ["a.jpg"]);
  assert.deepEqual(inspection.conflicts, ["a.jpg"]);
  assert.equal(inspection.pages, 2);
  assert.deepEqual(calls, [
    { prefix: "", token: undefined, refresh: true },
    { prefix: "", token: "page-2", refresh: false },
  ]);
});

test("skip policy leaves conflicting files out of the upload plan", () => {
  const existing = new Map([["", new Set(["a.jpg"])]]);
  const plan = planUpload(
    [{ path: "a.jpg" }, { path: "b.jpg" }],
    existing,
    "skip",
  );

  // Only the non-conflicting file would reach uploadFile (a PUT).
  assert.deepEqual(plan.uploads.map((upload) => upload.path), ["b.jpg"]);
  assert.deepEqual(plan.skipped.map((item) => item.path), ["a.jpg"]);
  assert.equal(plan.skipped[0].reason, "remote-conflict");
  assert.equal(plan.skippedRemoteCount, 1);
});

test("planned upload bytes exclude files removed by the Skip policy", () => {
  const existing = new Map([["", new Set(["a.jpg"])]]);
  const plan = planUpload(
    [
      { path: "a.jpg", file: { size: 400 } },
      { path: "b.jpg", file: { size: 100 } },
    ],
    existing,
    "skip",
  );
  assert.equal(plannedUploadBytes(plan), 100);
});

test("rename policy avoids a remote a (1).jpg", () => {
  const existing = new Map([["", new Set(["a.jpg", "a (1).jpg"])]]);
  const plan = planUpload([{ path: "a.jpg" }], existing, "rename");

  assert.equal(plan.uploads[0].path, "a (2).jpg");
  assert.equal(plan.renamedCount, 1);
  // Planning is pure: the inspected snapshot is not modified with new names.
  assert.equal(existing.get("")?.has("a (2).jpg"), false);
});

test("two same-named inputs each get a result", () => {
  const first = { path: "a.jpg", id: 1 };
  const second = { path: "a.jpg", id: 2 };
  const existing = new Map<string, Set<string>>();

  const renamed = planUpload([first, second], existing, "rename");
  assert.deepEqual(
    renamed.uploads.map((upload) => upload.path),
    ["a.jpg", "a (1).jpg"],
  );
  assert.equal(renamed.renamedCount, 1);
  assert.deepEqual(
    renamed.uploads.map((upload) => upload.candidate.id),
    [1, 2],
  );

  // With a remote a (1).jpg, the second copy must avoid it too.
  const remoteHasSuffix = planUpload(
    [first, second],
    new Map([["", new Set(["a.jpg", "a (1).jpg"])]]),
    "rename",
  );
  assert.deepEqual(
    remoteHasSuffix.uploads.map((upload) => upload.path),
    ["a (2).jpg", "a (3).jpg"],
  );

  // Skip and overwrite still upload one copy and report the other as skipped.
  for (const policy of ["skip", "overwrite"] as const) {
    const plan = planUpload([first, second], existing, policy);
    assert.deepEqual(plan.uploads.map((upload) => upload.path), ["a.jpg"]);
    assert.equal(plan.uploads[0].candidate.id, 2, "last duplicate wins");
    assert.equal(plan.skipped.length, 1);
    assert.equal(plan.skipped[0].reason, "duplicate");
    assert.equal(plan.skippedDuplicateCount, 1);
  }
});

test("a later page failure aborts the scan and propagates the error", async () => {
  let calls = 0;
  const query: ObjectPageQuery = async (_prefix, options) => {
    calls += 1;
    if (options.token === undefined) {
      return { files: [{ name: "first.jpg" }], nextToken: "next-page" };
    }
    throw new Error("续页失败");
  };

  await assert.rejects(
    inspectUploadConflicts([{ path: "a.jpg" }], query),
    /续页失败/,
  );
  assert.equal(calls, 2);
});

test("a repeated pagination token stops instead of looping forever", async () => {
  let calls = 0;
  const query: ObjectPageQuery = async () => {
    calls += 1;
    return { files: [{ name: "a.jpg" }], nextToken: "same-token" };
  };

  await assert.rejects(listExistingNames("", query), (cause: unknown) => {
    assert.ok(cause instanceof UploadConflictError);
    assert.equal(cause.code, "duplicate-token");
    return true;
  });
  assert.equal(calls, 2);
});

test("refreshFirstPage is injectable", async () => {
  const flags: boolean[] = [];
  const query: ObjectPageQuery = async (_prefix, options) => {
    flags.push(options.refresh);
    return { files: [] };
  };

  await listExistingNames("", query, { refreshFirstPage: false });
  assert.deepEqual(flags, [false]);
});

test("same-named files in different subdirectories are independent", async () => {
  const queried: string[] = [];
  const query: ObjectPageQuery = async (prefix) => {
    queried.push(prefix);
    return prefix === "a/"
      ? { files: [{ name: "photo.jpg" }] }
      : { files: [] };
  };
  const candidates = [{ path: "a/photo.jpg" }, { path: "b/photo.jpg" }];

  const inspection = await inspectUploadConflicts(candidates, query);
  assert.deepEqual(inspection.remoteConflicts, ["a/photo.jpg"]);
  assert.equal(inspection.duplicatePaths.length, 0);
  assert.deepEqual(queried.sort(), ["a/", "b/"]);

  const plan = planUpload(candidates, inspection.existing, "rename");
  assert.deepEqual(
    plan.uploads.map((upload) => upload.path),
    ["a/photo (1).jpg", "b/photo.jpg"],
  );
});

test("inspection reports repeated input paths as conflicts", async () => {
  const query: ObjectPageQuery = async () => ({ files: [] });
  const inspection = await inspectUploadConflicts(
    [{ path: "a.jpg" }, { path: "a.jpg" }, { path: "b.jpg" }],
    query,
  );

  assert.deepEqual(inspection.remoteConflicts, []);
  assert.deepEqual(inspection.duplicatePaths, ["a.jpg"]);
  assert.deepEqual(inspection.conflicts, ["a.jpg"]);
});
