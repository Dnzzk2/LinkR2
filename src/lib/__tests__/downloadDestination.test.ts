import test from "node:test";
import assert from "node:assert/strict";

import { normalizeSpaceSubpath } from "../downloadDestination";

test("normalizeSpaceSubpath trims leading and trailing separators", () => {
  assert.equal(normalizeSpaceSubpath(""), "");
  assert.equal(normalizeSpaceSubpath("sub/"), "sub");
  assert.equal(normalizeSpaceSubpath("/a/b/"), "a/b");
});
