import test from "node:test";
import assert from "node:assert/strict";
import type { LocalListing } from "../../types";
import { localDeletePlan } from "../localDelete";
import { LocalListingRequests } from "../localListingRequests";

function deferred() {
  let resolve!: (value: LocalListing) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<LocalListing>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function directory(id: string, subpath = ""): LocalListing {
  return {
    space: { id, name: id, rootPath: "/" + id, createdAt: "" },
    subpath, exists: true, folders: [],
    files: [{ name: "photo.jpg", relativePath: subpath ? subpath + "/photo.jpg" : "photo.jpg", size: 1, lastModified: "",
      contentType: "image/jpeg", uploads: [], version: id }],
  };
}

for (const reject of [false, true]) {
  test("late " + (reject ? "failure" : "success") + " cannot change B or its delete target", async () => {
    const a = new LocalListingRequests("A", "");
    const b = new LocalListingRequests("B", "cards/");
    const pending = deferred();
    const events: string[] = [];
    let target;
    const view = {
      success: (data: LocalListing) => {
        target = localDeletePlan(data.space.id, data.files);
        events.push([data.space.id, data.subpath, data.files[0].version].join("/"));
      },
      error: () => events.push("error"), done: () => events.push("done"),
    };
    a.activate();
    const old = a.run(() => pending.promise, view);
    a.dispose();
    b.activate();
    await b.run(async (id, path) => directory(id, path), view);
    if (reject) pending.reject(Error("timeout"));
    else pending.resolve(directory("A"));
    await old;
    await a.run(async () => directory("A"), view);
    assert.deepEqual(events, ["B/cards/B", "done"]);
    assert.deepEqual(target, { spaceId: "B", items: [
      { path: "cards/photo.jpg", version: "B", intent: "local" },
    ] });
  });
}

test("only the latest refresh commits, including when returning to A", async () => {
  const a = new LocalListingRequests("A", "");
  a.activate();
  const p = deferred();
  const events: string[] = [];
  const view = {
    success: (data: LocalListing) => events.push(data.space.id),
    error: () => events.push("error"), done: () => events.push("done"),
  };
  const stale = a.run(() => p.promise, view);
  a.dispose();
  a.activate();
  const slow = a.run(() => p.promise, view);
  await a.run(async () => directory("A"), view);
  p.reject(new Error("late"));
  await Promise.all([stale, slow]);
  assert.deepEqual(events, ["A", "done"]);
  await a.run(async () => directory("A", "wrong"), view);
  assert.deepEqual(events.slice(-2), ["error", "done"]);
});
