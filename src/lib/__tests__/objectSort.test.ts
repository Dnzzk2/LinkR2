import test from "node:test";
import assert from "node:assert/strict";
import type { FileEntry, UploadItem } from "../../types";
import { parseObjectDisplay, changeObjectSort, objectRows } from "../objectSort";

const fixture = (name: string, size: number, lastModified = ""): FileEntry => ({
  key: "folder/" + name, name, size, lastModified,
});
const files = [
  fixture("item11.PNG", 7, "2026-01-05T00:00:00Z"),
  fixture("item2.txt", 2, "2026-01-05T01:00:00+02:00"),
  fixture("item1.csv", 7),
];
const folders = ["Album10", "Album2"].map(name => ({ prefix: name + "/", name }));
const base = parseObjectDisplay(null);

test("only sort loaded rows, preserve the original listing and keep folders first", () => {
  const { visibleFolders, sortedFiles } = objectRows(folders, files, [], "", base);
  assert.deepEqual(visibleFolders.map(f => f.name), ["Album2", "Album10"]);
  assert.deepEqual(sortedFiles, [files[2], files[1], files[0]]);
  assert.equal(files[0].name, "item11.PNG");
  assert.equal(folders[0].name, "Album10");
  assert.deepEqual(objectRows(folders, files, [], "item1", changeObjectSort(base, "name")).sortedFiles,
    [files[0], files[2]]);
});

test("date sort handles offsets and unknown dates, ties use natural order", () => {
  const latest = changeObjectSort(base, "modified");
  assert.equal(latest.dir, "desc");
  assert.deepEqual(objectRows([], files, [], "", latest).sortedFiles, files);
  assert.deepEqual(objectRows([], files, [], "", changeObjectSort(latest, "modified")).sortedFiles,
    [files[1], files[0], files[2]]);
  assert.deepEqual(objectRows([], files, [], "", changeObjectSort(base, "size")).sortedFiles,
    [files[2], files[0], files[1]]);
});

test("file types sort case-insensitively and uploads do not enter selected ranges", () => {
  const upload: UploadItem = { id: "u", name: "book.jpg", key: "book.jpg", status: "uploading", mode: "single", progress: 0.7 };
  const rows = objectRows([], files, [upload], "", changeObjectSort(base, "type"));
  assert.deepEqual(rows.sortedFiles, [files[2], files[0], files[1]]);
  assert.equal(rows.fileRows[1].kind, "upload");
});

test("saved R2 display preferences are independent from manual local order", () => {
  const saved = { layout: "list", field: "type", dir: "desc" };
  assert.deepEqual(parseObjectDisplay(JSON.stringify(saved)), saved);
  assert.deepEqual(parseObjectDisplay('{"layout":"gallery","field":"manual","dir":"other"}'), base);
  assert.deepEqual(parseObjectDisplay("{"), base);
});
