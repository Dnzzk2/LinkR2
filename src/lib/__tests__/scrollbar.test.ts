import assert from "node:assert/strict";
import test from "node:test";

import {
  THUMB_MAX_RATIO,
  THUMB_MIN_PX,
  computeThumbTargetLength,
  easeThumbLength,
} from "../scrollbar";

test("caps thumb length at 40% of track when content barely overflows", () => {
  // Content is 1.05x taller than viewport -> proportional would be ~95%, must cap at 40%.
  const len = computeThumbTargetLength(500, 525, 500);
  assert.equal(len, 500 * THUMB_MAX_RATIO);
});

test("enforces 32px floor on very long content", () => {
  // 100x taller content -> proportional 5px, must floor at 32px.
  const len = computeThumbTargetLength(500, 50_000, 500);
  assert.equal(len, THUMB_MIN_PX);
});

test("computes proportional thumb length between floor and cap", () => {
  // 4x content -> 25% of 400px track = 100px.
  const len = computeThumbTargetLength(400, 1600, 400);
  assert.equal(len, 100);
});

test("handles tiny tracks shorter than 32px without overflowing track", () => {
  const len = computeThumbTargetLength(20, 200, 20);
  assert.equal(len, 20);
});

test("easeThumbLength smoothly converges toward target and snaps near threshold", () => {
  const step1 = easeThumbLength(40, 120, 1 / 60);
  assert.ok(step1 > 40 && step1 < 120);
  const snapped = easeThumbLength(119.9, 120, 1 / 60);
  assert.equal(snapped, 120);
});
