import assert from "node:assert/strict";
import test from "node:test";

import {
  LocalImageWarmup,
  actualImageSizeZoom,
  clampImageView,
  fitImageView,
  imageViewMetrics,
  imageViewForViewport,
  panImageView,
  secondaryImageZoom,
  zoomImageViewAt,
} from "../imageViewer";

test("image metrics fit inside the stage, never upscale, and allow reaching 1:1", () => {
  const large = imageViewMetrics(
    { width: 4000, height: 3000 },
    { width: 1000, height: 800 },
    0,
  );
  assert.ok(large);
  assert.equal(large.fitScale, 0.25);
  assert.equal(large.baseWidth, 1000);
  assert.equal(large.baseHeight, 750);
  assert.equal(actualImageSizeZoom(large), 4);

  const small = imageViewMetrics(
    { width: 400, height: 300 },
    { width: 1000, height: 800 },
    0,
  );
  assert.ok(small);
  assert.equal(small.fitScale, 1);
  assert.equal(actualImageSizeZoom(small), 1);
  assert.equal(small.maxZoom, 4);
});

test("double-click zoom covers both axes for tall images so panning is truly 2D", () => {
  const metrics = imageViewMetrics(
    { width: 1000, height: 2000 },
    { width: 1000, height: 800 },
    0,
  );
  assert.ok(metrics);
  const detailZoom = secondaryImageZoom(metrics);
  assert.ok(detailZoom > metrics.coverZoom);
  assert.ok(metrics.baseWidth * detailZoom > 1000);
  assert.ok(metrics.baseHeight * detailZoom > 800);

  const zoomed = zoomImageViewAt(
    fitImageView(),
    detailZoom,
    { x: 0, y: 0 },
    metrics,
  );
  const panned = panImageView(zoomed, 20, -30, metrics);
  assert.ok(panned.x > 0);
  assert.ok(panned.y < 0);
  assert.equal(panned.zoom, detailZoom);
});

test("small images keep a sensible zoom ceiling while large images can reach 1:1", () => {
  const tiny = imageViewMetrics(
    { width: 100, height: 100 },
    { width: 1000, height: 800 },
    0,
  );
  assert.ok(tiny);
  assert.equal(tiny.maxZoom, 4);
  assert.equal(secondaryImageZoom(tiny), 4);

  const huge = imageViewMetrics(
    { width: 8000, height: 6000 },
    { width: 1000, height: 800 },
    0,
  );
  assert.ok(huge);
  assert.equal(huge.maxZoom, 8);
  assert.equal(actualImageSizeZoom(huge), 8);
});

test("zoom at a pointer keeps that image point stationary", () => {
  const metrics = imageViewMetrics(
    { width: 2000, height: 1000 },
    { width: 1000, height: 1000 },
    0,
  );
  assert.ok(metrics);
  const anchor = { x: 100, y: 0 };
  const start = { zoom: 2, x: 20, y: -10 };
  const next = zoomImageViewAt(start, 3, anchor, metrics);
  assert.equal(next.zoom, 3);
  assert.ok(Math.abs(next.x - -20) < 1e-9);
  assert.ok(Math.abs(next.y - -15) < 1e-9);
});

test("pan clamps independently on each axis and resets offsets at fit", () => {
  const metrics = imageViewMetrics(
    { width: 2000, height: 1000 },
    { width: 1000, height: 1000 },
    0,
  );
  assert.ok(metrics);
  const zoomed = clampImageView({ zoom: 3, x: 2000, y: -2000 }, metrics);
  assert.equal(zoomed.x, 1000);
  assert.equal(zoomed.y, -250);

  const fit = clampImageView({ zoom: 0.25, x: 400, y: -400 }, metrics);
  assert.deepEqual(fit, { zoom: 1, x: 0, y: 0 });
});

