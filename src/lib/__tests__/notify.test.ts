import test from "node:test";
import assert from "node:assert/strict";

import { TOAST_DURATION } from "../notify";

test("notification dwell times match the dynamic island contract", () => {
  assert.equal(TOAST_DURATION.success, 2500);
  assert.equal(TOAST_DURATION.info, 3000);
  assert.equal(TOAST_DURATION.warning, 5000);
  assert.equal(TOAST_DURATION.error, Number.POSITIVE_INFINITY);
  assert.equal(TOAST_DURATION.loading, Number.POSITIVE_INFINITY);
});
