import assert from "node:assert/strict";
import test from "node:test";
import { confirmedLocalDeletes, DEFAULT_TRASH_LOCAL } from "../localDelete";

const first = {
  spaceId: "s1", spaceName: "Demo", relativePath: "photo.jpg", name: "photo.jpg",
  keys: ["a"], exists: true, fingerprint: "v1",
};
const second = { ...first, relativePath: "b.jpg", keys: ["b"] };

test("cloud deletion defaults to retaining local files", () => {
  assert.equal(DEFAULT_TRASH_LOCAL, false);
});

test("cloud-only deletion has no local cleanup plan", () => {
  assert.equal(confirmedLocalDeletes([], ["remote-key"]).size, 0);
});

test("unconfirmed cloud deletes never trash a local original", () => {
  assert.equal(confirmedLocalDeletes([first], []).size, 0);
  assert.equal(confirmedLocalDeletes([{ ...first, keys: [] }], ["a"]).size, 0);
  assert.equal(confirmedLocalDeletes([{ ...first, fingerprint: "" }], ["a"]).size, 0);
});

test("partial deletes keep failed files and shared originals", () => {
  const shared = { ...first, relativePath: "shared.jpg", keys: ["a", "b"] };
  const result = confirmedLocalDeletes([first, second, shared], ["a"]);
  assert.deepEqual([...result.get("s1")!], [["photo.jpg", "v1"]]);
  assert.equal(confirmedLocalDeletes([shared], ["a", "b"]).size, 1);
});

test("deletion retains the exact path and version per space", () => {
  const other = { ...first, spaceId: "s2", relativePath: " photo.jpg", fingerprint: "v2" };
  const result = confirmedLocalDeletes([first, other], ["a"]);
  assert.equal(result.get("s1")?.get("photo.jpg"), "v1");
  assert.equal(result.get("s2")?.get(" photo.jpg"), "v2");
});
