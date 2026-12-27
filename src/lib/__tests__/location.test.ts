import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyTrail, forgetPlace, parseLocation, resolveLocalPlace, samePlace,
  stepTrail, visitPlace, type Place,
} from "../location";

const base = { connectionId: "r2", bucket: "photos", prefix: "album/", view: "objects" };
const local = (subpath: string, spaceId = "a"): Place => ({ view: "local", spaceId, subpath });
const all = () => true;

test("old locations survive, invalid or incomplete local state is ignored", () => {
  assert.deepEqual(parseLocation(JSON.stringify(base)), base);
  assert.equal(parseLocation("{"), null);
  assert.equal(parseLocation('{"view":"local"}'), null);
  assert.equal(parseLocation(JSON.stringify({ ...base, view: "local" }))?.view, "objects");
});

test("local-only workspaces restore relative paths without a cloud connection", () => {
  const saved = parseLocation(JSON.stringify({
    connectionId: "", bucket: "", prefix: "", view: "local",
    localSpaceId: "a", localSubpath: "参考/ 01 ", rootPath: "/never-restore",
  }));
  assert.deepEqual(resolveLocalPlace(saved, [{ id: "a", exists: true }]), local("参考/ 01 "));
  assert.deepEqual(resolveLocalPlace(saved, [{ id: "a", exists: false }]), local(""));
  assert.equal(resolveLocalPlace(saved, [{ id: "b", exists: true }]), null);
  assert.ok(saved && !("rootPath" in saved));
});

test("corrupt or absolute saved paths fall back to the root of the same space", () => {
  for (const localSubpath of ["/home", "..", "a/../b", "C:/a", "\\a", "x\0y", 1, null, "a//b", "./here"]) {
    const data = parseLocation(JSON.stringify({ ...base, view: "local", localSpaceId: "a", localSubpath }));
    assert.deepEqual(resolveLocalPlace(data, [{ id: "a", exists: true }]), local(""));
  }
});

test("back then forward skips removed spaces, branches only on a new place", () => {
  const trail = [local(""), local("", "gone"), local("x")].reduce(visitPlace, emptyTrail);
  const available = (place: Place) => place.view === "local" && place.spaceId !== "gone";
  const back = stepTrail(trail, -1, available)!;
  assert.equal(back.cursor, 0);
  assert.equal(visitPlace(back, local("")), back);
  assert.equal(stepTrail(back, 1, available)?.cursor, 2);
  const branch = visitPlace(back, local("new"));
  assert.equal(stepTrail(branch, 1, available), null);
  assert.deepEqual(branch.entries, [local(""), local("new")]);
});

test("unavailable folders are evicted and the history is bounded", () => {
  const trail = Array.from({ length: 128 }, (_, i) => local(String(i))).reduce(visitPlace, emptyTrail);
  assert.equal(trail.entries.length, 64);
  const back = stepTrail(trail, -1, all)!;
  const next = forgetPlace(back, local("126"));
  assert.deepEqual(next.entries[next.cursor], local("125"));
  assert.equal(samePlace(next.entries.at(-1), local("127")), true);
  assert.equal(samePlace(next.entries.at(-1), local("127", "other")), false);
});

test("identical bucket names on different connections stay distinct in history", () => {
  const cloud: Place = { ...base, view: "objects" };
  assert.equal(samePlace(cloud, { ...cloud, connectionId: "other" }), false);
  assert.equal(samePlace(cloud, { ...cloud, prefix: "other/" }), false);
});
