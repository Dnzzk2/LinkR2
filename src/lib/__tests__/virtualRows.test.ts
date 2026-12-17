import assert from "node:assert/strict";
import test from "node:test";

import { clampVirtualRange, computeVirtualWindow } from "../virtualRows";

test("virtual window covers the viewport plus four overscan rows", () => {
  assert.deepEqual(
    computeVirtualWindow({ count: 1000, rowHeight: 36, overscan: 4, scrollTop: 3600, viewportHeight: 300, listTop: 0 }),
    { start: 96, end: 113 },
  );
  assert.deepEqual(
    computeVirtualWindow({ count: 1000, rowHeight: 36, overscan: 4, scrollTop: 3600, viewportHeight: 300, listTop: 100 }),
    { start: 93, end: 110 },
  );
});

test("virtual window boundaries stop at the first and last rows", () => {
  assert.deepEqual(
    computeVirtualWindow({ count: 10, rowHeight: 36, overscan: 4, scrollTop: 0, viewportHeight: 300, listTop: 72 }),
    { start: 0, end: 10 },
  );
  assert.deepEqual(
    computeVirtualWindow({ count: 1000, rowHeight: 36, overscan: 4, scrollTop: 35800, viewportHeight: 300, listTop: 0 }),
    { start: 990, end: 1000 },
  );
  assert.deepEqual(
    computeVirtualWindow({ count: 0, rowHeight: 36, overscan: 4, scrollTop: 0, viewportHeight: 300, listTop: 0 }),
    { start: 0, end: 0 },
  );
});

test("clampVirtualRange makes stale deep windows safe after filtering", () => {
  assert.deepEqual(clampVirtualRange({ start: 800, end: 820 }, 5), { start: 4, end: 5 });
  assert.deepEqual(clampVirtualRange({ start: 800, end: 820 }, 0), { start: 0, end: 0 });
  assert.deepEqual(clampVirtualRange({ start: -20, end: -5 }, 10), { start: 0, end: 0 });
  assert.deepEqual(clampVirtualRange({ start: 0, end: 8 }, 5), { start: 0, end: 5 });
});
