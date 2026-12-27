import assert from "node:assert/strict";
import test from "node:test";

import {
  computeJustifiedRows,
  MASONRY_MAX_RATIO,
  MASONRY_MIN_RATIO,
  resolveMasonryAspect,
} from "../localMasonry";

test("resolveMasonryAspect preserves normal ratios and caps ultra-tall screenshots", () => {
  const portrait = resolveMasonryAspect({
    width: 900,
    height: 1200,
    contentType: "image/png",
    name: "p.png",
  });
  assert.equal(portrait.ratio, 0.75);
  assert.equal(portrait.clampedTall, false);

  const longPage = resolveMasonryAspect({
    width: 800,
    height: 6000,
    contentType: "image/png",
    name: "fullpage.png",
  });
  assert.equal(longPage.ratio, MASONRY_MIN_RATIO);
  assert.equal(longPage.clampedTall, true);

  const banner = resolveMasonryAspect({
    width: 4000,
    height: 400,
    contentType: "image/png",
    name: "strip.png",
  });
  assert.equal(banner.ratio, MASONRY_MAX_RATIO);
  assert.equal(banner.clampedTall, false);

  const svg = resolveMasonryAspect(
    { contentType: "image/svg+xml", name: "icon.svg" },
    1.5,
  );
  assert.equal(svg.ratio, 1.5);
});

test("computeJustifiedRows packs full rows flush and scales trailing rows steplessly", () => {
  const items = [
    { id: "a", ratio: 0.75 },
    { id: "b", ratio: 1.5 },
    { id: "c", ratio: 1.0 },
    { id: "d", ratio: 1.2 },
    { id: "e", ratio: 0.8 },
  ];

  const rowsSmall = computeJustifiedRows(items, 680, 140, 10, (i) => i.ratio);
  const rowsMedium = computeJustifiedRows(items, 680, 185, 10, (i) => i.ratio);

  // Preserves exact original sort order strictly left-to-right, top-to-bottom
  assert.deepEqual(
    rowsSmall.flatMap((r) => r.items.map((x) => [x.item.id, x.index])),
    [
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 3],
      ["e", 4],
    ],
  );

  // Every justified row sums exactly to containerWidth
  for (const row of rowsMedium) {
    if (row.justified) {
      const totalWidth =
        row.items.reduce((acc, it) => acc + it.width, 0) +
        10 * (row.items.length - 1);
      assert.ok(Math.abs(totalWidth - 680) < 0.5, `expected ~680, got ${totalWidth}`);
    }
  }

  // Increasing targetRowHeight genuinely increases rendered tile heights with no dead zone
  const smallRow0 = rowsSmall[0]!.height;
  const medRow0 = rowsMedium[0]!.height;
  assert.ok(medRow0 > smallRow0, `expected ${medRow0} > ${smallRow0}`);

  // Even a small 2-item folder scales pixel-by-pixel with targetRowHeight!
  const two = items.slice(0, 2);
  const h120 = computeJustifiedRows(two, 680, 120, 10, (i) => i.ratio)[0]!.height;
  const h125 = computeJustifiedRows(two, 680, 125, 10, (i) => i.ratio)[0]!.height;
  const h180 = computeJustifiedRows(two, 680, 180, 10, (i) => i.ratio)[0]!.height;
  assert.equal(h120, 120);
  assert.equal(h125, 125);
  assert.equal(h180, 180);
});

test("sibling tiles keep their order and exact horizontal gaps across inspector reflow", () => {
  const ratios = [1.5, 1, 1.78, .6, 1.3, .8, 1, 1.3, 1.78, 1.5, .7];
  const files = Array.from({ length: 40 }, (_, i) => ({ id: i, ratio: ratios[i % ratios.length] }));
  for (const width of [992, 704, 480, 923.375]) {
    const rows = computeJustifiedRows(files, width, 180, 10, file => file.ratio);
    assert.deepEqual(rows.flatMap(row => row.items.map(tile => tile.item.id)), files.map(f => f.id));
    for (const row of rows) {
      let expected = 0;
      for (const tile of row.items) {
        assert.ok(Math.abs(tile.left - expected) < 1e-8);
        assert.equal(tile.height, row.height);
        expected += tile.width + 10;
      }
      if (row.justified) assert.ok(Math.abs(expected - 10 - width) < 1e-8);
    }
  }
});
