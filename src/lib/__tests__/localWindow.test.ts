import test from "node:test";
import assert from "node:assert/strict";
import { fixedRows, nextItem, reflowScrollDelta, rowAt, windowFor } from "../localWindow";

test("virtualized grids retain complete rows and total scroll size, including the final partial row", () => {
  const grid = fixedRows(10_000, 7, 210);
  assert.equal(grid.starts.at(-1), 10_000);
  for (const top of [-16, 0, 1_430, 41_321, 298_950, 401_000]) {
    const win = windowFor(grid, top, 750, true);
    assert.equal(win.from % 7, 0);
    assert.ok(win.from <= win.firstVisible && win.firstVisible < win.to);
    assert.ok(win.to - win.from <= 70);
    assert.equal(win.before + (win.last - win.first) * 210 + win.after, grid.offsets.at(-1));
  }
  assert.equal(windowFor(grid, 401_000, 750, true).to, 10_000);
  assert.equal(windowFor(grid, 0, 750, false).to, 10_000);
});

test("variable height navigation respects folder rows, column position, edge rows and Home/End", () => {
  const wall = { starts: [0, 3, 4, 8, 10], offsets: [0, 40, 80, 356, 560] };
  assert.equal(rowAt(wall.offsets, 79), 1);
  assert.equal(rowAt(wall.offsets, 80), 2);
  assert.equal(rowAt(wall.offsets, 560), 3);
  assert.equal(nextItem(2, 10, "ArrowDown", wall), 3);
  assert.equal(nextItem(6, 10, "ArrowDown", wall), 9);
  assert.equal(nextItem(9, 10, "ArrowUp", wall), 5);
  assert.equal(nextItem(9, 10, "ArrowDown", wall), 9);
  assert.equal(nextItem(9, 10, "Home", wall), 0);
  assert.equal(nextItem(-1, 10, "End", wall), 9);
  assert.equal(nextItem(-1, 10, "ArrowUp", wall), 0);
  assert.equal(nextItem(9, 10, "ArrowRight", wall), 9);
  assert.equal(nextItem(0, 10, "ArrowLeft", wall), 0);
  assert.equal(nextItem(-1, 0, "End", wall), -1);
});

test("empty and filtered directories never leave stale spacer height", () => {
  const empty = windowFor(fixedRows(0, 1, 52), 200_000, 420, true);
  assert.deepEqual(empty, { from: 0, to: 0, first: 0, last: 0, before: 0, after: 0, firstVisible: 0 });
  const filtered = windowFor(fixedRows(3, 1, 52), 120_000, 320, false);
  assert.equal(filtered.before + filtered.after, 0);
  assert.equal(filtered.to, 3);
});

test("a drawer reflow keeps the inspected file visible deep in a virtualized directory", () => {
  const wide = fixedRows(10_000, 7, 210);
  const narrow = fixedRows(10_000, 5, 210);
  for (const [from, to] of [[wide, narrow], [narrow, wide]]) {
    for (const index of [87, 3161, 6304, 9999]) {
      const top = from.offsets[rowAt(from.starts, index)] - 173;
      const delta = reflowScrollDelta(from, to, top, 600, index);
      assert.equal(to.offsets[rowAt(to.starts, index)] - (top + delta), 173);
      const slice = windowFor(to, top + delta, 600, true);
      assert.ok(slice.from <= index && index < slice.to);
      assert.equal(reflowScrollDelta(to, from, top + delta, 600, index), -delta);
    }
  }
});

test("gallery anchoring ignores stale selection, preserves the top and accounts for folders", () => {
  const wide = { starts: [0, 3, 7, 11, 15, 19], offsets: [0, 40, 240, 460, 640, 810] };
  const narrow = { starts: [0, 2, 3, 6, 9, 13, 16, 19], offsets: [0, 40, 80, 261, 450, 640, 830, 1015] };
  assert.equal(reflowScrollDelta(wide, narrow, -4, 500, 6), 0);
  assert.equal(reflowScrollDelta(wide, narrow, -4, 500, 14), 334);
  assert.equal(reflowScrollDelta(wide, narrow, 245, 350, 9), 210);
  const fallback = reflowScrollDelta(wide, narrow, 245, 350);
  assert.equal(reflowScrollDelta(wide, narrow, 245, 350, 1), fallback);
  assert.equal(reflowScrollDelta(wide, narrow, 245, 350, 17), fallback);
  assert.equal(rowAt(narrow.offsets, 245 + fallback), rowAt(narrow.starts, 7));
  assert.equal(reflowScrollDelta(wide, fixedRows(0, 1, 210), 245, 350), 0);
});

test("the last image stays visible at the end unless another visible file is being inspected", () => {
  const wide = fixedRows(10_000, 7, 210);
  const narrow = fixedRows(10_000, 5, 210);
  const height = 640;
  for (const [from, to] of [[wide, narrow], [narrow, wide]]) {
    const top = from.offsets.at(-1)! - height + 70;
    const delta = reflowScrollDelta(from, to, top, height, 6147);
    assert.equal(to.offsets.at(-1)! - (top + delta), height - 70);
    const index = from.starts.at(-3)! + 1;
    const anchored = reflowScrollDelta(from, to, top, height, index);
    assert.equal(to.offsets[rowAt(to.starts, index)] - (top + anchored),
      from.offsets[rowAt(from.starts, index)] - top);
  }
});

test("without selection the same partial row survives repeated drawer round trips", () => {
  const wide = fixedRows(10_000, 7, 210);
  const narrow = fixedRows(10_000, 5, 210);
  for (const initial of [0, 180.25, 3951, 88900, 190032.75]) {
    let top = initial;
    for (let i = 0; i < 10; i++) {
      top += reflowScrollDelta(wide, narrow, top, 640);
      top += reflowScrollDelta(narrow, wide, top, 640);
    }
    assert.ok(Math.abs(top - initial) < 1e-7);
  }
});
