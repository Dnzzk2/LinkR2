import assert from "node:assert/strict";
import test from "node:test";

import {
  filterFontOptions,
  fontCollator,
  fontIndexById,
  fontIndexIsMounted,
  nextActiveIndex,
  prepareSystemFontOptions,
  scrollTopToReveal,
} from "../fontPickerModel";
import type { SystemFont } from "../fonts";

const raw: SystemFont[] = [
  { family: "Zed Mono", label: "Zed Mono", mono: true },
  { family: "PingFang SC", label: "苹方-简", mono: false },
  { family: "Menlo", label: "Menlo", mono: true },
];

test("system fonts are prepared once per source, role and locale without mutating the source", () => {
  const originalOrder = raw.map((font) => font.family);
  const mono = prepareSystemFontOptions(raw, "mono", "en");
  assert.deepEqual(mono.options.map((option) => option.name), ["Menlo", "Zed Mono"]);
  assert.equal(prepareSystemFontOptions(raw, "mono", "en"), mono, "same cache key reuses the result");
  assert.notEqual(prepareSystemFontOptions(raw, "ui", "en"), mono);
  assert.notEqual(prepareSystemFontOptions(raw, "mono", "zh-CN"), mono);
  assert.deepEqual(raw.map((font) => font.family), originalOrder, "source array stays unchanged");
  assert.equal(fontCollator("en"), fontCollator("en"), "Intl.Collator is cached per locale");
  assert.equal(mono.indexById.get("local:Menlo"), 0);
  assert.equal(mono.indexById.get("local:Zed Mono"), 1);
});

test("search covers localized labels and English family aliases, and empty query reuses options", () => {
  const ui = prepareSystemFontOptions(raw, "ui", "en");
  assert.equal(filterFontOptions(ui.options, "   "), ui.options);
  assert.deepEqual(
    filterFontOptions(ui.options, "PINGFANG").map((option) => option.name),
    ["苹方-简"],
  );
  assert.deepEqual(
    filterFontOptions(ui.options, "苹方").map((option) => option.name),
    ["苹方-简"],
  );
  assert.equal(filterFontOptions(ui.options, "missing").length, 0);
});

test("global font index counts built-ins before system rows and wraps navigation", () => {
  const builtin = [{ id: "plex" }, { id: "system" }];
  const system = prepareSystemFontOptions(raw, "mono", "en").options;
  const index = fontIndexById(builtin, system);
  assert.equal(index.get("plex"), 0);
  assert.equal(index.get("system"), 1);
  assert.equal(index.get("local:Menlo"), 2);
  assert.equal(index.get("local:Zed Mono"), 3);
  assert.equal(nextActiveIndex(3, 1, 4), 0);
  assert.equal(nextActiveIndex(0, -1, 4), 3);
  assert.equal(nextActiveIndex(99, 1, 4), 0);
  assert.equal(nextActiveIndex(0, 1, 0), 0);
});

test("aria-activedescendant only points at mounted rows", () => {
  const mounted = (index: number, windowStart: number, windowEnd: number) =>
    fontIndexIsMounted({ index, total: 100, builtinCount: 3, windowStart, windowEnd });
  assert.equal(mounted(0, 50, 70), true);
  assert.equal(mounted(2, 50, 70), true);
  assert.equal(mounted(3, 50, 70), false);
  assert.equal(mounted(53, 50, 70), true, "window start is inclusive");
  assert.equal(mounted(72, 50, 70), true, "window end is exclusive");
  assert.equal(mounted(73, 50, 70), false);
  assert.equal(mounted(100, 50, 70), false);
  assert.equal(mounted(-1, 0, 20), false);
});

test("scroll only moves when the target row crosses a viewport edge", () => {
  assert.equal(scrollTopToReveal({ itemTop: 100, rowHeight: 36, scrollTop: 80, viewportHeight: 200 }), null);
  assert.equal(scrollTopToReveal({ itemTop: 40, rowHeight: 36, scrollTop: 80, viewportHeight: 200 }), 40);
  assert.equal(scrollTopToReveal({ itemTop: 280, rowHeight: 36, scrollTop: 80, viewportHeight: 200 }), 116);
  assert.equal(scrollTopToReveal({ itemTop: -90, rowHeight: 36, scrollTop: 10, viewportHeight: 200 }), 0);
});
