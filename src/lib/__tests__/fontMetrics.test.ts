import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOpticalFontVars,
  computeOpticalDropEm,
  needsOpticalAlignment,
} from "../fontMetrics";

test("system fonts inside the deadzone produce zero optical shift", () => {
  // Real macOS WKWebView PingFang SC at 100px: emAscent=96.8, emDescent=21.2, capHeight=70.5 -> 0.0255 < 0.03 deadzone
  assert.equal(computeOpticalDropEm(96.8, 21.2, 70.5, 0, 100), 0);
  // HuiwenMincho at 100px: emAscent=84.4, emDescent=15.6, capHeight=68.5 -> 0.0015 -> 0
  assert.equal(computeOpticalDropEm(84.4, 15.6, 68.5, 0, 100), 0);
});

test("downward-sitting CJK serif/fangsong fonts yield a positive optical drop", () => {
  // Real macOS WKWebView Zhuque Fangsong at 100px: emAscent=115, emDescent=25, capHeight=63.7
  const drop = computeOpticalDropEm(115, 25, 63.7, 0, 100);
  assert.ok(drop > 0.13 && drop < 0.135, `expected ~0.1315em, got ${drop}`);
});

test("upward-sitting CJK fonts yield a negative optical drop", () => {
  // Real macOS WKWebView KingHwaOldSong at 100px: emAscent=96, emDescent=35, capHeight=71.5
  const drop = computeOpticalDropEm(96, 35, 71.5, 0, 100);
  assert.ok(drop < -0.05 && drop > -0.055, `expected ~-0.0525em, got ${drop}`);
});

test("extreme font metrics are safely clamped to avoid layout distortion", () => {
  assert.equal(computeOpticalDropEm(160, 0, 40, 0, 100), 0.16);
  assert.equal(computeOpticalDropEm(30, 70, 80, 0, 100), -0.16);
  assert.equal(computeOpticalDropEm(Number.NaN, 10, 20, 5, 100), 0);
});

test("buildOpticalFontVars computes balanced pill padding & shift tokens", () => {
  const zero = buildOpticalFontVars(0);
  assert.equal(zero.adjusted, false);
  assert.equal(zero.iconY, "0em");
  assert.equal(zero.pillPadT, "0em");
  assert.equal(zero.pillPadB, "0em");
  assert.equal(zero.pillShiftY, "0em");

  const down = buildOpticalFontVars(0.1315);
  assert.equal(down.adjusted, true);
  assert.equal(down.iconY, "0.1315em");
  assert.equal(down.pillPadT, "0em");
  assert.equal(down.pillPadB, "0.2367em");
  assert.equal(down.pillShiftY, "0.1184em");

  const up = buildOpticalFontVars(-0.0525);
  assert.equal(up.adjusted, true);
  assert.equal(up.iconY, "-0.0525em");
  assert.equal(up.pillPadT, "0.0945em");
  assert.equal(up.pillPadB, "0em");
  assert.equal(up.pillShiftY, "-0.0473em");

  assert.equal(needsOpticalAlignment("system"), false);
  assert.equal(needsOpticalAlignment("geist"), false);
  assert.equal(needsOpticalAlignment("inter"), false);
  assert.equal(needsOpticalAlignment("jetbrains"), false);
  assert.equal(needsOpticalAlignment("serif"), true);
  assert.equal(needsOpticalAlignment("local:Zhuque Fangsong"), true);
});
