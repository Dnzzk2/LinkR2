import assert from "node:assert/strict";
import test from "node:test";

import { api } from "../api";
import type { SystemFont } from "../fonts";
import {
  invalidateSystemFonts,
  loadSystemFonts,
  peekSystemFonts,
} from "../systemFonts";

const fonts: SystemFont[] = [
  { family: "Menlo", label: "Menlo", mono: true },
  { family: "Helvetica Neue", label: "Helvetica Neue", mono: false },
];

test("font pickers share one in-flight request and reuse the cached list", async () => {
  invalidateSystemFonts();
  assert.equal(peekSystemFonts(), null);

  const original = api.systemFonts;
  let calls = 0;
  let release!: (items: SystemFont[]) => void;
  api.systemFonts = () =>
    new Promise<SystemFont[]>((resolve) => {
      calls += 1;
      release = resolve;
    });

  try {
    const first = loadSystemFonts();
    const second = loadSystemFonts();
    assert.equal(calls, 1, "two pickers must not start two native scans");

    release(fonts);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a, fonts);
    assert.equal(b, fonts);
    assert.equal(peekSystemFonts(), fonts);

    const third = await loadSystemFonts();
    assert.equal(third, fonts);
    assert.equal(calls, 1, "reopening a picker must reuse the cached list");
  } finally {
    api.systemFonts = original;
    invalidateSystemFonts();
  }
});

test("a failed load does not poison the cache and invalidation allows retry", async () => {
  invalidateSystemFonts();
  const original = api.systemFonts;
  let calls = 0;
  api.systemFonts = async () => {
    calls += 1;
    if (calls === 1) throw new Error("native scan failed");
    return fonts;
  };

  try {
    await assert.rejects(loadSystemFonts(), /native scan failed/);
    assert.equal(peekSystemFonts(), null);
    assert.deepEqual(await loadSystemFonts(), fonts);
    assert.equal(calls, 2);

    invalidateSystemFonts();
    await loadSystemFonts();
    assert.equal(calls, 3, "invalidation must force a fresh scan");
  } finally {
    api.systemFonts = original;
    invalidateSystemFonts();
  }
});
