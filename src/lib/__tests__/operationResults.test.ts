import test from "node:test";
import assert from "node:assert/strict";
import {
  deleteResult, downloadItems, downloadResult, localDeleteResult, unknownResult, type DownloadPlan,
} from "../operationResults";

const scope = { connectionId: "cloud-1", bucket: "photos", prefix: "work/" };
const files = ["holiday/a.jpg", "other/a.jpg", "b.jpg"].map((name, i) => ({
  name, key: "work/" + name, size: i + 1, lastModified: "", etag: "v" + i,
}));
const plan: DownloadPlan = { ...scope, files, preserveStructure: true };
const destination = { kind: "space" as const, spaceId: "local-1", subpath: "Photos" };
const saved = {
  key: files[0].key, name: "a-1.jpg", relativePath: "holiday/a-1.jpg",
  path: "/test/Photos/holiday/a-1.jpg", size: 123, revealId: "one-file",
};

test("download result shows the saved name, size, exact path and server-issued reveal handle", () => {
  const result = downloadResult(plan, destination, "Photos", { saved: [saved], errors: [] });
  assert.deepEqual(result.rows[0], {
    status: "ok", key: files[0].key, name: "a-1.jpg", path: saved.path, renamed: true,
    size: 123, revealId: "one-file",
  });
  assert.deepEqual(result.rows.slice(1).map(row => row.status), ["unknown", "unknown"]);
  assert.equal(result.retry, undefined);
});

test("retry one failed download with the original source, destination and relative hierarchy", () => {
  const result = downloadResult(plan, destination, "Photos", {
    saved: [saved], errors: [
      { key: files[1].key, message: "network", code: "download_failed" },
      { key: files[2].key, message: "invalid", code: "invalid_name" },
    ],
  });
  assert.equal(result.retry?.kind, "download");
  assert.deepEqual(result.retry.destination, destination);
  assert.deepEqual(result.retry.plan, { ...plan, files: [files[1]] });
  assert.deepEqual(downloadItems(result.retry.plan), [{ key: files[1].key, name: "other/a.jpg" }]);
});

test("contradictory results and missing acknowledgements never authorize retry", () => {
  const result = downloadResult(plan, destination, "Photos", { saved: [saved], errors: [
    { key: saved.key, message: "conflict" }, { key: "extra", message: "unknown" },
  ] });
  assert.ok(result.rows.every(row => row.status === "unknown"));
  assert.equal(result.retry, undefined);
  assert.equal(unknownResult("download", "Photos", ["file"], "timeout").retry, undefined);
});

test("only a definite refusal can reuse a confirmed delete version in a fresh prompt", () => {
  const result = deleteResult(scope, files, { deleted: [files[0].key], errors: [
    { key: files[1].key, code: "failed", retryable: true },
    { key: files[2].key, code: "remote_changed" },
  ] });
  assert.deepEqual(result.rows.map(row => row.status), ["ok", "failed", "failed"]);
  assert.deepEqual(result.retry, { kind: "delete", ...scope, versions: { [files[1].key]: "v1" } });
});

test("delete retry excludes unknown outcomes, stale versions, folders and missing tags", () => {
  for (const code of ["remote_changed", "version_missing", "missing", "unsupported", "outcome_unknown", undefined]) {
    const result = deleteResult(scope, files, { deleted: [], errors: [{ key: files[1].key, code }] });
    assert.equal(result.retry, undefined);
    assert.equal(result.rows[0].status, "unknown");
  }
  const result = deleteResult(scope, [{ key: "a/" , etag: "ok" }, { key: "b" }], {
    deleted: [], errors: [{ key: "a/", code: "failed" }, { key: "b", code: "unverified" }],
  });
  assert.equal(result.retry, undefined);
});

test("local trash results keep the original scope and never generate cloud actions", () => {
  const result = localDeleteResult("Library", ["a", "b", "c"], [
    { path: "b", code: "local_changed" }, { path: "a", code: "trashed" },
  ]);
  assert.deepEqual(result.rows.map(row => row.status), ["ok", "failed", "unknown"]);
  assert.equal(result.kind, "trash");
  assert.equal(result.retry, undefined);
});