test("a local preview takes the exact warmed image once, scoped to its URL", async (t) => {
  const original = globalThis.Image;
  const created: FakeImage[] = [];
  let decodes = 0;
  class FakeImage {
    src = "";
    constructor() { created.push(this); }
    async decode() {
      decodes += 1;
      if (this.src === "broken.jpg") throw new Error("decode failed");
    }
    removeAttribute() { this.src = ""; }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;
  const warmup = new LocalImageWarmup();
  t.after(() => {
    warmup.clear();
    if (original) globalThis.Image = original;
    else Reflect.deleteProperty(globalThis, "Image");
  });
  warmup.prime("space-a/photo.jpg");
  warmup.prime("space-a/photo.jpg");
  assert.equal(created.length, 1);
  assert.equal(warmup.take("space-b/photo.jpg"), null);
  const prepared = warmup.take("space-a/photo.jpg");
  assert.equal(prepared?.image, created[0]);
  assert.ok(prepared?.decoded);
  await prepared.decoded;
  assert.equal(decodes, 1);
  assert.equal(warmup.take("space-a/photo.jpg"), null);
  warmup.prime("broken.jpg");
  warmup.prime("next.jpg");
  await Promise.resolve();
  assert.equal(created[1].src, "");
  assert.equal(created[2].src, "next.jpg");
  warmup.prime("other.jpg");
  assert.equal(created[2].src, "");
  warmup.clear();
  assert.equal(warmup.take("other.jpg"), null);
  assert.equal(created[0].src, "space-a/photo.jpg");
});

test("opening and reversing the info panel preserves 1:1 pixels and the panned detail", () => {
  const natural = { width: 2600, height: 1180 };
  const start = imageViewMetrics(natural, { width: 1298, height: 732 })!;
  const view = { zoom: actualImageSizeZoom(start), x: -420, y: 160 };
  for (const width of [1298, 1151.75, 1011.25, 1010, 1179.5, 1101.25, 1298]) {
    const metrics = imageViewMetrics(natural, { width, height: 732 })!;
    const actual = imageViewForViewport(view, start.fitScale, metrics);
    assert.ok(Math.abs(actual.zoom * metrics.baseWidth - natural.width) < 1e-8);
    assert.ok(Math.abs(actual.zoom * metrics.baseHeight - natural.height) < 1e-8);
    assert.ok(Math.abs(actual.x - view.x) < 1e-8 && Math.abs(actual.y - view.y) < 1e-8);
    assert.deepEqual(imageViewForViewport(fitImageView(), null, metrics), fitImageView());
    assert.ok(Math.abs(metrics.baseWidth - (width - 56)) < 1e-8);
  }
});

test("explicit actual size survives a viewport where actual and fit coincide", () => {
  const natural = { width: 1100, height: 560 };
  const wide = imageViewMetrics(natural, { width: 1298, height: 732 })!;
  const narrow = imageViewMetrics(natural, { width: 1010, height: 732 })!;
  assert.equal(wide.fitScale, 1);
  const actual = imageViewForViewport(fitImageView(), wide.fitScale, narrow);
  assert.equal(actual.zoom, actualImageSizeZoom(narrow));
  assert.equal(actual.zoom * narrow.baseWidth, natural.width);
  assert.deepEqual(imageViewForViewport(fitImageView(), null, narrow), fitImageView());
});

test("a clamped intermediate frame does not overwrite the original zoom or pan", () => {
  const natural = { width: 2400, height: 1000 };
  const narrow = imageViewMetrics(natural, { width: 940, height: 720 })!;
  const wide = imageViewMetrics(natural, { width: 1228, height: 720 })!;
  const view = { zoom: 1.2, x: 47, y: 0 };
  assert.deepEqual(imageViewForViewport(view, narrow.fitScale, wide), fitImageView());
  assert.deepEqual(imageViewForViewport(view, narrow.fitScale, narrow), view);
  const reduced = imageViewMetrics(natural, { width: 190, height: 640 })!;
  const capped = imageViewForViewport({ zoom: 4, x: 40, y: 0 }, narrow.fitScale, reduced);
  assert.equal(capped.zoom, reduced.maxZoom);
  assert.ok(capped.x < 40 && capped.x > 0);
});
