import test from "node:test";
import assert from "node:assert/strict";

import { splitMiddle } from "../middleTruncate";

test("short filenames stay whole so their extension is never clipped", () => {
  assert.equal(splitMiddle("ds.png"), null);
  assert.equal(splitMiddle("README.md"), null);
  assert.equal(splitMiddle("a"), null);
});

test("long filenames keep the extension fixed while the stem truncates", () => {
  assert.deepEqual(splitMiddle("a-very-long-invoice-document.png"), {
    head: "a-very-long-invoice-document",
    tail: ".png",
  });
  assert.deepEqual(splitMiddle("backup.archive.tar.gz"), {
    head: "backup.archive",
    tail: ".tar.gz",
  });
});

test("paths keep the extension and split the directory prefix", () => {
  assert.deepEqual(splitMiddle("reports/2026/final-document.pdf"), {
    head: "reports/2026/final-document",
    tail: ".pdf",
  });
});

test("an extension that would dominate the tail is not pinned", () => {
  const parts = splitMiddle("a.veryveryverylongextension");
  assert.notEqual(parts?.tail, ".veryveryverylongextension");
});
