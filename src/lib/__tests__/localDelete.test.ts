import assert from "node:assert/strict";
import test from "node:test";
import { localDeletePlan, DEFAULT_TRASH_LOCAL } from "../localDelete";
import type { LocalFileEntry } from "../../types";

const photo: LocalFileEntry = {
  relativePath: "cards/ photo.jpg", name: " photo.jpg", version: "v1", fingerprint: "hash",
  contentType: "image/jpeg", lastModified: "", size: 3, uploads: [],
};

test("cloud deletion defaults to retaining local files", () => {
  assert.equal(DEFAULT_TRASH_LOCAL, false);
});

test("a confirmation captures the exact file path and version before a refresh", () => {
  const selected = { ...photo };
  const plan = localDeletePlan("A", [selected]);
  selected.relativePath = "new";
  selected.version = "v2";
  assert.deepEqual(plan, { spaceId: "A", items: [
    { path: "cards/ photo.jpg", version: "v1", fingerprint: "hash", intent: "local" },
  ] });
});

test("visible receipts cannot implicitly add a remote action", () => {
  const uploads = [{ key: "key" }] as LocalFileEntry["uploads"];
  assert.deepEqual(localDeletePlan("A", [{ ...photo, uploads }]), localDeletePlan("A", [photo]));
});

test("a missing version never gets filled from another item", () => {
  const result = localDeletePlan("B", [photo, { name: "folder", relativePath: "folder" }]);
  assert.deepEqual(result.items[1], { path: "folder", version: "", intent: "local" });
});

test("same-name local files in different spaces retain independent versions", () => {
  const a = localDeletePlan("A", [photo]);
  const b = localDeletePlan("B", [{ ...photo, version: "v2" }]);
  assert.equal(a.spaceId, "A");
  assert.equal(b.spaceId, "B");
  assert.equal(a.items[0].version, "v1");
  assert.equal(b.items[0].version, "v2");
});
