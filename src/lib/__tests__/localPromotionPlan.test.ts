import test from "node:test";
import assert from "node:assert/strict";

import type { LocalFileEntry } from "../../types";
import {
  copyPromotionText,
  inspectLinkSelection,
  planPromotion,
} from "../localPromotionPlan";

const limit = 50 * 1024 * 1024;
function entry(name: string, size = 1): LocalFileEntry {
  return { relativePath: name, name, size, version: "v1", lastModified: "",
    contentType: "image/png", uploads: [] };
}
function index(...files: LocalFileEntry[]) {
  return new Map(files.map(file => [file.relativePath, file]));
}

test("manual upload checks the whole batch, counts duplicates once and retains all byte sizes", () => {
  const files = Array.from({ length: 21 }, (_, i) => entry(String(i), limit));
  const selection = files.slice(0, 20).map(file => file.name);
  const catalog = index(...files);
  const accepted = planPromotion([...selection, "0"], catalog);
  assert.equal(accepted.valid, true);
  assert.equal(accepted.paths.length, 20);
  assert.equal(accepted.bytes, limit * 20);
  const extra = planPromotion([...selection, "20"], catalog);
  assert.equal(extra.valid, false);
  assert.equal(extra.tooMany, true);
  files[0].size++;
  files[7].size++;
  const invalid = planPromotion(selection, catalog);
  assert.deepEqual(invalid.issues.map(issue => issue.path), ["0", "7"]);
  assert.equal(invalid.bytes, limit * 20 + 2);
  assert.equal(invalid.valid, false);
  assert.equal(planPromotion([], catalog).valid, false);
});

test("manual upload requires a current version, including on drag and archive", () => {
  const files = index({ ...entry("lost"), version: undefined }, entry("changed"),
    entry("bad-size", NaN), entry("__proto__"));
  const plan = planPromotion(["lost", "changed", "bad-size", "missing", "__proto__"], files, {
    action: "archive", versions: { changed: "v0", ["__proto__"]: "v1" },
  });
  assert.equal(plan.valid, false);
  assert.deepEqual(plan.issues.map(({ path }) => path), ["lost", "changed", "bad-size", "missing"]);
  assert.equal(plan.versions["__proto__"], "v1");
});

test("only explicit publishing restricts the selection to JPEG and PNG", () => {
  const files = index(entry("a.PNG"), entry("b.JPEG"), entry("c.jpg"), entry("d.pdf"));
  const paths = [...files.keys()];
  assert.equal(planPromotion(paths, files).valid, true);
  assert.equal(planPromotion(paths, files, { action: "archive" }).valid, true);
  assert.deepEqual(planPromotion(paths, files, { action: "webp" }).issues.map(x => x.path), ["d.pdf"]);
  assert.equal(planPromotion(paths.slice(0, 3), files, { action: "webp" }).valid, true);
});

test("get links inspects selected pending files only and stops on missing or changed versions", async () => {
  const old = { ...entry("scan.png"), metadataPending: true };
  const files = index(old, entry("local.png"), { ...entry("outside.png"), metadataPending: true });
  const paths = ["scan.png", "local.png"];
  const selection = planPromotion(paths, files);
  const verified = { ...old, metadataPending: false, uploads: [
    { connectionId: "a", bucket: "b", key: "k", uploadId: "current", uploadedAt: "", url: "",
      formattedLink: "", isPublicHost: false, isPresigned: true },
  ] };
  const resolved = await inspectLinkSelection(selection, files, async pending => {
    assert.deepEqual(pending, [{ relativePath: "scan.png", version: "v1" }]);
    return [verified];
  });
  assert.equal(resolved.get("scan.png")?.uploads[0].uploadId, "current");
  assert.equal(resolved.get("local.png")?.uploads.length, 0);
  assert.equal(files.get("scan.png")?.metadataPending, true);
  for (const result of [[], [old], [{ ...verified, version: "v2" }]]) {
    await assert.rejects(inspectLinkSelection(selection, files, async () => result));
  }
  await assert.rejects(inspectLinkSelection(planPromotion(["gone"], files), files, async () => assert.fail()));
});

test("normal uploads never write to the clipboard and explicit copying avoids double writes", async () => {
  const writes: string[] = [];
  const write = async (value: string) => { writes.push(value); };
  const result = { clipboardText: "https://example.test/item", copied: false };
  assert.equal(await copyPromotionText(false, result, write), false);
  assert.equal(await copyPromotionText(true, { ...result, copied: true }, write), true);
  assert.equal(await copyPromotionText(true, { ...result, clipboardText: "" }, write), false);
  assert.deepEqual(writes, []);
  assert.equal(await copyPromotionText(true, result, write), true);
  assert.deepEqual(writes, [result.clipboardText]);
  assert.equal(await copyPromotionText(true, result, async () => { throw new Error("denied"); }), false);
});
