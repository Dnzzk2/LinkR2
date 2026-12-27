import assert from "node:assert/strict";
import test from "node:test";

import {
  computeHeroFlightKeyframes,
  computeViewerTargetRect,
} from "../previewTransition";

test("the hero lands at the same fitted rect before and after sidebar collapse", () => {
  const square = { width: 1000, height: 1000 };
  const wide = { left: 11, top: 59, width: 970, height: 742 };
  assert.deepEqual(computeViewerTargetRect(wide, square, 0, 0),
    { left: 125, top: 59, width: 742, height: 742 });
  const compact = { left: 11, top: 59, width: 786, height: 562 };
  assert.deepEqual(computeViewerTargetRect(compact, square, 0, 0),
    { left: 123, top: 59, width: 562, height: 562 });
  const noPanel = { ...wide, width: 1258 };
  const mobile = { left: 1, top: 49, width: 388, height: 746 };
  assert.deepEqual(computeViewerTargetRect(mobile, { width: 800, height: 400 }, 0, 0),
    { left: 1, top: 325, width: 388, height: 194 });
  for (const stage of [wide, compact, noPanel, { left: 0, top: 48, width: 1065.25, height: 740.5 }]) {
    for (const natural of [square, { width: 3000, height: 800 }, { width: 128, height: 128 }]) {
      for (const margin of [0, 12.75, 250]) {
        const before = { ...stage, left: stage.left + margin, width: stage.width - margin };
        assert.deepEqual(computeViewerTargetRect(before, natural, margin),
          computeViewerTargetRect(stage, natural));
      }
    }
  }
});

test("computeHeroFlightKeyframes maps matching-aspect tiles without cropping", () => {
  const fullRect = { left: 200, top: 100, width: 600, height: 400 };
  const cardRect = { left: 50, top: 200, width: 150, height: 100 };
  const kf = computeHeroFlightKeyframes(fullRect, cardRect, 8, "contain", false);
  assert.equal(kf.cardTransform, "translate3d(-150px, 100px, 0) scale(0.25)");
  assert.equal(kf.cardClipPath, "inset(0px 0px 0px 0px round 32px)");
  assert.equal(kf.fullTransform, "translate3d(0px, 0px, 0) scale(1)");
  assert.equal(kf.fullClipPath, "inset(0px 0px 0px 0px round 0px)");
});

test("computeHeroFlightKeyframes crops clamped tall object-top masonry cards from the bottom only", () => {
  const fullRect = { left: 300, top: 80, width: 300, height: 600 };
  const cardRect = { left: 40, top: 120, width: 150, height: 150 };
  const kf = computeHeroFlightKeyframes(fullRect, cardRect, 10, "cover", true);
  // scale = max(150/300, 150/600) = 0.5, excessY = 600 - 300 = 300
  assert.equal(kf.cardTransform, "translate3d(-260px, 40px, 0) scale(0.5)");
  assert.equal(kf.cardClipPath, "inset(0px 0px 300px 0px round 20px)");
});

test("computeHeroFlightKeyframes center-crops standard cover cards symmetrically", () => {
  const fullRect = { left: 300, top: 80, width: 300, height: 600 };
  const cardRect = { left: 40, top: 120, width: 150, height: 150 };
  const kf = computeHeroFlightKeyframes(fullRect, cardRect, 10, "cover", false);
  // insetTop = 150, insetBottom = 150, ty = 120 - 80 - 150*0.5 = -35
  assert.equal(kf.cardTransform, "translate3d(-260px, -35px, 0) scale(0.5)");
  assert.equal(kf.cardClipPath, "inset(150px 0px 150px 0px round 20px)");
});

test("contain starts on the actual painted image, including letterboxing", () => {
  const photo = { left: 100, top: 100, width: 800, height: 400 };
  const tile = { left: 20, top: 20, width: 100, height: 100 };
  const centered = computeHeroFlightKeyframes(photo, tile, 0, "contain", false);
  assert.equal(centered.cardTransform, "translate3d(-80px, -55px, 0) scale(0.125)");
  const top = computeHeroFlightKeyframes(photo, tile, 0, "contain", true);
  assert.equal(top.cardTransform, "translate3d(-80px, -80px, 0) scale(0.125)");
});

test("portrait originals start horizontally centered in a square card", () => {
  const photo = { left: 100, top: 100, width: 400, height: 800 };
  const tile = { left: 20, top: 20, width: 100, height: 100 };
  const centered = computeHeroFlightKeyframes(photo, tile, 0, "contain", false);
  assert.equal(centered.cardTransform, "translate3d(-55px, -80px, 0) scale(0.125)");
});
