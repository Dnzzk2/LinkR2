import test from "node:test";
import assert from "node:assert/strict";

import { isInternalLocalDrag, LOCAL_DRAG_MIME, LOCAL_FOLDER_DRAG_MIME } from "../localDrag";
import { parentLocalSubpath } from "../localPaths";

test("parentLocalSubpath handles root, nested and trailing-slash paths", () => {
  assert.equal(parentLocalSubpath(""), "");
  assert.equal(parentLocalSubpath("a"), "");
  assert.equal(parentLocalSubpath("a/b"), "a");
  assert.equal(parentLocalSubpath("a/b/c"), "a/b");
  assert.equal(parentLocalSubpath("/a/b/"), "a");
});

test("only local-space drag MIME types count as internal drags", () => {
  const types = (...values: string[]) => ({ types: values }) as unknown as DataTransfer;
  assert.equal(isInternalLocalDrag(types(LOCAL_DRAG_MIME)), true);
  assert.equal(isInternalLocalDrag(types(LOCAL_FOLDER_DRAG_MIME)), true);
  assert.equal(isInternalLocalDrag(types("Files")), false);
  assert.equal(isInternalLocalDrag(types(LOCAL_DRAG_MIME, "Files")), true);
});
