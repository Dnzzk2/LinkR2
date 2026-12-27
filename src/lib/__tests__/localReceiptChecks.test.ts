import test from "node:test";
import assert from "node:assert/strict";
import { applyInspections, ReceiptCheckCache, verificationScope, visibleChecks } from "../localReceiptChecks";
import { localMaterialStatus, type LocalCloudCheck } from "../localStatus";
import type { LocalFileEntry, UploadReceipt } from "../../types";

const receipt: UploadReceipt = {
  connectionId: "conn", bucket: "work", key: "a.png", uploadId: "v1", etag: "one",
  url: "", formattedLink: "", isPresigned: true, isPublicHost: false, uploadedAt: "2026-12-25",
};
function file(i: number): LocalFileEntry {
  return { name: String(i), relativePath: String(i), lastModified: "", size: 12,
    version: "current", contentType: "image/png", uploads: [{ ...receipt, key: String(i) }] };
}

test("only visible items from 500 local receipts are scheduled and repeated visits reuse results", async () => {
  const files = Array.from({ length: 500 }, (_, i) => file(i));
  const visible = new Set(["31", "32", "33"]);
  const cache = new ReceiptCheckCache();
  let calls = 0;
  const read = async () => { calls++; return { status: "ok" as const }; };
  const visit = (now: number) => Promise.all(visibleChecks(files, visible).map(item =>
    cache.verify(item.receipt, read, now),
  ));
  await Promise.all([visit(100), visit(150)]);
  await visit(250);
  assert.equal(calls, 3);
  visible.add("34");
  await visit(400);
  assert.equal(calls, 4);
  await visit(400_000);
  assert.equal(calls, 8);
});

test("a paused check retains its last observation but a new upload cannot inherit it", async () => {
  const cache = new ReceiptCheckCache();
  await cache.verify(receipt, async () => ({ status: "missing" }), 5);
  cache.invalidate(receipt);
  const paused = await cache.verify(receipt, async () => ({ status: "unverified", paused: true }), 10);
  assert.equal(paused.status, "missing");
  assert.equal(paused.paused, true);
  assert.equal(cache.read({ ...receipt, uploadId: "v2" }, 15), undefined);
  assert.equal(cache.read({ ...receipt, etag: "two" }, 15), undefined);
});

test("multiple scroll generations share four slots and skip rows that left before starting", async () => {
  const cache = new ReceiptCheckCache();
  let release!: () => void;
  const finished = new Promise<void>(resolve => { release = resolve; });
  let active = 0;
  let peak = 0;
  const started: number[] = [];
  let current = 0;
  function visit(start: number) {
    const generation = ++current;
    return Array.from({ length: 4 }, (_, pos) => {
      const id = start + pos;
      return cache.verify(file(id).uploads[0], async () => {
        started.push(id);
        peak = Math.max(peak, ++active);
        await finished;
        active--;
        return { status: "ok" };
      }, 100, () => generation === current);
    });
  }
  const first = visit(0);
  await Promise.resolve();
  const second = visit(4);
  const third = visit(7);
  await Promise.resolve();
  assert.deepEqual(started, [0, 1, 2, 3]);
  release();
  await Promise.all([...first, ...second, ...third]);
  assert.equal(peak, 4);
  assert.deepEqual(started, [0, 1, 2, 3, 7, 8, 9, 10]);
  assert.equal(cache.read(file(4).uploads[0], 180), undefined);
});

test("the unverified filter does not drain 500 receipts when a visible row disappears", () => {
  const files = Array.from({ length: 500 }, (_, i) => file(i));
  const first = new Set(["0", "1", "2"]);
  const next = new Set(["1", "2", "3"]);
  assert.equal(verificationScope(first, true).size, 0);
  assert.equal(visibleChecks(files, verificationScope(first, true, first)).length, 3);
  assert.deepEqual([...verificationScope(next, true, first)], ["1", "2"]);
  assert.equal(verificationScope(new Set(["3", "4", "5"]), true, first).size, 0);
  assert.equal(verificationScope(next, false), next);
});

test("a lock prevents late remote results from repopulating the receipt cache", async () => {
  const cache = new ReceiptCheckCache();
  let finish!: (result: LocalCloudCheck) => void;
  const run = cache.verify(receipt, () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  cache.clear();
  finish({ status: "ok" });
  await run;
  assert.equal(cache.read(receipt), undefined);
});

test("delayed local metadata never binds an old receipt to a newer file", () => {
  const item = { ...file(1), metadataPending: true, uploads: [] };
  assert.equal(localMaterialStatus(item), "unverified");
  assert.equal(visibleChecks([item], new Set(["1"])).length, 0);
  assert.equal(applyInspections([item], [{...file(1), version: "old"}])[0], item);
  assert.equal(applyInspections([item], [file(1)])[0].uploads.length, 1);
});
